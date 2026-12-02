import type { ComponentProps, KeyboardEvent, ReactNode, RefObject } from "react";
import { Badge } from "../../../ui/badge.tsx";
import { Button } from "../../../ui/button.tsx";
import { cn } from "../../../ui/cn.ts";
import { CloseIcon, SendIcon, StopIcon } from "../../../ui/icons.tsx";
import { Input } from "../../../ui/input.tsx";
import { Kbd } from "../../../ui/kbd.tsx";
import { PixelGolem } from "../../../ui/pixel-golem.tsx";
import type { WorkflowOutlineStep, WorkflowProposeResult } from "../../../store/workflows.ts";
import type { StepChange } from "../text.ts";
import { STAGES, type AskStage, type LiveAsk } from "./ask-live.tsx";

/** Text with each "step N" turned into a button that selects that step, when the workflow has one. */
export function AnswerText({ text, steps, onPick }: { text: string; steps: readonly WorkflowOutlineStep[]; onPick: (step: WorkflowOutlineStep) => void }) {
  return (
    <p className="whitespace-pre-wrap text-sm leading-relaxed wrap-anywhere">
      {text.split(/(\bstep \d+\b)/i).map((part, at) => {
        const found = /^step (\d+)$/i.exec(part);
        const step = found === null ? undefined : steps[Number(found[1]) - 1];
        if (step === undefined) return part;
        return (
          <button key={at} type="button" onClick={() => onPick(step)} className="rounded-sm bg-clay-soft px-1 font-medium text-clay-ink underline-offset-2 outline-offset-2 outline-clay hover:underline focus-visible:outline-2">
            {part}
          </button>
        );
      })}
    </p>
  );
}

/** Seconds as one decimal: `3.7 s`. */
export function seconds(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(1)} s`;
}

/** One line of the stages list: what golem did or is doing, and how long it took. */
export type StageRow = { stage: AskStage; label: string; state: "done" | "now" | "next"; took: number | null };

const DOING: Record<AskStage, string> = {
  reading: "Reading the workflow",
  thinking: "Thinking it through",
  writing: "Writing the reply",
  checking: "Running the checks",
};

/**
 * The stages as a short list. The ones that are over are done, with their time; the stage golem is in is now; reading, thinking and
 * writing that have not come yet wait. Checking shows only once it is reached: a question has no checks to run.
 */
export function stageRows(live: LiveAsk, startedAt: number): StageRow[] {
  const here = STAGES.indexOf(live.stage ?? "reading");
  const began = (stage: AskStage): number | undefined => (stage === "reading" ? startedAt : live.marks[stage]);
  return STAGES.flatMap((stage, at) => {
    if (at > here && stage === "checking") return [];
    const state = at < here ? "done" : at === here ? "now" : "next";
    const next = STAGES[at + 1];
    const from = began(stage);
    const to = next === undefined ? undefined : began(next);
    return [{ stage, label: DOING[stage], state, took: state === "done" && from !== undefined && to !== undefined ? to - from : null }];
  });
}

function Mark({ state }: { state: StageRow["state"] }) {
  if (state === "done") {
    return (
      <svg aria-hidden="true" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-allow">
        <path d="M3.5 8.5l3 3 6-6.5" />
      </svg>
    );
  }
  if (state === "now") return <span aria-hidden="true" className="size-3 animate-spin rounded-full border-2 border-clay-soft border-t-clay motion-reduce:animate-none" />;
  return <span aria-hidden="true" className="size-1.5 rounded-full bg-line-strong" />;
}

/** The sheet that rises above the ask box. It lies over the lower part of the page and is as wide as the box. */
function Sheet({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="absolute inset-x-0 bottom-full z-10 mb-1 flex max-h-96 flex-col overflow-hidden rounded-lg border border-line bg-surface shadow-soft">
      {children}
    </div>
  );
}

/** One chip: a small round button. The main one for a state is filled. The ask box's sheet and the golem's card share it. */
export function AskChip({ primary = false, className, type = "button", ...props }: ComponentProps<"button"> & { primary?: boolean }) {
  return (
    <button
      type={type}
      className={cn("rounded-full border px-2.5 py-1 text-meta outline-offset-2 outline-clay focus-visible:outline-2", primary ? "border-clay bg-clay text-on-clay hover:brightness-105" : "border-line-strong bg-bg hover:border-clay hover:text-clay-ink", className)}
      {...props}
    />
  );
}

/** What can be asked, one of them a click away. They come up when the box has focus. */
export function AskSuggest({ chips, onAsk }: { chips: readonly { label: string; sentence: string }[]; onAsk: (sentence: string, label: string) => void }) {
  return (
    <Sheet label="Suggestions">
      <div className="flex flex-wrap gap-1.5 px-3 py-2.5">
        <span className="w-full text-meta text-faint">Try one, or write your own</span>
        {chips.map((chip) => (
          // A press must not take the focus off the box, or the chips would go before the click lands.
          <AskChip key={chip.label} onMouseDown={(event) => event.preventDefault()} onClick={() => onAsk(chip.sentence, chip.label)}>
            {chip.label}
          </AskChip>
        ))}
      </div>
    </Sheet>
  );
}

/** The cursor after text that is still coming. */
function Cursor() {
  return <span aria-hidden="true" className="animate-pulse text-clay motion-reduce:animate-none">▍</span>;
}

/** What golem is doing: the question, the time and Stop, a moving bar, the stages, and the reply as it is written. */
export function AskWorking({ question, elapsed, rows, text, onStop }: { question: string | null; elapsed: number; rows: readonly StageRow[]; text: string; onStop: () => void }) {
  return (
    <Sheet label="golem is working">
      <div className="flex items-center gap-3 px-3 pt-2.5 pb-2 text-meta">
        <span className="min-w-0 flex-1 truncate font-semibold">{question ?? "Your question"}</span>
        <span className="whitespace-nowrap text-muted tabular-nums">{seconds(elapsed)}</span>
        <Button size="sm" aria-label="Stop" onClick={onStop}>
          <StopIcon className="size-3" />
          Stop
        </Button>
      </div>
      <div aria-hidden="true" className="relative h-0.5 shrink-0 overflow-hidden bg-line">
        <div className="h-full w-1/3 animate-slide rounded-xs bg-clay motion-reduce:animate-none" />
      </div>
      <div className="flex min-h-0 flex-col gap-2 overflow-y-auto px-3 py-2">
        <ol aria-label="Stages" className="flex flex-col gap-1 text-meta">
          {rows.map((row) => (
            <li key={row.stage} aria-current={row.state === "now" ? "step" : undefined} className={cn("flex items-center gap-2", row.state === "now" ? "text-ink" : row.state === "done" ? "text-muted" : "text-faint")}>
              <span className="flex size-3.5 shrink-0 items-center justify-center">
                <Mark state={row.state} />
              </span>
              <span>
                {row.label}
                {row.state === "now" ? "…" : ""}
              </span>
              <span className="ml-auto text-faint tabular-nums">{row.took === null ? "" : seconds(row.took)}</span>
            </li>
          ))}
        </ol>
        <div role="status" aria-label="The reply so far" className="max-w-prose text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap text-ink-soft">
          {text}
          {text === "" ? null : <Cursor />}
        </div>
      </div>
    </Sheet>
  );
}

type ReplyProps = {
  asked: string | null;
  proposal: WorkflowProposeResult;
  /** An answer changes nothing: no Keep. */
  answerOnly: boolean;
  steps: readonly WorkflowOutlineStep[];
  changes: readonly { change: StepChange; title: string }[];
  /** How many lines the change touches. */
  lines: number;
  /** How many problems the checks found in the proposal. */
  problems: number;
  /** How long golem took, in ms; null when not known. */
  took: number | null;
  onPick: (step: WorkflowOutlineStep) => void;
  onKeep: () => void;
  onChange: () => void;
  onClose: () => void;
};

/** What golem said to the ask, above the ask box: an answer (nothing is changed) or a change (shown in the editor, not saved yet). */
export function AskReply({ asked, proposal, answerOnly, steps, changes, lines, problems, took, onPick, onKeep, onChange, onClose }: ReplyProps) {
  const time = took === null ? "" : ` · ${seconds(took)}`;
  return (
    <Sheet label={answerOnly ? "Answer" : "Proposal"}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 pt-2.5 pb-2 text-meta">
        {asked === null ? null : <span className="min-w-0 flex-1 font-semibold wrap-anywhere">{asked}</span>}
        <Badge tone={answerOnly ? "neutral" : "wait"}>{answerOnly ? "Answer · nothing is changed" : "Change · not saved yet"}</Badge>
        <Button size="sm" kind="ghost" aria-label="Close" onClick={onClose}>
          <CloseIcon className="size-3" />
        </Button>
      </div>
      <div className="flex min-h-0 flex-col gap-2 overflow-y-auto px-3 pb-2">
        {answerOnly ? (
          <>
            <AnswerText text={proposal.answer ?? proposal.note} steps={steps} onPick={onPick} />
            <p className="text-meta text-faint">Click a step to see it. Ask more below.</p>
          </>
        ) : (
          <>
            {proposal.note === "" ? null : <p className="max-w-prose text-sm leading-relaxed wrap-anywhere">{proposal.note}</p>}
            {changes.length === 0 ? null : (
              <ul aria-label="What changes" className="flex list-disc flex-col gap-1 pl-5 text-sm">
                {changes.map((one, at) => (
                  <li key={at}>
                    <span className={one.change === "new" ? "text-allow" : "text-clay-ink"}>{one.change === "new" ? "New" : "Changed"}</span> · <b>{one.title}</b>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-line px-3 py-2 text-meta text-muted">
        {answerOnly ? (
          <>
            <span className="min-w-0 flex-1 wrap-anywhere">
              {proposal.model}
              {time}
            </span>
            <Button size="sm" onClick={onClose}>
              Done
            </Button>
          </>
        ) : (
          <>
            <span className="min-w-0 flex-1 wrap-anywhere">
              {lines === 1 ? "1 line changed" : `${lines} lines changed`}, shown in the editor · {problems === 0 ? "the checks pass" : problems === 1 ? "1 problem in the checks" : `${problems} problems in the checks`}
              {time}
            </span>
            <Button size="sm" kind="ghost" onClick={onChange}>
              Change it…
            </Button>
            <Button size="sm" kind="primary" onClick={onKeep}>
              Keep
            </Button>
            <Button size="sm" onClick={onClose}>
              Undo
            </Button>
          </>
        )}
      </div>
    </Sheet>
  );
}

type BoxProps = {
  value: string;
  onChange: (value: string) => void;
  onAsk: () => void;
  onStop: () => void;
  /** With a proposal on the screen the same box refines it. */
  refining: boolean;
  /** golem is working: the input waits and the send button is a stop button. */
  working: boolean;
  /** The step the question is about: its name sits in the box as a tag. Null: the whole workflow. */
  about: string | null;
  onClearAbout: () => void;
  inputRef: RefObject<HTMLInputElement | null>;
  /** Told when the focus enters the box (or its sheet) and when it leaves. */
  onFocusChange: (inside: boolean) => void;
  /** The sheet above the box: the chips, the stages, an answer or a change. */
  sheet: ReactNode;
};

/** The ask box at the bottom of the editor: the golem mark, one line, ⌘K and a button. Its sheet rises above it. */
export function AskBox({ value, onChange, onAsk, onStop, refining, working, about, onClearAbout, inputRef, onFocusChange, sheet }: BoxProps) {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || working) return;
    inputRef.current?.blur();
    onFocusChange(false);
  };
  return (
    <div
      className="relative mx-auto w-full max-w-column shrink-0"
      onKeyDown={onKeyDown}
      onFocus={() => onFocusChange(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) onFocusChange(false);
      }}
    >
      {sheet}
      <form
        className="flex items-center gap-2 rounded-lg border border-line-strong bg-surface py-1.5 pr-1.5 pl-3 focus-within:border-clay"
        onSubmit={(event) => {
          event.preventDefault();
          if (working) onStop();
          else onAsk();
        }}
      >
        <PixelGolem state={working ? "thinking" : "idle"} size="sm" />
        {about === null || working ? null : (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-clay-soft py-0.5 pr-1 pl-2 text-meta whitespace-nowrap text-clay-ink">
            {about}
            <button type="button" aria-label="Ask about the whole workflow" title="Ask about the whole workflow" onClick={onClearAbout} className="flex size-4 items-center justify-center rounded-xs outline-offset-2 outline-clay hover:bg-clay hover:text-on-clay focus-visible:outline-2">
              <CloseIcon className="size-3" />
            </button>
          </span>
        )}
        <Input
          ref={inputRef}
          aria-label={refining ? "One more sentence on the proposal" : "Ask golem to change this workflow"}
          placeholder={working ? "golem is working…" : refining ? "One more sentence on top of this proposal" : about === null ? "Ask about this workflow, or say what to change" : "Ask about this step, or say what to change"}
          value={working ? "" : value}
          disabled={working}
          onChange={(event) => onChange(event.target.value)}
          className="min-w-0 flex-1 border-transparent bg-transparent px-1 py-1"
        />
        {working ? null : <Kbd>⌘K</Kbd>}
        {working ? (
          <Button kind="ink" size="sm" type="submit" aria-label="Stop asking">
            <StopIcon className="size-4" />
          </Button>
        ) : (
          <Button kind="primary" size="sm" type="submit" aria-label={refining ? "Refine" : "Ask"} disabled={value.trim() === ""}>
            <SendIcon className="size-4" />
          </Button>
        )}
      </form>
    </div>
  );
}
