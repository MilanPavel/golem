import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { loopWords } from "@golem/view";
import type { WorkflowOutlineStep, WorkflowProblem, WorkflowReadOutputResult } from "../../../store/workflows.ts";
import { cn } from "../../../ui/cn.ts";
import { CheckIcon, CloseIcon, CodeIcon, EyeIcon, InboxIcon, PlugIcon, RefreshIcon, SettingsAgentsIcon, SettingsSkillsIcon, SparkIcon, StartIcon } from "../../../ui/icons.tsx";
import { groupWords, repeatWords, stepKindWords, stepRange, type StepChange } from "../text.ts";
import { smallRuns, stops } from "./fold.ts";
import { PixelGolem } from "../../../ui/pixel-golem.tsx";
import { SmallFold, SmallLine } from "./small-steps.tsx";
import { isLive, matchSteps, triesAllowed, tryOf, type FollowedRun } from "./run-follow.ts";
import { pathState, travelled, usuallyWords, type PathState } from "./run-path.ts";
import { RunResultBox, StepRunLines } from "./run-lines.tsx";

export function ProblemMark({ problem }: { problem: WorkflowProblem }) {
  return <span aria-hidden="true">{problem.severity === "error" ? "✕" : "!"}</span>;
}

/** What a step is, in words: a model call reads "Model call", an end "Result" or "Error", the rest as the shared words have it. */
export function kindWords(kind: string, end?: string | null): string {
  if (kind === "end") return end === "fail" ? "Error" : "Result";
  return kind === "llm" ? "Model call" : stepKindWords(kind);
}

function rangeText(first: number, last: number): string {
  return first === last ? `${first}` : `${first}–${last}`;
}

/** "12–14", or "12" for a step of one line. Null when the daemon sent no lines. */
export function linesText(step: WorkflowOutlineStep): string | null {
  const range = stepRange(step);
  return range === null ? null : rangeText(range[0], range[1]);
}

type Loop = NonNullable<WorkflowOutlineStep["loop"]>;

/** The first and last line of a loop (from 1), or null when the daemon sent none. */
export function loopRange(loop: Loop): [number, number] | null {
  const first: unknown = loop.lines[0];
  const last: unknown = loop.lines[1];
  if (typeof first !== "number" || !Number.isInteger(first) || first < 1) return null;
  return [first, typeof last === "number" && Number.isInteger(last) && last >= first ? last : first];
}

/** How a step's mark looks: clay for a call to a model, green for Finish, red for Give up, plain for the rest. */
export type StepTone = "model" | "finish" | "fail" | "plain";

export function stepTone(step: WorkflowOutlineStep): StepTone {
  if (step.kind === "end") return step.end === "fail" ? "fail" : "finish";
  return step.kind === "llm" || step.kind === "agent" || step.kind === "skill" ? "model" : "plain";
}

const ICON = "size-4";

/** The small icon of a step's kind. The step that reads the inputs is the start. */
function KindIcon({ step }: { step: WorkflowOutlineStep }) {
  switch (step.kind) {
    case "end":
      return step.end === "fail" ? <CloseIcon className={ICON} /> : <CheckIcon className={ICON} />;
    case "llm":
      return <SparkIcon className={ICON} />;
    case "agent":
      return <SettingsAgentsIcon className={ICON} />;
    case "skill":
      return <SettingsSkillsIcon className={ICON} />;
    case "review":
      return <EyeIcon className={ICON} />;
    case "notify":
      return <InboxIcon className={ICON} />;
    case "tool":
      return <PlugIcon className={ICON} />;
    default:
      return step.title === "Take the inputs" ? <StartIcon className={ICON} /> : <CodeIcon className={ICON} />;
  }
}

/** The round mark on the rail: an icon for the kind; clay for a call to a model, green for Finish, red for Give up or a step with a problem. A dashed ring says the step runs only sometimes. */
function Node({ step, problems, lit = false, maybe = false, state = "none" }: { step: WorkflowOutlineStep; problems: readonly WorkflowProblem[]; lit?: boolean; maybe?: boolean; state?: PathState }) {
  const failing = problems.some((problem) => problem.severity === "error") || state === "failed";
  const tone = failing ? "fail" : stepTone(step);
  return (
    <span
      aria-hidden="true"
      data-tone={tone}
      data-path={state === "none" ? undefined : state}
      data-maybe={maybe ? "true" : undefined}
      title={maybe ? "Runs only sometimes" : undefined}
      className={cn(
        "relative z-10 flex size-8 shrink-0 items-center justify-center rounded-full border-2",
        maybe && "border-dashed",
        tone === "fail" ? "border-deny bg-deny-soft text-deny" : tone === "finish" ? "border-allow bg-allow-soft text-allow" : tone === "model" ? "border-clay bg-clay-soft text-clay-ink" : "border-line-strong bg-surface text-muted",
        lit && "border-clay ring-4 ring-clay-soft",
      )}
    >
      {state === "working" ? <PixelGolem state="thinking" size="sm" className="pixel-golem-walk" /> : <KindIcon step={step} />}
      {state === "done" || state === "failed" ? (
        <span className={cn("absolute -right-1 -bottom-1 flex size-3.5 items-center justify-center rounded-full border-2 border-bg text-bg", state === "done" ? "bg-allow" : "bg-deny")}>{state === "done" ? <CheckIcon className="size-2" /> : <span className="text-xs leading-none font-bold">!</span>}</span>
      ) : null}
    </span>
  );
}

/** What a `next` entry says before its arrow: what the code said when it stops, else the reason. */
function whenWords(one: { when: string; text?: string | null }): string {
  if (one.text) return one.text;
  return one.when === "error" ? "An error" : one.when === "else" ? "Otherwise" : one.when;
}

/** A stop: the workflow gives up here. A red line, a cross, the reason and an arrow to Give up. */
function StopLine({ one }: { one: { when: string; text?: string | null } }) {
  return (
    <span data-stop="" className="flex items-baseline gap-1.5 text-meta text-deny">
      <span aria-hidden="true" className="w-3 shrink-0 text-center">
        ✕
      </span>
      <span className="min-w-0 wrap-anywhere">
        {whenWords(one)} → <span className="font-medium">Give up</span>
      </span>
    </span>
  );
}

/** What happens after a step, as quiet lines: a mark, the condition, an arrow and where it goes. A stop is red; one that leaves a loop is said at the foot of the loop's frame instead. */
function NextLines({ step }: { step: WorkflowOutlineStep }) {
  const next = (step.next ?? []).filter((one) => one.to !== "fail" || one.scope !== "loop");
  if (next.length === 0) return null;
  return (
    <span className="mt-1 flex flex-col gap-px">
      {next.map((one, at) =>
        one.to === "fail" ? (
          <StopLine key={at} one={one} />
        ) : (
          <span key={at} className="flex items-baseline gap-1.5 text-meta text-muted">
            <span aria-hidden="true" className="w-3 shrink-0 text-center text-faint">
              {one.to === "finish" ? "✓" : "↻"}
            </span>
            <span className="min-w-0 wrap-anywhere">
              {whenWords(one)} → <span className="text-ink-soft">{one.to === "next_try" ? "next try" : one.to === "finish" ? "Finish" : one.to}</span>
            </span>
          </span>
        ),
      )}
    </span>
  );
}

/** Small names under a step: what the first step takes, what Finish gives back. */
function Pills({ label, names }: { label: string; names: readonly string[] }) {
  if (names.length === 0) return null;
  return (
    <span role="list" aria-label={label} className="mt-1.5 flex flex-wrap items-center gap-1">
      <span aria-hidden="true" className="mr-1 text-xs text-faint">
        {label}
      </span>
      {names.map((name) => (
        <span key={name} role="listitem" className="rounded-md bg-sunken px-1.5 text-xs text-ink-soft">
          {name}
        </span>
      ))}
    </span>
  );
}

type RowProps = {
  step: WorkflowOutlineStep;
  open: boolean;
  last: boolean;
  problems: readonly WorkflowProblem[];
  change?: StepChange;
  /** What the last run did with the step, in words, and whether it failed. */
  lastRun?: { text: string; failed: boolean } | null;
  /** What an open step shows. */
  details?: ReactNode;
  /** What the followed run says under the step, when there is one. */
  runLines?: ReactNode;
  /** The step works now in the run the page follows. */
  lit?: boolean;
  /** What the step takes, as names: for the step that reads the inputs. */
  takes?: readonly string[];
  /** The run has not reached the step: this says so (only for a run that is over). */
  notReached?: string;
  /** How the run drawn on the path stands with the step. */
  state?: PathState;
  /** The rail below the step is travelled by the run drawn on the path. */
  ran?: "live" | "quiet";
  /** How long the step usually takes, in words. */
  usual?: string;
  onToggle: () => void;
  /** Shows the step's lines in the code. */
  onLines: () => void;
};

/** The kinds that are plain Python or an end: they say nothing at the right of the row. */
const PLAIN_KINDS = new Set(["code", "step", "end"]);

/** One step on the rail: the mark, the name, a small note at the right (its kind when it is not plain Python, its line on hover), then what it does and what happens next. Click the row to open it. */
function StepRow({ step, open, last, problems, change, lastRun = null, details, runLines, lit = false, takes, notReached, state = "none", ran, usual, onToggle, onLines }: RowProps) {
  const lines = linesText(step);
  const model = stepTone(step) === "model";
  const kind = PLAIN_KINDS.has(step.kind) ? null : kindWords(step.kind, step.end);
  // A step in a loop frame, or an end, does not say "Once for each attempt in (1, 2)": the frame says it.
  const showRepeat = Boolean(step.for_each) && !step.loop && step.kind !== "end";
  return (
    <div data-lit={lit ? "true" : undefined} className={cn("group relative flex flex-col rounded-2xl", open && "bg-surface shadow-soft ring-1 ring-line", change === "new" && !open && "border border-dashed border-allow bg-allow-soft", change === "changed" && !open && "border border-clay")}>
      {last || open ? null : <span aria-hidden="true" data-rail={ran} className={cn("absolute top-10.5 -bottom-2.5 left-5.25 w-0.5 rounded-xs transition-colors motion-reduce:transition-none", ran === "live" ? "bg-clay" : ran === "quiet" ? "bg-clay/50" : "bg-line")} />}
      <div className="relative flex items-start">
        <button type="button" data-flow-row="" aria-expanded={open} aria-current={open ? "step" : undefined} onClick={onToggle} className="flex min-w-0 flex-1 gap-3.5 rounded-2xl py-2 pr-3 pl-1.5 text-left outline-offset-2 outline-clay hover:bg-surface/75 focus-visible:outline-2">
          <Node step={step} problems={problems} lit={lit} maybe={step.maybe === true && step.kind !== "end"} state={state} />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className={"flex min-h-8 items-baseline gap-2.5 pt-1"}>
              <span className="min-w-0 flex-1 text-label font-semibold wrap-anywhere">
                {step.title}
                {step.item ? <span className="ml-2 text-xs font-normal text-faint tabular-nums">{step.item}</span> : null}
              </span>
              {change === undefined ? null : <span className={cn("shrink-0 text-xs", change === "new" ? "text-allow" : "text-clay-ink")}>{change}</span>}
              {kind === null && usual === undefined ? null : (
                <span className="shrink-0 text-xs text-faint">
                  {kind === null ? null : <span className={model ? "text-clay-ink" : undefined}>{kind}</span>}
                  {kind === null || usual === undefined ? null : " · "}
                  {usual}
                </span>
              )}
            </span>
            {step.does ? <span className="-mt-0.5 text-meta text-muted wrap-anywhere">{step.does}</span> : null}
            {showRepeat && step.for_each ? <span className="text-meta text-muted wrap-anywhere">↻ {repeatWords(step.for_each)}</span> : null}
            {takes === undefined ? null : <Pills label="Takes" names={takes} />}
            {step.kind === "end" && step.end !== "fail" ? <Pills label="Gives back" names={step.gives ?? []} /> : null}
            <NextLines step={step} />
            {lastRun === null || open ? null : (
              <span className={cn("text-xs wrap-anywhere tabular-nums", lastRun.failed ? "text-deny" : "text-faint")}>{lastRun.failed ? `Last run failed: ${lastRun.text}` : `Last run: ${lastRun.text}`}</span>
            )}
            {notReached === undefined ? null : <span className="text-xs text-faint">{notReached}</span>}
            {problems.map((problem, at) => (
              <span key={at} className={cn("text-meta wrap-anywhere", problem.severity === "error" ? "text-deny" : "text-wait")}>
                <ProblemMark problem={problem} /> {problem.message}
              </span>
            ))}
          </span>
        </button>
        {lines === null ? null : (
          <button
            type="button"
            aria-label={`Show ${lines.includes("–") ? "lines" : "line"} ${lines} in the code`}
            onClick={onLines}
            className={cn("mt-3 mr-3 shrink-0 overflow-hidden rounded-sm py-px text-xs whitespace-nowrap text-faint tabular-nums outline-offset-2 outline-clay hover:bg-sunken hover:text-ink focus-visible:outline-2", open ? "w-auto px-1.5 opacity-100" : "w-0 px-0 opacity-0 group-focus-within:w-auto group-focus-within:px-1.5 group-focus-within:opacity-100 group-hover:w-auto group-hover:px-1.5 group-hover:opacity-100")}
          >
            {lines.includes("–") ? "lines" : "line"} {lines}
          </button>
        )}
      </div>
      {runLines}
      {open ? details : null}
    </div>
  );
}

/** Small round pips, one for each try of a loop: the ones before the present one, the present one, and the ones to come. */
function Pips({ at, total, end }: { at: number; total: number; end: "going" | "done" | "failed" | "over" }) {
  return (
    <span role="img" aria-label={`Try ${at} of ${total}`} className="inline-flex gap-1">
      {Array.from({ length: total }, (_, index) => {
        const tone = index < at - 1 ? "border-wait bg-wait" : index === at - 1 ? (end === "done" ? "border-allow bg-allow" : end === "failed" ? "border-deny bg-deny" : end === "over" ? "border-wait bg-wait" : "border-clay bg-clay") : "border-line-strong";
        return <i key={index} className={cn("size-2 rounded-full border-2", tone)} />;
      })}
    </span>
  );
}

/** The head of a loop frame: the loop icon, its title in bold, and its lines as a link. Click the head to band the loop's lines in the code. */
function LoopHead({ loop, picked, onPick, pips }: { loop: Loop; picked: boolean; onPick: () => void; pips?: ReactNode }) {
  const range = loopRange(loop);
  const lines = range === null ? null : rangeText(range[0], range[1]);
  return (
    <div className="relative flex items-center gap-2 px-3 pt-1.5 pb-1 text-meta text-muted">
      <button type="button" aria-pressed={picked} onClick={onPick} className="flex min-w-0 items-center gap-2 rounded-sm text-left outline-offset-2 outline-clay hover:text-ink focus-visible:outline-2">
        <RefreshIcon className="size-3.5 shrink-0" />
        <span className="text-label font-semibold text-ink wrap-anywhere">{loopWords(loop) ?? "A loop"}</span>
      </button>
      <span className="min-w-0 flex-1" />
      {pips}
      {lines === null ? null : (
        <button type="button" aria-label={`Show ${lines.includes("–") ? "lines" : "line"} ${lines} of ${loopWords(loop) ?? "the loop"} in the code`} onClick={onPick} className="rounded-sm px-1.5 py-px text-xs text-faint tabular-nums outline-offset-2 outline-clay hover:bg-sunken hover:text-ink focus-visible:outline-2">
          {lines.includes("–") ? "lines" : "line"} {lines}
        </button>
      )}
    </div>
  );
}

/** Why a step is dimmed while a run is followed: the run has not got to it. Undefined for a step that has run, or the end the run came to. */
function notReachedWords(step: WorkflowOutlineStep, ran: number, run: FollowedRun): string | undefined {
  if (ran > 0) return undefined;
  if (step.kind === "end") {
    const failedStep = run.steps.some((one) => one.status === "failed" || one.status === "in_doubt");
    if (step.end === "fail" ? run.run.status === "failed" && !failedStep : run.run.status === "done") return undefined;
  }
  return isLive(run.run) ? "Not reached yet" : "Not reached";
}

/** The pips of a loop's head: one for each try the loop allows (or has made, when the title does not say how many). */
function loopPips(loop: Loop, at: number, run: FollowedRun): ReactNode {
  if (at === 0) return null;
  const total = Math.max(at, triesAllowed(loop.title) ?? at);
  const end = isLive(run.run) ? "going" : run.run.status === "done" ? "done" : run.run.status === "failed" ? "failed" : "over";
  return <Pips at={at} total={total} end={end} />;
}

/**
 * The steps in order, on one line with a round mark each. Steps that run at the same time sit in one dashed frame:
 * the first of them carries its title and count, and the frame is drawn around them by their borders. Steps that share
 * a loop sit in one frame with a head that names the loop.
 */
export function Outline({
  steps,
  selected,
  problemsOf,
  changes,
  lastRunOf,
  detailsOf,
  onToggle,
  onLines,
  loop,
  reveal,
  run,
  takes,
  onRun,
  onAsk,
  usual,
}: {
  /** How long each step usually takes in ms, by its id (from `workflow.stats`). */
  usual?: ReadonlyMap<string, number>;
  /** What the first step takes, as names (the workflow's inputs). */
  takes?: readonly string[];
  /** R in the flow. Without it the hint is left out. */
  onRun?: () => void;
  /** ⌘K in the editor. Without it the hint is left out. */
  onAsk?: () => void;
  steps: readonly WorkflowOutlineStep[];
  selected: string | null;
  problemsOf: (step: WorkflowOutlineStep) => WorkflowProblem[];
  changes?: ReadonlyMap<string, StepChange>;
  /** What the last run did with a step, in words. */
  lastRunOf?: (step: WorkflowOutlineStep) => { text: string; failed: boolean } | null;
  /** What an open step shows under its row. */
  detailsOf?: (step: WorkflowOutlineStep) => ReactNode;
  onToggle: (step: WorkflowOutlineStep) => void;
  onLines: (step: WorkflowOutlineStep) => void;
  /** The picked loop (its id), and what a click on a loop's head does. Without it, the head is only a title. */
  loop?: { selected: string | null; onPick: (loop: Loop) => void };
  /** Scrolls this step's row into view whenever `nonce` changes. */
  reveal?: { id: string; nonce: number };
  /** The run the page follows: its steps are said under the outline's steps, the one that works is lit, the steps it has not reached are dimmed, and the result of a run that is done comes under the flow. */
  run?: (FollowedRun & { quiet?: boolean; onOpenRun?: () => void; onRunAgain?: () => void; onReadOutput?: (index: number) => Promise<WorkflowReadOutputResult> }) | null;
}) {
  const list = useRef<HTMLOListElement>(null);
  const runSteps = run?.steps;
  const matches = useMemo(() => (runSteps === undefined ? null : matchSteps(steps, runSteps)), [steps, runSteps]);
  const nonce = reveal?.nonce;
  const revealId = reveal?.id;
  useEffect(() => {
    if (nonce === undefined || revealId === undefined) return;
    const row = [...(list.current?.querySelectorAll("li[data-step]") ?? [])].find((item) => item.getAttribute("data-step") === revealId);
    row?.scrollIntoView?.({ block: "nearest" });
  }, [nonce, revealId]);
  const quiet = run?.quiet === true;
  const runs = useMemo(() => smallRuns(steps), [steps]);
  const runAt = useMemo(() => new Map(runs.map((one) => [one[0], one])), [runs]);
  /** The folds that are open, by the id of their first step. */
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  // A step that is picked (from the code, say) opens the fold it is in, so it can be seen. State is adjusted while
  // rendering, when the picked step changes, not in an effect.
  const [seen, setSeen] = useState<string | null>(null);
  if (seen !== selected) {
    setSeen(selected);
    const at = selected === null ? -1 : steps.findIndex((step) => step.id === selected);
    const fold = runs.find(([from, to]) => at >= from && at <= to);
    const first = fold === undefined ? undefined : steps[fold[0]]?.id;
    if (first !== undefined && !unfolded.has(first)) setUnfolded(new Set(unfolded).add(first));
  }
  if (steps.length === 0) return <p className="text-meta text-muted">No steps found in the code.</p>;

  /** One step's list item. `closing` is true for the last step of the outline or of its loop frame. */
  function item(step: WorkflowOutlineStep, at: number, closing: boolean) {
    const group = step.group ?? null;
    const before = at === 0 ? null : (steps[at - 1]?.group ?? null);
    const after = steps[at + 1]?.group ?? null;
    const first = group !== null && group !== before;
    const last = group !== null && group !== after;
    const size = first ? steps.slice(at).findIndex((other) => (other.group ?? null) !== group) : 0;
    const count = first ? (size < 0 ? steps.length - at : size) : 0;
    const given = matches?.get(step.id) ?? [];
    const lit = run !== undefined && run !== null && isLive(run.run) && given.some((one) => one.status === "running" || one.status === "waiting");
    return (
      <li key={step.id} data-step={step.id} className="flex flex-col">
        <div className={cn(group !== null && "flex flex-col gap-1.5 border-x border-dashed border-line-strong px-2 pb-1.5", first && "rounded-t-lg border-t pt-2", last && "rounded-b-lg border-b")}>
          {first ? (
            <span className="flex flex-wrap items-center gap-x-2 px-1 text-meta text-muted">
              <span className="text-label font-semibold text-ink">{groupWords(step)}</span>
              <span className="text-xs text-faint">· these {count} run at the same time</span>
            </span>
          ) : null}
          <StepRow
            step={step}
            open={selected === step.id}
            last={closing}
            problems={problemsOf(step)}
            change={changes?.get(step.id)}
            lastRun={lastRunOf?.(step)}
            details={detailsOf?.(step)}
            runLines={run === undefined || run === null ? undefined : <StepRunLines step={step} given={given} now={run.now} />}
            lit={lit}
            takes={at === 0 && takes !== undefined && takes.length > 0 && step.title === "Take the inputs" ? takes : undefined}
            notReached={run === undefined || run === null || quiet || isLive(run.run) ? undefined : notReachedWords(step, given.length, run)}
            state={run === undefined || run === null ? "none" : pathState(given)}
            ran={matches !== null && travelled(steps, matches, at) ? (quiet ? "quiet" : "live") : undefined}
            usual={usual?.has(step.id) ? usuallyWords(usual.get(step.id)!) : undefined}
            onToggle={() => onToggle(step)}
            onLines={() => onLines(step)}
          />
        </div>
      </li>
    );
  }

  /** A run of small steps as one line; open, one line for each step. */
  function fold(from: number, to: number, closing: boolean) {
    const key = steps[from]!.id;
    const open = unfolded.has(key);
    const inside = steps.slice(from, to + 1);
    return (
      <li key={`fold:${key}`} data-fold={key} className="flex flex-col">
        <SmallFold
          count={inside.length}
          open={open}
          last={closing}
          ran={matches !== null && travelled(steps, matches, to) ? (quiet ? "quiet" : "live") : undefined}
          onToggle={() =>
            setUnfolded((now) => {
              const next = new Set(now);
              if (!next.delete(key)) next.add(key);
              return next;
            })
          }
        >
          {inside.map((small) => {
            const given = matches?.get(small.id) ?? [];
            return (
              <SmallLine
                key={small.id}
                step={small}
                open={selected === small.id}
                details={detailsOf?.(small)}
                runLines={run === undefined || run === null ? undefined : <StepRunLines step={small} given={given} now={run.now} />}
                onToggle={() => onToggle(small)}
              />
            );
          })}
        </SmallFold>
      </li>
    );
  }

  /** The steps from `from` to `to`, none of them in a loop frame the range does not own: each is a row, a run of small ones is a fold. */
  function walk(from: number, to: number, closing: boolean): ReactNode[] {
    const out: ReactNode[] = [];
    let index = from;
    while (index <= to) {
      const small = runAt.get(index);
      if (small !== undefined) {
        out.push(fold(small[0], small[1], closing && small[1] === to));
        index = small[1] + 1;
        continue;
      }
      out.push(item(steps[index]!, index, closing && index === to));
      index += 1;
    }
    return out;
  }

  const items: ReactNode[] = [];
  let at = 0;
  while (at < steps.length) {
    const step = steps[at]!;
    const frame = step.loop ?? null;
    if (frame === null) {
      let end = at;
      while (end + 1 < steps.length && steps[end + 1]!.loop == null) end += 1;
      items.push(...walk(at, end, end === steps.length - 1));
      at = end + 1;
      continue;
    }
    let to = at;
    while (steps[to + 1]?.loop?.id === frame.id) to += 1;
    const from = at;
    const picked = loop?.selected === frame.id;
    items.push(
      <li key={`loop:${frame.id}:${from}`} data-loop={frame.id} className="flex flex-col">
        <div className={cn("rounded-l-xs rounded-r-lg border-l-2 bg-sunken pr-1 pb-1.5", picked ? "border-clay" : "border-line-strong")}>
          <LoopHead loop={frame} picked={picked} onPick={() => loop?.onPick(frame)} pips={run === undefined || run === null || matches === null ? undefined : loopPips(frame, tryOf(steps, matches, frame.id), run)} />
          <ol aria-label={loopWords(frame) ?? "Loop"} className="flex flex-col gap-2">
            {walk(from, to, true)}
          </ol>
          {steps.slice(from, to + 1).flatMap((inside) => stops(inside, "loop")).length === 0 ? null : (
            <span className="mt-1 flex flex-col gap-px pr-2 pl-13">
              {steps.slice(from, to + 1).flatMap((inside) => stops(inside, "loop").map((one, index) => <StopLine key={`${inside.id}:${index}`} one={one} />))}
            </span>
          )}
        </div>
      </li>,
    );
    at = to + 1;
  }
  /** ↑ ↓ move between the rows of the flow, R runs. Only from a row, so typing in a field of an open step is left alone. */
  function onKeys(event: KeyboardEvent<HTMLOListElement>): void {
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.hasAttribute("data-flow-row") || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const rows = [...(list.current?.querySelectorAll<HTMLElement>("[data-flow-row]") ?? [])];
      const to = rows[rows.indexOf(target) + (event.key === "ArrowDown" ? 1 : -1)];
      if (to === undefined) return;
      event.preventDefault();
      to.focus();
      to.scrollIntoView?.({ block: "nearest" });
    } else if ((event.key === "r" || event.key === "R") && onRun !== undefined) {
      event.preventDefault();
      onRun();
    }
  }

  const hints = [
    { keys: ["↑", "↓"], words: "move" },
    { keys: ["↵"], words: "open" },
    ...(onRun === undefined ? [] : [{ keys: ["R"], words: "run" }]),
    ...(onAsk === undefined ? [] : [{ keys: ["⌘K"], words: "ask golem" }]),
  ];

  return (
    <>
      <ol ref={list} aria-label="Outline" onKeyDown={onKeys} className="flex flex-col gap-0.5">
        {items}
      </ol>
      <p aria-label="Keys in the flow" className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-faint">
        {hints.map((hint) => (
          <span key={hint.words} className="flex items-center gap-1">
            {hint.keys.map((key) => (
              <kbd key={key} className="rounded-sm border border-line px-1.5 text-xs text-faint">
                {key}
              </kbd>
            ))}
            {hint.words}
          </span>
        ))}
      </p>
      {run === undefined || run === null || quiet ? null : <RunResultBox run={run.run} steps={run.steps} onOpenRun={run.onOpenRun} onRunAgain={run.onRunAgain} onReadOutput={run.onReadOutput} />}
    </>
  );
}
