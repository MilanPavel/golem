import { defaultKeymap, history, historyKeymap, insertNewline } from "@codemirror/commands";
import { Annotation, Compartment, EditorState, Prec, type Extension } from "@codemirror/state";
import { EditorView, keymap, placeholder as placeholderExtension } from "@codemirror/view";
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, type Ref } from "react";
import { cn } from "../../ui/cn.ts";
import "./message-box.css";

/** What the composer asks of the box beyond its text. */
export type MessageBoxHandle = {
  focus: () => void;
  /** The selected range, as offsets in the text. A caret is an empty range. */
  selection: () => { from: number; to: number };
  setCaret: (at: number) => void;
  /** The editor itself, for what draws on it later, such as blocks. */
  view: () => EditorView | null;
};

export type MessageBoxProps = {
  value: string;
  /** The person changed the text: typed, pasted, cut, undone. A change from `value` itself is not reported. */
  onChange: (value: string) => void;
  /** Runs before the editor's own keys. Calling `preventDefault` keeps the editor from handling the key. */
  onKeyDown?: (event: KeyboardEvent) => void;
  /** Runs before the editor's own paste. Calling `preventDefault` keeps the editor from pasting. */
  onPaste?: (event: ClipboardEvent) => void;
  placeholder?: string;
  label: string;
  disabled?: boolean;
  readOnly?: boolean;
  /** Further attributes of the text field, such as `aria-describedby`. Undefined ones are left out. */
  attributes?: Record<string, string | undefined>;
  /** More of the editor, such as decorations. Read when the editor is made. */
  extensions?: readonly Extension[];
  /** Sizes of the box (its least height); the editor fills it and scrolls past its own maximum. */
  className?: string;
  ref?: Ref<MessageBoxHandle>;
};

/** Marks a change that came from `value`, so it is not reported back. */
const fromOutside = Annotation.define<boolean>();

function present(attributes: Record<string, string | undefined>): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(attributes)) {
    if (value !== undefined) kept[name] = value;
  }
  return kept;
}

/**
 * The message box: a CodeMirror editor that behaves as one plain text field. The text is a string
 * in and a string out; it has no language, no gutter and no line numbers.
 */
export function MessageBox({
  value,
  onChange,
  onKeyDown,
  onPaste,
  placeholder = "",
  label,
  disabled = false,
  readOnly = false,
  attributes,
  extensions,
  className,
  ref,
}: MessageBoxProps) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const latest = useRef({ onChange, onKeyDown, onPaste });
  const emitted = useRef<string[]>([]);
  const first = useRef({ value, extensions });
  const composing = useRef(false);
  const parts = useRef({
    placeholder: new Compartment(),
    attributes: new Compartment(),
    editable: new Compartment(),
  });

  useEffect(() => {
    latest.current = { onChange, onKeyDown, onPaste };
  });

  useImperativeHandle(ref, () => ({
    focus: () => view.current?.focus(),
    selection: () => {
      const main = view.current?.state.selection.main;
      return { from: main?.from ?? 0, to: main?.to ?? 0 };
    },
    setCaret: (at) => {
      const current = view.current;
      if (current) current.dispatch({ selection: { anchor: Math.min(at, current.state.doc.length) } });
    },
    view: () => view.current,
  }));

  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    const { placeholder: placeholderPart, attributes: attributesPart, editable } = parts.current;
    const editor = new EditorView({
      parent: element,
      state: EditorState.create({
        doc: first.current.value,
        extensions: [
          history(),
          // A key the box handles itself comes first, so the editor's own binding does not also run.
          Prec.highest(
            EditorView.domEventHandlers({
              keydown: (event) => {
                // A key that belongs to an input method (Enter picks a candidate) is not the box's.
                composing.current = event.isComposing || event.keyCode === 229;
                latest.current.onKeyDown?.(event);
                return event.defaultPrevented;
              },
              paste: (event) => {
                latest.current.onPaste?.(event);
                return event.defaultPrevented;
              },
              // Pictures dropped here belong to the composer around the box, not to the text.
              drop: (event) => (event.dataTransfer?.files.length ?? 0) > 0,
            }),
          ),
          keymap.of([
            { key: "Enter", run: (target) => !composing.current && insertNewline(target), shift: (target) => !composing.current && insertNewline(target) },
            ...defaultKeymap.filter((binding) => binding.key !== "Enter" && binding.key !== "Mod-Enter"),
            ...historyKeymap,
          ]),
          EditorView.lineWrapping,
          EditorView.updateListener.of((update) => {
            if (!update.docChanged || update.transactions.some((transaction) => transaction.annotation(fromOutside))) return;
            const text = update.state.doc.toString();
            emitted.current.push(text);
            latest.current.onChange(text);
          }),
          placeholderPart.of(placeholderExtension("")),
          attributesPart.of([]),
          editable.of([]),
          ...(first.current.extensions ?? []),
        ],
      }),
    });
    view.current = editor;
    return () => {
      editor.destroy();
      view.current = null;
    };
  }, []);

  // The text came from outside: a recalled message, a cleared draft, a command that fills it.
  useLayoutEffect(() => {
    const editor = view.current;
    if (!editor) return;
    // A value the box reported itself and now sees again is not news; a newer one may already be typed.
    const seen = emitted.current.indexOf(value);
    if (seen >= 0) {
      emitted.current.splice(0, seen + 1);
      return;
    }
    emitted.current.length = 0;
    const doc = editor.state.doc.toString();
    if (doc !== value) {
      const caret = Math.min(editor.state.selection.main.head, value.length);
      editor.dispatch({
        changes: { from: 0, to: doc.length, insert: value },
        selection: { anchor: caret },
        annotations: [fromOutside.of(true)],
      });
    }
  }, [value]);

  const extra = JSON.stringify(attributes ?? {});
  useLayoutEffect(() => {
    const editor = view.current;
    if (!editor) return;
    const { placeholder: placeholderPart, attributes: attributesPart, editable } = parts.current;
    editor.dispatch({
      effects: [
        placeholderPart.reconfigure(placeholderExtension(placeholder)),
        attributesPart.reconfigure(
          EditorView.contentAttributes.of(
            present({
              "aria-label": label,
              spellcheck: "true",
              autocapitalize: "sentences",
              ...(disabled ? { "aria-disabled": "true" } : {}),
              ...(readOnly ? { "aria-readonly": "true" } : {}),
              ...(JSON.parse(extra) as Record<string, string | undefined>),
            }),
          ),
        ),
        editable.reconfigure([EditorView.editable.of(!disabled), EditorState.readOnly.of(readOnly)]),
      ],
    });
  }, [placeholder, label, disabled, readOnly, extra]);

  return <div ref={host} data-message-box="" className={cn("message-box", className)} />;
}
