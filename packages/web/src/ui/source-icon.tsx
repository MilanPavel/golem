import { cn } from "./cn.ts";
import { ProviderIcon } from "./provider-icons.tsx";

export type SourceState = "working" | "waiting" | "idle" | "ended";

// The corner mark for a session's state. Idle and ended show none: the row's own text says it.
const CORNER: Partial<Record<SourceState, string>> = {
  working: "bg-clay animate-pulse",
  waiting: "bg-wait",
};

const SOURCE_NAME: Record<"claude-code", string> = {
  "claude-code": "Claude Code",
};

export type SourceIconProps = {
  source: "claude-code";
  state?: SourceState;
  className?: string;
};

/** Where a session comes from: Claude's mark, with a small corner for its state. Its name and state are read aloud, so colour is not the only signal. */
export function SourceIcon({ source, state, className }: SourceIconProps) {
  const corner = state === undefined ? undefined : CORNER[state];
  const label = state === undefined ? SOURCE_NAME[source] : `${SOURCE_NAME[source]}, ${state}`;
  return (
    <span className={cn("relative inline-flex shrink-0", className)}>
      <ProviderIcon provider="claude" width={15} height={15} className="text-claude" />
      {corner === undefined ? null : (
        <span aria-hidden="true" className={cn("absolute -right-0.5 -bottom-0.5 size-source-badge rounded-xs ring-1 ring-bg", corner)} />
      )}
      <span className="sr-only">{label}</span>
    </span>
  );
}
