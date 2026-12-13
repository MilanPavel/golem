import type { ReactNode } from "react";

/** The first lines of a text, each cut short: all a small tile has room for. */
export function previewOf(text: string): string {
  return text
    .slice(0, 600)
    .split("\n")
    .slice(0, 6)
    .map((line) => line.replace(/\s+$/, "").slice(0, 48))
    .join("\n");
}

/** The look of a pasted text: 96 px high, the first lines small and muted, and the PASTED pill. What the tile does is the children, laid over it. */
export function PastedFace({ preview, name, detail, failed = false, dim = false, children }: { preview: string | null; name: string; detail: string; failed?: boolean; dim?: boolean; children?: ReactNode }) {
  return (
    <div data-pasted="" className={`relative h-24 w-36 flex-none overflow-hidden rounded-xl border ${failed ? "border-deny bg-deny-soft" : "border-line-strong bg-sunken"}`}>
      {preview === null ? (
        <span aria-hidden="true" className={`absolute inset-x-2.5 top-2 bottom-8 flex flex-col gap-0.5 overflow-hidden text-meta leading-tight ${dim ? "opacity-60" : ""}`}>
          <span className="line-clamp-2 text-ink-soft wrap-anywhere">{name}</span>
          <span className="truncate text-muted">{detail}</span>
        </span>
      ) : (
        <pre aria-hidden="true" className={`absolute inset-x-2.5 top-2 bottom-8 m-0 overflow-hidden font-mono text-xs leading-snug whitespace-pre text-muted ${dim ? "opacity-60" : ""}`}>
          {preview}
        </pre>
      )}
      <span aria-hidden="true" className="absolute bottom-1.5 left-2 rounded-md border border-line-strong bg-surface px-1.5 text-xs font-semibold tracking-wide text-ink-soft">
        PASTED
      </span>
      {children}
    </div>
  );
}
