import { TokenLines, useTokens } from "../../settings/config/code-editor.tsx";

/** The lines without the whitespace they all start with; blank lines do not count, and the relative indentation stays. */
export function dedent(lines: readonly string[]): string[] {
  const indents = lines.filter((line) => line.trim() !== "").map((line) => line.length - line.trimStart().length);
  const cut = indents.length === 0 ? 0 : Math.min(...indents);
  return lines.map((line) => line.slice(Math.min(cut, line.length - line.trimStart().length)));
}

/** The lines of a step's code, read only and coloured as the editor colours them, under a head that names the lines and goes to them. */
export function CodePeek({ text, first, last, onEdit }: { text: string; first: number; last: number; onEdit?: () => void }) {
  const code = dedent(text.split("\n").slice(first - 1, last)).join("\n");
  const tokens = useTokens(code, "python");
  const range = first === last ? `${first}` : `${first}–${last}`;
  const words = first === last ? `Line ${range}` : `Lines ${range}`;
  return (
    <div role="group" aria-label={`${words} of the code`} className="code-editor overflow-hidden rounded-lg border border-line bg-bg">
      <div className="flex items-center gap-2 border-b border-line py-1 pr-1.5 pl-3 text-xs text-faint">
        <span className="min-w-0 flex-1 tabular-nums">{words}</span>
        {onEdit === undefined ? null : (
          <button type="button" aria-label={`Edit ${words.toLowerCase()} in the code`} onClick={onEdit} className="rounded-sm px-1.5 py-px text-xs text-muted outline-offset-2 outline-clay hover:bg-sunken hover:text-ink focus-visible:outline-2">
            Edit ↗
          </button>
        )}
      </div>
      <pre tabIndex={0} aria-label={`${words}, read only`} className="code-editor-layer max-h-64 overflow-auto text-ink outline-offset-2 outline-clay focus-visible:outline-2">
        <TokenLines value={code} tokens={tokens} />
      </pre>
    </div>
  );
}
