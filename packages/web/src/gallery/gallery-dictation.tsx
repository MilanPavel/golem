import { DictationButton, DictationLine } from "../features/composer/dictation-button.tsx";
import type { DictationFailure, DictationState } from "../features/composer/dictation.ts";
import { SendIcon } from "../ui/icons.tsx";

const BOXES: readonly (readonly [string, string, DictationState, DictationFailure | null])[] = [
  ["Dictation idle", "Why do these requests slow down?", "idle", null],
  ["Dictation listening", "Why do these requests slow", "listening", null],
  ["Dictation not allowed", "", "idle", "denied"],
  ["Dictation without a model", "", "idle", "unsupported"],
];

/** The microphone in the composer's row, idle, listening and refused. Only the desktop app on a Mac shows it. */
export function DictationGallery({ theme }: { theme: string }) {
  return (
    <section className="mt-6" id={`${theme === "kiln" ? "kiln-" : ""}dictation`}>
      <h3 className="mb-2 font-mono text-xs text-faint">Dictation</h3>
      <div className="flex max-w-xl flex-col gap-4">
        {BOXES.map(([label, text, state, failure]) => (
          <div key={label} role="region" aria-label={`${label}, ${theme}`} className="flex flex-col gap-1.5">
            <div className="flex flex-col gap-2.5 rounded-xl border border-line-strong bg-surface py-3 pr-3 pl-4 shadow-soft">
              <p className="min-h-6 text-base leading-normal text-ink">{text === "" ? <span className="text-muted">Message golem</span> : text}</p>
              <div className="-ml-2 flex flex-nowrap items-center gap-0.5">
                <div className="ml-auto flex shrink-0 flex-nowrap items-center gap-0.5">
                  <DictationButton state={state} onToggle={() => undefined} />
                  <span className="grid size-9 place-items-center rounded-md border border-clay bg-clay text-on-clay opacity-50">
                    <SendIcon />
                  </span>
                </div>
              </div>
            </div>
            <DictationLine state={state} failure={failure} />
          </div>
        ))}
      </div>
    </section>
  );
}
