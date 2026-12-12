import { EditorView } from "@codemirror/view";

/**
 * jsdom has no layout, and the message box is an editor, not a textarea. This gives the editor's
 * text field the few properties a test reads or sets on a textarea (its text, its caret, whether it
 * is disabled), and the measuring calls the editor makes. It is for tests only.
 */
const rect = { x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0, toJSON: () => ({}) } as DOMRect;
Range.prototype.getClientRects ??= () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList;
Range.prototype.getBoundingClientRect ??= () => rect;

function editorOf(el: HTMLElement): EditorView | null {
  return el.classList.contains("cm-content") ? EditorView.findFromDOM(el) : null;
}

function define(name: string, accessor: { get: (view: EditorView, el: HTMLElement) => unknown; set?: (view: EditorView, value: never) => void }): void {
  Object.defineProperty(HTMLElement.prototype, name, {
    configurable: true,
    get(this: HTMLElement) {
      const view = editorOf(this);
      return view === null ? undefined : accessor.get(view, this);
    },
    set(this: HTMLElement, value: never) {
      const view = editorOf(this);
      if (view !== null) accessor.set?.(view, value);
    },
  });
}

define("value", {
  get: (view) => view.state.doc.toString(),
  set: (view, value: string) => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value }, selection: { anchor: value.length }, userEvent: "input.type" }),
});
define("selectionStart", { get: (view) => view.state.selection.main.from });
define("selectionEnd", { get: (view) => view.state.selection.main.to });
define("disabled", { get: (_view, el) => el.getAttribute("contenteditable") === "false" });
define("placeholder", { get: (_view, el) => el.getAttribute("aria-placeholder") });
define("readOnly", { get: (_view, el) => el.getAttribute("aria-readonly") === "true" });
// A click on a textarea in these tests leaves the caret at the end of its text. jsdom has no layout
// to find the clicked spot, so a click on the editor does the same.
document.addEventListener("click", (event) => {
  const target = event.target instanceof Element ? event.target.closest<HTMLElement>(".cm-content") : null;
  const view = target === null ? null : editorOf(target);
  if (view !== null) view.dispatch({ selection: { anchor: view.state.doc.length } });
});
Object.defineProperty(HTMLElement.prototype, "setSelectionRange", {
  configurable: true,
  value(this: HTMLElement, from: number, to: number) {
    editorOf(this)?.dispatch({ selection: { anchor: from, head: to } });
  },
});
