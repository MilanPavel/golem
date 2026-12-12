import {
  CONTEXT_KEYS,
  CONTEXT_LABELS,
  clearedLegend,
  clearedNote,
  contextLevel,
  contextRoom,
  contextSummary,
  contextUsed,
  contextWarning,
  cutNote,
  formatTokens,
  windowUnknownHint,
  type ContextKey,
  type InputRow,
  type TraceContext,
} from "@golem/view";
import { Fragment } from "react";

/** The class that fills each part of the bar and its swatch. */
export const PART_COLOR: Record<ContextKey, string> = {
  system: "bg-ctx-system",
  tools: "bg-ctx-tools",
  user: "bg-ctx-user",
  assistant: "bg-ctx-replies",
  tool_results: "bg-ctx-results",
  summary: "bg-ctx-summary",
};

/** Hatched, so the reserve and the cleared results read without colour. */
const HATCH = { background: "repeating-linear-gradient(135deg, var(--color-line-strong) 0 2px, transparent 2px 4px)" };

/** How full a model call's context window was, and what filled it. */
export function ContextMeter({ context, provider, inputs = [] }: { context: TraceContext; provider: string | null; inputs?: readonly InputRow[] }) {
  const used = contextUsed(context);
  const size = context.window ?? null;
  const total = Math.max(size ?? 0, used);
  const parts = CONTEXT_KEYS.map((key) => context.parts.find((part) => part.key === key) ?? { key, tokens: 0, chars: 0, items: [] }).filter(
    (part) => part.key !== "summary" || part.tokens > 0,
  );
  const warning = contextWarning(context);
  const note = cutNote(context, context.window_planned === true);
  const room = contextRoom(context);
  const clearedRow = clearedLegend(context);
  const cleared = clearedNote(context);
  const severe = contextLevel(used, size) === "full";
  const summary = contextSummary(used, size, context.window_estimated ?? false);
  return (
    <section aria-label="Context window" className="flex flex-col gap-2 border-b border-line px-4 py-3">
      <div className="flex items-baseline gap-2">
        <p className="text-meta text-ink">
          Context · {(context.used ?? null) === null ? "≈" : ""}
          {summary}
          {size === null ? " · window unknown" : ""}
        </p>
        <span className="ml-auto text-xs text-faint" title="The provider reports only the total. golem splits it by characters, about 4 per token.">
          estimated split
        </span>
      </div>
      <div aria-hidden="true" className="flex h-2 w-full gap-px overflow-hidden rounded-full bg-line">
        {parts
          .filter((part) => part.tokens > 0 && total > 0)
          .map((part) => (
            <span key={part.key} className={PART_COLOR[part.key]} style={{ width: `${(part.tokens / total) * 100}%` }} />
          ))}
        {room === null || room.reserve === 0 || total === 0 ? null : (
          <span data-part="reserve" className="ml-auto" style={{ ...HATCH, width: `${(room.reserve / total) * 100}%` }} />
        )}
      </div>
      {cleared === null ? null : (
        <p role="note" className="text-xs text-muted">
          {cleared}
        </p>
      )}
      {note === null ? null : (
        <p role="note" className={`text-xs ${note.warn ? "text-wait" : "text-muted"}`}>
          {note.text}
        </p>
      )}
      <ul aria-label="What fills the context" className="flex max-w-sm flex-col gap-0.5 text-meta">
        {parts.map((part) => (
          <Fragment key={part.key}>
            <li className="flex items-center gap-2">
              <span aria-hidden="true" className={`size-2 shrink-0 rounded-xs ${PART_COLOR[part.key]}`} />
              <span className="text-muted">{CONTEXT_LABELS[part.key]}</span>
              {part.key === "tools" ? <span className="text-faint"> · {(part.items ?? []).length} tools</span> : null}
              <span className="ml-auto text-ink tabular-nums">{formatTokens(part.tokens)}</span>
            </li>
            {part.key === "user"
              ? inputs.map((input, index) => (
                  <li key={`${input.file}:${index}`} data-part="picture" className="flex flex-wrap items-baseline gap-x-2 pl-4">
                    <span aria-hidden="true" className={`size-2 shrink-0 self-center rounded-xs ${PART_COLOR.user}`} />
                    <span className="min-w-0 truncate text-muted">{input.name}</span>
                    <span className="ml-auto text-ink tabular-nums">{input.tokens === null ? "" : input.tokens.toLocaleString("en-US")}</span>
                    <span className="w-full pl-4 text-xs text-faint">{input.detail}</span>
                  </li>
                ))
              : null}
          </Fragment>
        ))}
        {size === null ? null : (
          <li className="flex items-center gap-2">
            <span aria-hidden="true" className="size-2 shrink-0 rounded-xs border border-line-strong" />
            <span className="text-muted">{CONTEXT_LABELS.free}</span>
            <span className="ml-auto text-ink tabular-nums">{formatTokens(room?.free ?? Math.max(0, size - used))}</span>
          </li>
        )}
        {room === null || room.reserve === 0 ? null : (
          <li className="flex items-center gap-2">
            <span aria-hidden="true" className="size-2 shrink-0 rounded-xs border border-line-strong" style={HATCH} />
            <span className="text-muted">{CONTEXT_LABELS.reserve}</span>
            <span className="ml-auto text-ink tabular-nums">{formatTokens(room.reserve)}</span>
          </li>
        )}
        {clearedRow === null ? null : (
          <li className="flex items-center gap-2 text-faint">
            <span aria-hidden="true" className="size-2 shrink-0 rounded-xs border border-dashed border-line-strong" style={HATCH} />
            <span>{clearedRow}</span>
          </li>
        )}
      </ul>
      {warning === null ? null : <p className={`text-xs ${severe ? "text-deny" : "text-wait"}`}>{warning}</p>}
      {size === null ? <p className="text-xs text-faint">{windowUnknownHint(provider)}</p> : null}
    </section>
  );
}
