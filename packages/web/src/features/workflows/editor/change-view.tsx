import { Code } from "../../../ui/code.tsx";
import { cn } from "../../../ui/cn.ts";
import { changedLines, lineDiff } from "../text.ts";

/**
 * A change golem proposes, drawn in place of the code: a removed line is red and struck, the new line is green, and long runs of
 * lines that stay are folded. A bar above says that nothing is written until you keep the change and save.
 */
export function ChangeView({ before, after }: { before: string; after: string }) {
  const { rows } = lineDiff(before, after);
  const lines = changedLines(before, after);
  return (
    <div className="flex min-h-96 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-line bg-surface lg:min-h-0">
      <p role="status" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-allow-soft px-3 py-1.5 text-meta">
        <b>{lines === 1 ? "golem changed 1 line" : `golem changed ${lines} lines`}</b>
        <span className="text-muted">Nothing is written to the file until you keep it and save.</span>
      </p>
      <ol aria-label="Diff" className="min-h-0 flex-1 overflow-auto py-1 text-code">
        {rows.map((row, at) => (
          <li key={at} className={cn("flex gap-2 pr-3 whitespace-pre", row.kind === "add" && "bg-allow-soft text-allow", row.kind === "del" && "bg-deny-soft text-deny", row.kind === "skip" && "text-faint")}>
            <span aria-hidden="true" className="w-10 shrink-0 pr-2 text-right text-faint">
              {row.line ?? ""}
            </span>
            {row.kind === "skip" ? (
              <span>
                {row.skipped} unchanged {row.skipped === 1 ? "line" : "lines"}
              </span>
            ) : (
              <>
                <span aria-hidden="true" className="w-3 shrink-0">
                  {row.kind === "add" ? "+" : row.kind === "del" ? "−" : ""}
                </span>
                <span className="sr-only">{row.kind === "add" ? "Added: " : row.kind === "del" ? "Removed: " : ""}</span>
                <Code tone="inherit" className={cn(row.kind === "del" && "line-through decoration-deny/50")}>
                  {row.text}
                </Code>
              </>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}
