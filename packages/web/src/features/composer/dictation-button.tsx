import { cn } from "../../ui/cn.ts";
import { MicIcon } from "../../ui/icons.tsx";
import { dictationHint, type DictationFailure, type DictationState } from "./dictation.ts";

/** The microphone in the composer's row: press to start, press again to stop. One name, so `aria-pressed` carries the state. */
export function DictationButton({ state, disabled = false, onToggle }: { state: DictationState; disabled?: boolean; onToggle: () => void }) {
  const on = state !== "idle";
  const waiting = state === "starting" || state === "stopping";
  return (
    <button
      type="button"
      aria-label="Dictate"
      aria-pressed={state === "listening" || state === "starting"}
      aria-busy={waiting ? "true" : undefined}
      title={state === "listening" ? "Stop dictating" : "Dictate"}
      disabled={disabled && !on}
      onClick={onToggle}
      className={cn(
        "grid size-9 place-items-center rounded-md border border-transparent outline-offset-2 outline-clay focus-visible:outline-2 disabled:pointer-events-none disabled:opacity-50",
        on ? "border-clay bg-clay text-on-clay hover:brightness-105" : "text-muted hover:bg-sunken hover:text-ink",
        waiting && "opacity-70",
      )}
    >
      <MicIcon className={cn(state === "listening" && "motion-safe:animate-pulse")} />
    </button>
  );
}

/** The line under the message box: that it listens, or why it does not. A status, never a block. */
export function DictationLine({ state, failure }: { state: DictationState; failure: DictationFailure | null }) {
  const text = failure !== null ? dictationHint(failure) : state === "listening" ? "Listening… press the microphone again to stop." : null;
  if (text === null) return null;
  return (
    <p role="status" className="px-1 text-xs text-muted">
      {text}
    </p>
  );
}
