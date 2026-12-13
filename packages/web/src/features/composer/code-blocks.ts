import { parseUserCode } from "@golem/view";
import { insertNewlineKeepIndent } from "@codemirror/commands";
import { type EditorState, type Extension, Prec, RangeSetBuilder, StateEffect, StateField, type Text } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType, keymap } from "@codemirror/view";
import { languageFor } from "../chat/languages.ts";

/**
 * Fenced code in the message box. The text stays plain markdown; this only draws it: a block ground,
 * monospace, colours and the language, with the fence lines hidden while the caret is elsewhere. The
 * blocks are found by `parseUserCode`, the rules the sent message is drawn by, so what you see here is
 * what the message will show.
 */

export type CodeBlock = {
  /** The start of the opening fence line and the end of the closing fence line. */
  from: number;
  to: number;
  language: string;
  /** The first and last line number of the block, fences included. */
  firstLine: number;
  lastLine: number;
};

/** The fenced blocks of a text, by `parseUserCode`. */
export function findCodeBlocks(doc: Text): CodeBlock[] {
  const text = doc.toString();
  if (!text.includes("`") && !text.includes("~~~")) return [];
  const blocks: CodeBlock[] = [];
  let at = 0;
  for (const segment of parseUserCode(text)) {
    if (segment.kind === "block") {
      // A block's raw text also holds the line break before and after it.
      const from = at + (segment.raw.startsWith("\n") ? 1 : 0);
      const to = at + segment.raw.length - (segment.raw.endsWith("\n") ? 1 : 0);
      blocks.push({ from, to, language: segment.language, firstLine: doc.lineAt(from).number, lastLine: doc.lineAt(to).number });
      at += segment.raw.length;
    } else {
      at += segment.kind === "text" ? segment.text.length : segment.raw.length;
    }
  }
  return blocks;
}

class Label extends WidgetType {
  constructor(private readonly text: string) {
    super();
  }
  override eq(other: Label): boolean {
    return other.text === this.text;
  }
  override toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-codeblock-label";
    span.textContent = this.text;
    return span;
  }
}

class Gap extends WidgetType {
  override eq(): boolean {
    return true;
  }
  override toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-codeblock-gap";
    return span;
  }
}

type Drawn = { blocks: CodeBlock[]; decorations: DecorationSet };

function touches(state: EditorState, block: CodeBlock): boolean {
  return state.selection.ranges.some((range) => range.from <= block.to && range.to >= block.from);
}

function draw(state: EditorState, blocks: CodeBlock[]): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  for (const block of blocks) {
    const editing = touches(state, block);
    for (let number = block.firstLine; number <= block.lastLine; number += 1) {
      const line = state.doc.line(number);
      const first = number === block.firstLine;
      const last = number === block.lastLine;
      const fence = first || last;
      const classes = ["cm-codeblock", fence ? "cm-codeblock-fence" : "cm-codeblock-code"];
      if (first) classes.push("cm-codeblock-first");
      if (last) classes.push("cm-codeblock-last");
      if (fence && !editing) classes.push("cm-codeblock-folded");
      if (first && !editing && block.language === "") classes.push("cm-codeblock-bare");
      builder.add(line.from, line.from, Decoration.line({ class: classes.join(" ") }));
      if (fence && !editing) {
        builder.add(line.from, line.to, Decoration.replace({ widget: first ? new Label(block.language) : new Gap() }));
      }
    }
  }
  return builder.finish();
}

const blockField = StateField.define<Drawn>({
  create(state) {
    const blocks = findCodeBlocks(state.doc);
    return { blocks, decorations: draw(state, blocks) };
  },
  update(value, transaction) {
    if (!transaction.docChanged && !transaction.selection) return value;
    const blocks = transaction.docChanged ? findCodeBlocks(transaction.newDoc) : value.blocks;
    return { blocks, decorations: draw(transaction.state, blocks) };
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
});

/** The colours: marks over the code lines, set a moment after the text settles, moved along while it changes. */
const setColours = StateEffect.define<DecorationSet>();
const colourField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    for (const effect of transaction.effects) if (effect.is(setColours)) return effect.value;
    return transaction.docChanged ? value.map(transaction.changes) : value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const COLOUR_DELAY = 150;

class Colourer {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private gone = false;

  constructor(private readonly view: EditorView) {
    this.schedule();
  }

  update(update: ViewUpdate): void {
    if (update.docChanged) this.schedule();
  }

  destroy(): void {
    this.gone = true;
    clearTimeout(this.timer);
  }

  private schedule(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.run(), COLOUR_DELAY);
  }

  private async run(): Promise<void> {
    const { view } = this;
    const doc = view.state.doc;
    const targets = view.state.field(blockField).blocks.flatMap((block) => {
      const language = languageFor(block.language);
      if (language === null || block.lastLine - block.firstLine < 2) return [];
      const from = doc.line(block.firstLine + 1).from;
      const to = doc.line(block.lastLine - 1).to;
      return [{ from, language, code: doc.sliceString(from, to) }];
    });
    if (targets.length === 0) {
      if (view.state.field(colourField).size > 0) view.dispatch({ effects: setColours.of(Decoration.none) });
      return;
    }
    try {
      const { tokenize } = await import("../chat/highlight-engine.ts");
      const marks: { from: number; to: number; colour: string }[] = [];
      for (const target of targets) {
        const lines = await tokenize(target.code, target.language);
        for (const line of lines) {
          for (const token of line) {
            if (token.color && token.content.trim() !== "") {
              marks.push({ from: target.from + token.offset, to: target.from + token.offset + token.content.length, colour: token.color });
            }
          }
        }
      }
      // The text moved on while the colours were coming: the next settle paints it.
      if (this.gone || view.state.doc !== doc) return;
      const builder = new RangeSetBuilder<Decoration>();
      for (const mark of marks) builder.add(mark.from, mark.to, Decoration.mark({ attributes: { style: `color: ${mark.colour}` } }));
      view.dispatch({ effects: setColours.of(builder.finish()) });
    } catch {
      // A grammar that fails leaves the block plain.
    }
  }
}

/** The block the caret is in, fences included, or null. A range is not in a block. */
export function blockAtCaret(state: EditorState): CodeBlock | null {
  const { from, to } = state.selection.main;
  return state.field(blockField).blocks.find((block) => from >= block.from && to <= block.to) ?? null;
}

const OPENER = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`]*)[ \t]*$/;

/** The fence being typed: the caret is at the end of a line that opens a fence no block holds. */
function openerAtCaret(state: EditorState): { fence: string; line: { from: number; to: number } } | null {
  const { main } = state.selection;
  if (!main.empty || blockAtCaret(state) !== null) return null;
  const line = state.doc.lineAt(main.head);
  if (main.head !== line.to) return null;
  const match = OPENER.exec(line.text);
  return match === null ? null : { fence: match[1] ?? "```", line };
}

/** True when Enter in the box is the box's own: it adds a line inside a block, or starts one. */
export function enterBelongsToBlock(view: EditorView | null): boolean {
  if (view === null) return false;
  return blockAtCaret(view.state) !== null || openerAtCaret(view.state) !== null;
}

function enter(view: EditorView): boolean {
  if (view.composing) return false;
  const { state } = view;
  const block = blockAtCaret(state);
  if (block === null) {
    const opener = openerAtCaret(state);
    if (opener === null) return false;
    // Start the block: a line for the code and the closing fence, with the caret on the code line.
    const at = opener.line.to;
    view.dispatch({
      changes: { from: at, insert: `\n\n${opener.fence}` },
      selection: { anchor: at + 1 },
      userEvent: "input",
      scrollIntoView: true,
    });
    return true;
  }
  const { main } = state.selection;
  const line = state.doc.lineAt(main.head);
  // An empty last line of the code leaves the block: it goes, and the caret follows the block.
  if (main.empty && line.text === "" && line.number === block.lastLine - 1 && line.number > block.firstLine + 1) {
    const closing = state.doc.line(block.lastLine);
    const atEnd = closing.to === state.doc.length;
    const removed = line.to + 1 - line.from;
    const after = closing.to - removed + 1;
    view.dispatch({
      changes: [{ from: line.from, to: line.to + 1 }, ...(atEnd ? [{ from: closing.to, insert: "\n" }] : [])],
      selection: { anchor: after },
      userEvent: "delete",
      scrollIntoView: true,
    });
    return true;
  }
  return insertNewlineKeepIndent(view);
}

function arrowDown(view: EditorView): boolean {
  const { state } = view;
  const block = blockAtCaret(state);
  const { main } = state.selection;
  if (block === null || !main.empty) return false;
  const line = state.doc.lineAt(main.head);
  if (line.number !== block.lastLine - 1 || line.number <= block.firstLine) return false;
  // A long line wraps: the arrow first walks its rows, and leaves from the last one.
  if (view.coordsAtPos(main.head) !== null && view.moveVertically(main, true).head <= line.to) return false;
  const closing = state.doc.line(block.lastLine);
  if (closing.to === state.doc.length) {
    view.dispatch({ changes: { from: closing.to, insert: "\n" }, selection: { anchor: closing.to + 1 }, scrollIntoView: true });
  } else {
    view.dispatch({ selection: { anchor: closing.to + 1 }, scrollIntoView: true });
  }
  return true;
}

function backspace(view: EditorView): boolean {
  const { state } = view;
  const block = blockAtCaret(state);
  const { main } = state.selection;
  if (block === null || !main.empty) return false;
  const line = state.doc.lineAt(main.head);
  const empty = state.doc.sliceString(state.doc.line(block.firstLine).to, state.doc.line(block.lastLine).from).replace(/\n/g, "") === "";
  if (!empty || line.number !== block.firstLine + 1 || line.number >= block.lastLine) return false;
  // The whole block goes, with one of the line breaks beside it.
  const lead = block.from > 0;
  const from = lead ? block.from - 1 : block.from;
  const to = lead ? block.to : Math.min(block.to + 1, state.doc.length);
  view.dispatch({ changes: { from, to }, selection: { anchor: from }, userEvent: "delete.backward", scrollIntoView: true });
  return true;
}

/** VS Code names its languages by mode id; these differ from the fence names people write. */
const MODES: Record<string, string> = {
  plaintext: "",
  shellscript: "bash",
  javascriptreact: "jsx",
  typescriptreact: "tsx",
};

function fenceFor(code: string): string {
  let longest = 2;
  for (const run of code.match(/^ {0,3}(`+|~+)/gm) ?? []) longest = Math.max(longest, run.trim().length);
  return "`".repeat(longest + 1);
}

const MONO = /mono|courier|consolas|menlo|jetbrains|fira code|source code|sf mono/i;

function fromHtml(html: string): { code: string; language: string } | null {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  const wrapper = [...parsed.body.children];
  const only = wrapper.length === 1 ? wrapper[0] : undefined;
  if (only === undefined) return null;
  const style = only.getAttribute("style") ?? "";
  const monospaced = only.tagName === "PRE" || (only.tagName !== "P" && MONO.test(style));
  if (!monospaced) return null;
  const marked = [only, ...only.querySelectorAll("[class]")].map((el) => /(?:^|\s)(?:language|lang)-([\w+#-]+)/.exec(el.getAttribute("class") ?? "")?.[1]).find((name) => name !== undefined);
  return { code: only.textContent ?? "", language: marked ?? "" };
}

/**
 * The code on the clipboard when it clearly comes from a code editor, or null for ordinary text.
 * VS Code says so with `vscode-editor-data` (and the language). Other editors, such as JetBrains,
 * put the text in HTML that is one preformatted or monospaced element and nothing else. It takes
 * more than one line: a word copied from an editor is a word.
 */
export function codeFromClipboard(data: Pick<DataTransfer, "getData">): { code: string; language: string } | null {
  const plain = data.getData("text/plain").replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  if (!plain.includes("\n")) return null;
  const vscode = data.getData("vscode-editor-data");
  if (vscode !== "") {
    try {
      const mode: unknown = (JSON.parse(vscode) as { mode?: unknown }).mode;
      const name = typeof mode === "string" ? mode : "";
      return { code: plain, language: name in MODES ? (MODES[name] ?? "") : name };
    } catch {
      return null;
    }
  }
  const html = data.getData("text/html");
  if (html === "") return null;
  const found = fromHtml(html);
  if (found === null) return null;
  // The HTML must hold the pasted text and nothing more.
  const code = found.code.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  return code.replace(/\s+/g, "") === plain.replace(/\s+/g, "") ? { code: plain, language: found.language } : null;
}

/** A code block put into a text where the range `from`..`to` is, as a paste from a code editor does it. The caret ends after the block. */
export function insertCodeBlock(text: string, from: number, to: number, code: string, language: string): { text: string; caret: number } {
  const fence = fenceFor(code);
  const lineStart = from === 0 ? 0 : text.lastIndexOf("\n", from - 1) + 1;
  const next = text.indexOf("\n", to);
  const lineEnd = next < 0 ? text.length : next;
  const lead = from > lineStart ? "\n" : "";
  const block = `${lead}${fence}${language}\n${code}\n${fence}`;
  const trail = to < lineEnd || to === text.length ? "\n" : "";
  const insert = block + trail;
  return { text: text.slice(0, from) + insert + text.slice(to), caret: from + insert.length + (trail === "" ? 1 : 0) };
}

function paste(event: ClipboardEvent, view: EditorView): boolean {
  if (event.clipboardData === null || view.state.readOnly) return false;
  const { state } = view;
  const { main } = state.selection;
  // Inside a block, or over one, a paste is text.
  if (state.field(blockField).blocks.some((block) => main.from <= block.to && main.to >= block.from)) return false;
  const found = codeFromClipboard(event.clipboardData);
  if (found === null) return false;
  event.preventDefault();
  const fence = fenceFor(found.code);
  const before = state.doc.lineAt(main.from);
  const after = state.doc.lineAt(main.to);
  const lead = main.from > before.from ? "\n" : "";
  const block = `${lead}${fence}${found.language}\n${found.code}\n${fence}`;
  // The block ends its line; what follows on the line, or a new line at the end, comes after it.
  const trail = main.to < after.to || main.to === state.doc.length ? "\n" : "";
  const insert = block + trail;
  const caret = main.from + insert.length + (trail === "" ? 1 : 0);
  view.dispatch({ changes: { from: main.from, to: main.to, insert }, selection: { anchor: caret }, userEvent: "input.paste", scrollIntoView: true });
  return true;
}

/** The message box's code blocks: how they look, and how paste and keys work with them. */
export function codeBlocks(): Extension {
  return [
    blockField,
    colourField,
    ViewPlugin.fromClass(Colourer),
    Prec.high(
      keymap.of([
        { key: "Enter", run: enter },
        { key: "ArrowDown", run: arrowDown },
        { key: "Backspace", run: backspace },
      ]),
    ),
    Prec.high(EditorView.domEventHandlers({ paste })),
  ];
}
