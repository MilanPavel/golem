import { useState, type ReactNode } from "react";
import { workflowRunTook } from "@golem/view";
import { actionErrorText } from "../../../store/errors.ts";
import type { WorkflowOutlineStep, WorkflowStatsResult, WorkflowStepInfo } from "../../../store/workflows.ts";
import { cn } from "../../../ui/cn.ts";
import { GolemScene, type GolemSceneKind } from "../../../ui/golem-scene.tsx";
import { money } from "../../runs/workflow-run-view.tsx";
import { outlineStepOf, spanWords, type LastRun } from "../last-run.tsx";
import { AskChip } from "./ask-box.tsx";
import { firstLine, isLive, nowWords, type FollowedRun } from "./run-follow.ts";
import { stripLine } from "./run-strip.tsx";

/** What the card says about the workflow now. */
export type CardState =
  | { kind: "well" }
  | { kind: "never" }
  | { kind: "failed"; step: WorkflowStepInfo | null; why: string; when: string }
  | { kind: "stopped"; step: WorkflowStepInfo | null; when: string }
  | { kind: "away"; step: WorkflowOutlineStep | null; where: string }
  | { kind: "done" };

const SCENE: Record<CardState["kind"], GolemSceneKind> = { well: "read", never: "sleep", failed: "puzzled", stopped: "read", away: "away", done: "cheer" };

const BAD = new Set(["failed", "in_doubt"]);

/** The date of a last run without its "ran " in front. */
function whenWords(when: string): string {
  return when.replace(/^ran\s+/, "");
}

/** The first sentence of a description. */
export function firstSentence(text: string): string {
  const trimmed = text.trim();
  const found = /^.*?[.!?](?=\s|$)/s.exec(trimmed);
  return (found?.[0] ?? trimmed).replace(/\s+/g, " ");
}

/** A description that follows "I have read the code:" starts in lower case, unless its first word is an acronym or a name. */
function lowerFirst(text: string): string {
  return /^[A-Z][a-z]/.test(text) ? `${text.charAt(0).toLowerCase()}${text.slice(1)}` : text;
}

/** The step a stopped run got to: the one that was working or waiting, else the last that ran. */
function gotTo(steps: readonly WorkflowStepInfo[]): WorkflowStepInfo | null {
  return steps.find((one) => one.status === "running" || one.status === "waiting" || one.status === "pending") ?? steps.filter((one) => one.status === "done").at(-1) ?? null;
}

/**
 * Which of the five states the card is in, from what the page already knows: the run it follows, the last run's steps and
 * what `workflow.stats` says. No model is asked. A run that goes on or just finished wins; then the last run's end; a workflow
 * the stats say has no run is new; the rest is well.
 */
export function cardState(args: { outline: readonly WorkflowOutlineStep[]; followed?: FollowedRun | null; lastRun?: LastRun | null; stats?: WorkflowStatsResult | null }): CardState {
  const { outline, followed, lastRun, stats } = args;
  if (followed !== null && followed !== undefined) {
    const { run, steps } = followed;
    if (isLive(run)) {
      const running = steps.find((one) => one.status === "running" || one.status === "waiting");
      return { kind: "away", step: running === undefined ? null : outlineStepOf(outline, running), where: nowWords(outline, steps) };
    }
    if (run.status === "done") return { kind: "done" };
    if (run.status === "failed") {
      const bad = steps.find((one) => BAD.has(one.status)) ?? null;
      const why = run.error ?? bad?.error ?? "";
      return { kind: "failed", step: bad, why: firstLine(why), when: "just now" };
    }
    if (run.status === "cancelled") return { kind: "stopped", step: gotTo(steps), when: "just now" };
  }
  const when = lastRun === null || lastRun === undefined ? "" : whenWords(lastRun.when);
  const newest = stats?.runs?.at(-1)?.status;
  if (lastRun !== null && lastRun !== undefined) {
    const bad = lastRun.steps.find((one) => BAD.has(one.status)) ?? null;
    if (bad !== null || newest === "failed") return { kind: "failed", step: bad, why: firstLine(bad?.error ?? ""), when };
    if (newest === "cancelled") return { kind: "stopped", step: gotTo(lastRun.steps), when };
  } else if (newest === "failed") {
    return { kind: "failed", step: null, why: "", when: "" };
  } else if (newest === "cancelled") {
    return { kind: "stopped", step: null, when: "" };
  }
  if (stats !== null && stats !== undefined && (stats.runs ?? []).length === 0 && (lastRun === null || lastRun === undefined)) return { kind: "never" };
  return { kind: "well" };
}

/** "About 7 min and $0.31 a run", from what the finished runs usually take and cost. Empty with no finished run. */
export function usualWords(stats: WorkflowStatsResult | null | undefined): string {
  const usual = stats?.usual;
  if (usual === null || usual === undefined) return "";
  const parts = [usual.duration_ms === null || usual.duration_ms === undefined ? "" : spanWords(usual.duration_ms), usual.cost_usd === undefined ? "" : money(usual.cost_usd)].filter((part) => part !== "");
  return parts.length === 0 ? "" : `About ${parts.join(" and ")} a run`;
}

export type GolemCardProps = {
  description: string | null;
  outline: readonly WorkflowOutlineStep[];
  followed?: FollowedRun | null;
  lastRun?: LastRun | null;
  stats?: WorkflowStatsResult | null;
  /** Asks golem (the same ask as the ask box). Without it, the card has no ask chips. */
  onAsk?: (sentence: string, label: string) => void;
  /** golem is on a question: the chips say so and wait. */
  asking?: boolean;
  /** Opens the Run form. */
  onRun?: () => void;
  /** Stops the run that goes on. */
  onStop?: () => void;
  stopping?: boolean;
  /** Opens a run's page. */
  onOpenRun?: (runId: string) => void;
  /** Starts a new run from the step with this key of the last run. Rejects with the daemon's reason. */
  onRunFrom?: (key: string) => Promise<void>;
};

const SAY = "m-0 text-sm leading-normal text-ink wrap-anywhere";

/**
 * The golem's card beside the flow: a small scene, what golem has to say about this workflow now, and the chips for what to
 * do or ask next. It says what the page already knows, in words that are written here: no model is called by the card.
 */
export function GolemCard({ description, outline, followed, lastRun, stats, onAsk, asking = false, onRun, onStop, stopping = false, onOpenRun, onRunFrom }: GolemCardProps) {
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const state = cardState({ outline, followed, lastRun, stats });
  const own = description === null || description.trim() === "" ? null : firstSentence(description);
  const usual = usualWords(stats);
  const ask = (label: string, sentence: string, primary = false) =>
    onAsk === undefined ? null : (
      <AskChip key={label} primary={primary} onClick={() => onAsk(sentence, label)}>
        {label}
      </AskChip>
    );
  const runFrom = (key: string | undefined) => {
    if (onRunFrom === undefined || key === undefined) return null;
    return (
      <AskChip
        key="from"
        disabled={starting}
        onClick={() => {
          setStarting(true);
          setError(null);
          onRunFrom(key).then(
            () => setStarting(false),
            (reason: unknown) => {
              setStarting(false);
              setError(actionErrorText(reason, "The run did not start again."));
            },
          );
        }}
      >
        {starting ? "Starting…" : "Run again from that step"}
      </AskChip>
    );
  };
  const explain = ask("Explain it", "explain this workflow");
  const cheaper = ask("Make it cheaper", "make it cheaper");
  const wrong = ask("What can go wrong?", "what can go wrong with this workflow?");
  const runId = followed?.run.workflow_run_id ?? null;
  let words: ReactNode;
  let chips: ReactNode;
  if (state.kind === "away") {
    const at = state.step === null ? 0 : outline.indexOf(state.step) + 1;
    const took = followed === null || followed === undefined ? "" : workflowRunTook(followed.run, followed.now);
    words = (
      <>
        <p className={SAY}>
          {state.where === "" ? "I am starting." : <>I am on <b>{state.where}</b>{at > 0 ? `, step ${at} of ${outline.length}` : ""}.</>}
        </p>
        {took === "" ? null : <p className="m-0 text-meta text-muted tabular-nums">{took} so far</p>}
      </>
    );
    chips = (
      <>
        {onStop === undefined ? null : (
          <AskChip onClick={onStop} disabled={stopping}>
            {stopping ? "Stopping…" : "Stop the run"}
          </AskChip>
        )}
        {onOpenRun === undefined || runId === null ? null : (
          <AskChip primary onClick={() => onOpenRun(runId)}>
            Open the run ↗
          </AskChip>
        )}
      </>
    );
  } else if (state.kind === "done") {
    words = (
      <>
        <p className={SAY}>Done. Here is what came out.</p>
        {followed === null || followed === undefined ? null : <p className="m-0 rounded-lg border border-allow bg-bg px-2.5 py-2 text-sm wrap-anywhere">{stripLine(followed, outline)}</p>}
      </>
    );
    chips = (
      <>
        {onOpenRun === undefined || runId === null ? null : (
          <AskChip primary onClick={() => onOpenRun(runId)}>
            Open the result ↗
          </AskChip>
        )}
        {onRun === undefined ? null : <AskChip onClick={onRun}>Run again</AskChip>}
      </>
    );
  } else if (state.kind === "failed") {
    const key = state.step?.key;
    words = (
      <>
        <p className={cn(SAY, "text-deny")}>
          {state.step === null ? "The last run failed" : <>The last run failed at <b>{state.step.title}</b></>}
          {state.when === "" ? "." : `, ${state.when}.`}
        </p>
        {state.why === "" ? null : <p className="m-0 text-sm text-muted wrap-anywhere">{state.why}</p>}
        {state.step === null ? null : <p className="m-0 text-sm text-muted">Everything before it went through.</p>}
      </>
    );
    chips = (
      <>
        {ask("Why did it fail?", state.step === null ? "why did the last run fail?" : `why did the last run fail at "${state.step.title}"?`, true)}
        {runFrom(key)}
        {explain}
      </>
    );
  } else if (state.kind === "stopped") {
    const key = state.step?.key;
    words = (
      <p className={SAY}>
        {state.step === null ? "The last run was stopped" : <>The last run was stopped. It got to <b>{state.step.title}</b></>}
        {state.when === "" ? "." : `, ${state.when}.`}
      </p>
    );
    chips = (
      <>
        {runFrom(key)}
        {explain}
        {cheaper}
      </>
    );
  } else if (state.kind === "never") {
    words = <p className={SAY}>This one has never run.{own === null ? "" : ` I have read the code: ${lowerFirst(own)}`}</p>;
    chips = (
      <>
        {onRun === undefined ? null : (
          <AskChip primary onClick={onRun}>
            Run it once
          </AskChip>
        )}
        {explain}
      </>
    );
  } else {
    words = (
      <>
        <p className={SAY}>{own ?? "This workflow has no description yet."}</p>
        {usual === "" ? null : <p className="m-0 text-meta text-muted">{usual}</p>}
      </>
    );
    chips = (
      <>
        {ask("Explain it", "explain this workflow", true)}
        {cheaper}
        {wrong}
      </>
    );
  }
  return (
    <div role="group" aria-label="golem" className="flex flex-col overflow-hidden rounded-2xl border border-line bg-surface">
      <div className="bg-linear-to-b from-surface to-clay-soft/50">
        <GolemScene kind={SCENE[state.kind]} />
      </div>
      <div className="flex flex-col gap-2 px-4 pt-3.5 pb-4">
        <h2 className="m-0 text-meta font-normal text-faint">golem</h2>
        <div aria-live="polite" className="flex flex-col gap-2">
          {words}
        </div>
        {asking && onAsk !== undefined ? <p className="m-0 text-meta text-muted">golem is on your question. The progress is under the flow.</p> : null}
        <div className="flex flex-wrap gap-1.5">{chips}</div>
        {error === null ? null : (
          <p role="alert" className="m-0 text-sm text-deny wrap-anywhere">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
