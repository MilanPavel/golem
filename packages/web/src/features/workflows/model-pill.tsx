import { useState } from "react";
import { shortModelName } from "@golem/view";
import type { WorkflowModelInfo } from "../../store/workflows.ts";
import { cn } from "../../ui/cn.ts";
import { SparkIcon } from "../../ui/icons.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "../../ui/popover.tsx";

/** What the model fact says: the model's short name, and whether it is golem's default because the file names none. */
export function modelFactWords(info: WorkflowModelInfo): { name: string; title: string; isDefault: boolean } {
  const written = info.model ?? null;
  const id = written ?? info.now ?? null;
  return id === null ? { name: "golem's default model", title: "No model is set up yet", isDefault: false } : { name: shortModelName(id), title: id, isDefault: written === null };
}

/** The note under the list: what a step with no model of its own gets, and what a step's own model does. */
export function modelPillHelp(info: WorkflowModelInfo): string {
  const first = info.model === null || info.model === undefined ? "No model is written in the file, so model steps use golem's default model (Settings › Models)." : "Written in the file, in @workflow(model=…).";
  return `${first} Every model step uses it, unless the step names its own. The list is the models you have set up.`;
}

const TRIGGER = "-mx-1.5 -my-0.5 inline-flex max-w-full items-center gap-1.5 rounded-md px-1.5 py-0.5 text-meta text-muted outline-offset-2 outline-clay hover:bg-sunken hover:text-ink focus-visible:outline-2";

/**
 * The model of a workflow, said once in the header's facts line (mock draft 3): its short name, then "default" when the file
 * writes none. With `onPick` it opens the picker: choosing a model writes the `model=` of `@workflow(...)` into the text, as an
 * unsaved edit like any other change. Without it, it opens only a note about what the model means.
 */
export function WorkflowModelFact({ info, models = [], onPick }: { info: WorkflowModelInfo; models?: readonly string[]; onPick?: (name: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const words = modelFactWords(info);
  const written = info.model ?? null;
  const listed = written !== null && !models.includes(written) ? [written, ...models] : models;
  const missing = info.ready === false;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger aria-label="Model of this workflow" title={words.title} className={cn(TRIGGER, "cursor-pointer")}>
        <SparkIcon className={cn("size-3.5 shrink-0", missing ? "text-deny" : "text-faint")} />
        <span className={cn("min-w-0 truncate", missing ? "text-deny" : undefined)}>{words.name}</span>
        {words.isDefault ? <span className="text-faint">· default</span> : null}
        {missing ? <span className="text-deny">· not set up here</span> : null}
      </PopoverTrigger>
      <PopoverContent align="start" aria-label="Model of this workflow" className="flex w-80 flex-col gap-1 max-sm:w-72">
        <p className="px-1 text-meta font-medium text-faint">The model of this workflow</p>
        {onPick === undefined ? (
          <p className="px-1 py-1 text-sm text-ink">{words.isDefault ? `${words.name}, golem's default model` : words.name}</p>
        ) : (
          <>
            {listed.length === 0 ? <p className="px-1 py-1.5 text-sm text-muted">No model is set up yet. Set one up in Settings › Models.</p> : null}
            <ul className="flex max-h-64 flex-col gap-0.5 overflow-y-auto">
              <li>
                <button
                  type="button"
                  aria-pressed={written === null}
                  onClick={() => {
                    setOpen(false);
                    if (written !== null) onPick(null);
                  }}
                  className={cn("flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm text-ink outline-offset-2 outline-clay hover:bg-line focus-visible:outline-2", written === null ? "bg-sunken" : undefined)}
                >
                  <span className="min-w-0 flex-1 truncate">golem&apos;s default model</span>
                  <span className="text-xs text-faint">{written === null ? "now" : "removes model="}</span>
                </button>
              </li>
              {listed.map((name) => (
                <li key={name}>
                  <button
                    type="button"
                    aria-pressed={written === name}
                    title={name}
                    onClick={() => {
                      setOpen(false);
                      if (written !== name) onPick(name);
                    }}
                    className={cn("flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm text-ink outline-offset-2 outline-clay hover:bg-line focus-visible:outline-2", written === name ? "bg-sunken" : undefined)}
                  >
                    <span className="min-w-0 flex-1 truncate">{name}</span>
                    {written === name ? <span className="text-xs text-faint">written</span> : null}
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
        <p className="border-t border-line px-1 pt-2 text-meta text-faint">{modelPillHelp(info)}</p>
      </PopoverContent>
    </Popover>
  );
}
