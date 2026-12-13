import { bytesText } from "@golem/view";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "./dialog.tsx";

/** The most lines the dialog draws; a longer text says how many more there are. */
export const SHOWN_LINES = 5_000;

/** What the dialog has of the text: it may still be coming, or it could not be had. */
export type TextState = { kind: "loading" } | { kind: "failed" } | { kind: "ready"; text: string };

/** Lines of a text; a last line break does not start another. */
export function lineCount(text: string): number {
  if (text === "") return 0;
  let lines = 1;
  for (let at = text.indexOf("\n"); at >= 0 && at < text.length - 1; at = text.indexOf("\n", at + 1)) lines += 1;
  return lines;
}

/** The first `max` lines of a text, and how many lines come after them. */
export function firstLines(text: string, max: number): { shown: string; more: number } {
  let end = -1;
  for (let seen = 0; seen < max; seen += 1) {
    const next = text.indexOf("\n", end + 1);
    if (next < 0) return { shown: text, more: 0 };
    end = next;
  }
  const rest = text.slice(end + 1);
  return { shown: text.slice(0, end), more: lineCount(rest) };
}

/** "84.4 KB · 2,023 lines": the size, and the lines once the text is here. */
export function textDetail(bytes: number, state: TextState): string {
  const parts = [bytesText(bytes)];
  if (state.kind === "ready") {
    const lines = lineCount(state.text);
    parts.push(`${lines.toLocaleString("en-US")} ${lines === 1 ? "line" : "lines"}`);
  }
  return parts.join(" · ");
}

/** A text in a dialog, whole in a scrolling monospace box. It is plain text, never coloured, so a very large one stays light. */
export function TextDialog({ title, bytes, state, onClose }: { title: string; bytes: number; state: TextState; onClose: () => void }) {
  const cut = state.kind === "ready" ? firstLines(state.text, SHOWN_LINES) : null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="flex max-h-full max-w-3xl flex-col gap-3">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <DialogTitle className="wrap-anywhere">{title}</DialogTitle>
            <DialogDescription>{textDetail(bytes, state)}</DialogDescription>
          </div>
          <DialogClose className="rounded-md border border-line-strong px-3 py-1 text-meta text-ink outline-offset-2 outline-clay hover:bg-sunken focus-visible:outline-2">Close</DialogClose>
        </div>
        {state.kind === "loading" ? (
          <p role="status" className="py-6 text-center text-sm text-muted">
            Loading the text…
          </p>
        ) : state.kind === "failed" ? (
          <p role="status" className="py-6 text-center text-sm text-muted">
            The text could not be loaded. Close this and try again.
          </p>
        ) : (
          <>
            <pre tabIndex={0} aria-label="Text" className="min-h-0 flex-1 overflow-auto rounded-md border border-line bg-sunken p-3 font-mono text-meta whitespace-pre text-ink outline-offset-2 outline-clay focus-visible:outline-2">
              {cut?.shown}
            </pre>
            {cut !== null && cut.more > 0 ? (
              <p className="text-meta text-muted">
                Showing the first {SHOWN_LINES.toLocaleString("en-US")} lines; {cut.more.toLocaleString("en-US")} more {cut.more === 1 ? "line is" : "lines are"} not shown.
              </p>
            ) : null}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
