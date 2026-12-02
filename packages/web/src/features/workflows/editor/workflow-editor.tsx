import { useContext, useEffect, useRef, useState, type ComponentProps, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { actionErrorText, isAskCancelled } from "../../../store/errors.ts";
import type { WorkflowCheckResult, WorkflowEditStepResult, WorkflowEntryInfo, WorkflowModelInfo, WorkflowOutlineStep, WorkflowProblem, WorkflowProposeResult, WorkflowSaveResult } from "../../../store/workflows.ts";
import { Button } from "../../../ui/button.tsx";
import { cn } from "../../../ui/cn.ts";
import { WorkflowModelFact } from "../model-pill.tsx";
import { LastRunBlock, lastRunWords, stepsOfOutline, type LastRun } from "../last-run.tsx";
import { changedLines, compareSteps, problemCounts, stepAtLine, stepNumberLines, stepRange } from "../text.ts";
import { AskBox, AskReply, AskSuggest, AskWorking, stageRows } from "./ask-box.tsx";
import { AskLiveContext, STAGES, useLiveAsk, type AskStage } from "./ask-live.tsx";
import { ChangeView } from "./change-view.tsx";
import { CodeFoot, CodePane } from "./code-pane.tsx";
import { GolemCard, type GolemCardProps } from "./golem-card.tsx";
import { loopRange, Outline, ProblemMark } from "./flow-pane.tsx";
import { usualByStep } from "./run-path.ts";
import { StepDetails } from "./step-details.tsx";
import type { TryRun } from "./try-step.tsx";

/** How long the code rests before it is checked. */
export const CHECK_DELAY_MS = 600;

export type EditorView = "outline" | "both" | "code";

const VIEWS: readonly { view: EditorView; label: string }[] = [
  { view: "outline", label: "Flow" },
  { view: "both", label: "Both" },
  { view: "code", label: "Code" },
];

/** Where the page header's facts line takes the model, and Save with the view switch. Null until the header has drawn them. */
export type HeaderSlots = { model: HTMLElement | null; controls: HTMLElement | null };

export type WorkflowEditorProps = {
  workflow: WorkflowEntryInfo;
  /** The outline of the saved file, until a check or a save brings a newer one. */
  steps: readonly WorkflowOutlineStep[];
  /** The text of the file. */
  code: string;
  /** The hash of that text, which a save names as its base. Null when the daemon sent none: the code is then read only. */
  codeHash: string | null;
  /** Checks a text without writing it. Without it, the outline and problems are not redrawn as you type. */
  onCheck?: (code: string) => Promise<WorkflowCheckResult>;
  /** Writes the text. Rejects with the daemon's reason. Without it, the code is read only. */
  onSave?: (code: string, baseHash: string) => Promise<WorkflowSaveResult>;
  /** Asks golem for a change to `code` (workflow.propose), with the last proposal and its note for a refine. `askId` names the ask, so the page can follow it and stop it (see `AskLiveContext`). Rejects with the daemon's reason; a stopped ask rejects with an `RpcError` of code `ASK_CANCELLED`, which is not shown as an error. Without it, the ask box is not offered. */
  onPropose?: (code: string, ask: string, previous?: { code: string; note: string }, askId?: string) => Promise<WorkflowProposeResult>;
  /** Sets one argument of one step in a text, without writing it (`workflow.edit_step`). Without it, the fields of a step are shown but not edited. */
  onEditStep?: (code: string, stepId: string, name: string, value: string | null) => Promise<WorkflowEditStepResult>;
  /** The agent types a step may name, for its agent field. */
  agents?: readonly string[];
  /** The names of the models you have set up, as the chat's model picker shows them: for the model of the workflow and of a step. */
  models?: readonly string[];
  /** The workflow's own model, as the saved file has it. A check, a save or an edit brings a newer one. */
  workflowModel?: WorkflowModelInfo | null;
  /** Opens the agent file of a type. Without it, the field has no link. */
  onOpenAgent?: (name: string) => void;
  /** Opens the file's folder in Finder. The page's ⋯ menu offers it now; the editor accepts the prop and does not use it. */
  onReveal?: (path: string) => Promise<void>;
  /** What the steps gave in the workflow's last run. Without it nothing is said about a last run. */
  lastRun?: LastRun | null;
  /** What a try of one step needs: the latest finished run's steps and what to do on a click. Without it, no "Try this step". */
  tryRun?: TryRun;
  /** The run the page follows, shown in the flow. */
  flowRun?: ComponentProps<typeof Outline>["run"];
  /** The line above the flow that says which run is drawn on the path. It is told whether the golem's card is beside the flow. */
  pathLine?: (withCard: boolean) => ReactNode;
  /** Opens the Run dialog: R in the flow. Without it, R does nothing and the hint is left out. */
  onRun?: () => void;
  /** Opens a run's page. Without it the last run has no link. */
  onOpenRun?: (runId: string) => void;
  /** What the golem's card (Flow view) needs beyond what the editor knows: the stats, and what its buttons do. Without it, no card. */
  card?: Pick<GolemCardProps, "stats" | "onRun" | "onStop" | "stopping" | "onRunFrom">;
  /** The page header's places for the model and for Save and the view switch. With them the editor draws no row of its own; without them (a page that has no header) it draws that row above the flow. */
  headerSlots?: HeaderSlots;
  /** Told whenever the text differs from the saved one, or stops doing so. */
  onDirtyChange?: (dirty: boolean) => void;
  /** Told how many problems the last check found, or null before any check has come back, for the page header's Checks pill. */
  onProblemsChange?: (count: number | null) => void;
  /** A state to start in, for the gallery and tests. */
  initial?: { text?: string; steps?: readonly WorkflowOutlineStep[]; problems?: readonly WorkflowProblem[]; selected?: string; view?: EditorView; saveError?: string; ask?: string; asked?: string; proposal?: WorkflowProposeResult; writing?: boolean; live?: { stage: AskStage; text: string; elapsed: number }; focus?: boolean; proposeError?: string; refusedField?: { name: string; message: string } };
};

/** When each stage before `stage` began, for a state drawn in the gallery: a second and a bit apart. */
function seedMarks(stage: AskStage, start: number): Partial<Record<AskStage, number>> {
  const marks: Partial<Record<AskStage, number>> = {};
  STAGES.slice(1, STAGES.indexOf(stage) + 1).forEach((one, at) => {
    marks[one] = start + (at + 1) * 1200;
  });
  return marks;
}

function whereText(problem: WorkflowProblem, steps: readonly WorkflowOutlineStep[]): string {
  const at = problem.step_id === null || problem.step_id === undefined ? -1 : steps.findIndex((step) => step.id === problem.step_id);
  return at < 0 ? `line ${problem.line}` : `line ${problem.line} · step ${at + 1}`;
}

/**
 * The Code tab of a workflow: the outline read from the code, the code with the step numbers in its margin,
 * and the selected step. Typing redraws the outline and the problems after a pause (`workflow.check`); Save
 * (or ⌘S) writes the file (`workflow.save`) against the hash the editor started from.
 */
export function WorkflowEditor({ workflow, steps: savedSteps, code, codeHash, onCheck, onSave, onPropose, onEditStep, agents, models, workflowModel, onOpenAgent, lastRun, tryRun, flowRun, pathLine, onRun, onOpenRun, card, headerSlots, onDirtyChange, onProblemsChange, initial }: WorkflowEditorProps) {
  const readOnly = workflow.state !== "ok" || onSave === undefined || codeHash === null;
  const [text, setText] = useState(initial?.text ?? code);
  const [saved, setSaved] = useState(code);
  const [hash, setHash] = useState(codeHash);
  const [steps, setSteps] = useState<readonly WorkflowOutlineStep[]>(initial?.steps ?? savedSteps);
  const [mine, setMine] = useState<WorkflowModelInfo | null>(workflowModel ?? null);
  const [problems, setProblems] = useState<readonly WorkflowProblem[]>(initial?.problems ?? []);
  const [checked, setChecked] = useState(initial?.problems !== undefined);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(initial?.saveError ?? null);
  const [view, setView] = useState<EditorView>(initial?.view ?? "both");
  const [selectedId, setSelectedId] = useState<string | null>(initial?.selected ?? null);
  /** The loop whose lines are banded, when its head was clicked. */
  const [loopId, setLoopId] = useState<string | null>(null);
  const [reveal, setReveal] = useState<{ line: number; nonce: number } | undefined>(undefined);
  const [flowReveal, setFlowReveal] = useState<{ id: string; nonce: number } | undefined>(undefined);
  const [line, setLine] = useState(1);
  const problemList = useRef<HTMLUListElement>(null);
  const [ask, setAsk] = useState(initial?.ask ?? "");
  const [askedText, setAskedText] = useState<string | null>(initial?.asked ?? null);
  const [proposal, setProposal] = useState<WorkflowProposeResult | null>(initial?.proposal ?? null);
  const [writing, setWriting] = useState(initial?.writing ?? initial?.live !== undefined);
  const [askId, setAskId] = useState<string | null>(initial?.live === undefined && initial?.writing !== true ? null : "seed");
  const [askLabel, setAskLabel] = useState<string | null>(initial?.asked ?? initial?.ask ?? null);
  const [askStart, setAskStart] = useState(() => Date.now() - (initial?.live?.elapsed ?? 0));
  const [tookMs, setTookMs] = useState<number | null>(null);
  const [askFocus, setAskFocus] = useState(initial?.focus ?? false);
  const [aboutOff, setAboutOff] = useState<string | null>(null);
  const [clock, setClock] = useState(() => Date.now());
  const askLive = useContext(AskLiveContext);
  const live = useLiveAsk(askId, initial?.live === undefined ? undefined : { askId: "seed", stage: initial.live.stage, marks: seedMarks(initial.live.stage, askStart), text: initial.live.text });
  const [proposeError, setProposeError] = useState<string | null>(initial?.proposeError ?? null);
  const asking = useRef(0);
  const askBox = useRef<HTMLInputElement>(null);
  const asked = useRef<string | null>(initial?.problems !== undefined ? text : null);
  const turn = useRef(0);
  const check = useRef(onCheck);
  // The time of a working ask is read off a clock that ticks while it works.
  useEffect(() => {
    if (!writing) return;
    const timer = setInterval(() => setClock(Date.now()), 250);
    return () => clearInterval(timer);
  }, [writing]);
  useEffect(() => {
    check.current = onCheck;
  });

  const dirty = text !== saved;
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  const problemCount = checked || problems.length > 0 ? problems.length : null;
  useEffect(() => {
    onProblemsChange?.(problemCount);
  }, [problemCount, onProblemsChange]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  // After a pause in typing, ask for a check. A text is asked once, and an answer for an older text is dropped.
  useEffect(() => {
    if (check.current === undefined || readOnly || asked.current === text) return;
    const timer = setTimeout(() => {
      const ask = check.current;
      if (ask === undefined) return;
      asked.current = text;
      turn.current += 1;
      const mine = turn.current;
      setChecking(true);
      ask(text).then(
        (result) => {
          if (mine !== turn.current) return;
          setSteps(result.steps ?? []);
          setMine(result.workflow_model ?? null);
          setProblems(result.problems ?? []);
          setChecked(true);
          setCheckError(null);
          setChecking(false);
        },
        (error: unknown) => {
          if (mine !== turn.current) return;
          setCheckError(actionErrorText(error, "Could not check the code."));
          setChecking(false);
        },
      );
    }, CHECK_DELAY_MS);
    return () => clearTimeout(timer);
  }, [text, readOnly]);

  // An answer changes nothing. An older daemon sends no kind: a file left as it is counts as an answer.
  const answerOnly = proposal !== null && (proposal.kind === "answer" || (proposal.kind === undefined && proposal.code === text));
  const proposing = proposal !== null && !answerOnly;
  const shownSteps = proposing ? (proposal.steps ?? []) : steps;
  const shownProblems = proposing ? (proposal.problems ?? []) : problems;
  const changes = proposing ? compareSteps(steps, proposal.steps ?? []) : undefined;
  const changeList = (proposal?.steps ?? []).flatMap((step) => {
    const change = changes?.get(step.id);
    return change === undefined ? [] : [{ change, title: step.title }];
  });
  const numbers = stepNumberLines(steps);
  const marked = new Set(numbers.keys());
  const selected = steps.find((step) => step.id === selectedId) ?? null;
  const selectedAt = selected === null ? 0 : steps.indexOf(selected) + 1;
  const gaveOf = (step: WorkflowOutlineStep) => (lastRun === null || lastRun === undefined ? [] : stepsOfOutline(steps, step, lastRun.steps));
  const lastGave = selected === null ? [] : gaveOf(selected);
  // The step the question is about, as a tag in the ask box, until it is dismissed. A refine is about the change, not a step.
  const about = selected === null || proposing || aboutOff === selected.id ? null : selected;
  const range = selected === null ? null : stepRange(selected);
  const bands: { from: number; to: number; kind: "step" | "problem" }[] = [];
  if (range !== null) bands.push({ from: range[0], to: range[1], kind: "step" });
  const pickedLoop = loopId === null ? null : (steps.find((step) => step.loop?.id === loopId)?.loop ?? null);
  const loopLines = pickedLoop === null || selected !== null ? null : loopRange(pickedLoop);
  if (loopLines !== null) bands.push({ from: loopLines[0], to: loopLines[1], kind: "step" });
  for (const problem of problems) if (problem.severity === "error") bands.push({ from: problem.line, to: problem.line, kind: "problem" });
  const problemLines = new Set(problems.map((problem) => problem.line));
  const problemsOf = (step: WorkflowOutlineStep) => shownProblems.filter((problem) => problem.step_id === step.id);

  /** Opens a step in the flow, bands its lines and shows them in the code. */
  function pick(step: WorkflowOutlineStep): void {
    setSelectedId(step.id);
    setLoopId(null);
    const start = stepRange(step);
    if (start !== null) {
      setLine(start[0]);
      setReveal({ line: start[0], nonce: (reveal?.nonce ?? 0) + 1 });
    }
  }

  /** A click on a row opens its step, and a click on an open step closes it. */
  function toggle(step: WorkflowOutlineStep): void {
    if (selectedId === step.id) setSelectedId(null);
    else pick(step);
  }

  /** A click on a loop's head bands the loop's lines in the code and shows them, even from the Flow view; a second click lets go. */
  function pickLoop(loop: NonNullable<WorkflowOutlineStep["loop"]>): void {
    if (loopId === loop.id && selectedId === null) {
      setLoopId(null);
      return;
    }
    setSelectedId(null);
    setLoopId(loop.id);
    setView((now) => (now === "outline" ? "both" : now));
    const lines = loopRange(loop);
    if (lines !== null) {
      setLine(lines[0]);
      setReveal({ line: lines[0], nonce: (reveal?.nonce ?? 0) + 1 });
    }
  }

  /** A click on a step's name beside the code, in the Code view: the step is picked and the flow comes back beside the code. */
  function openStep(step: WorkflowOutlineStep): void {
    setView("both");
    pick(step);
  }

  /** The line link of a row: the step is picked, and the code shows its first line, even from the Flow view. */
  function showLines(step: WorkflowOutlineStep): void {
    setView((now) => (now === "outline" ? "both" : now));
    pick(step);
  }

  function jumpTo(at: number): void {
    setView((now) => (now === "outline" ? "both" : now));
    setLine(at);
    setReveal({ line: at, nonce: (reveal?.nonce ?? 0) + 1 });
  }

  function askGolem(chip?: { sentence: string; label: string }): void {
    const typed = ask.trim();
    if (onPropose === undefined || (chip === undefined && typed === "") || writing) return;
    // A step that is picked goes with the question, unless it is a refine of a change.
    const sentence = chip?.sentence ?? (about === null || selected === null ? typed : `About step ${selectedAt}, "${selected.title}": ${typed}`);
    const id = `ask_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    const began = Date.now();
    asking.current += 1;
    const mine = asking.current;
    setAskId(id);
    setAskLabel(chip?.label ?? typed);
    setAskStart(began);
    setClock(began);
    setTookMs(null);
    setWriting(true);
    setProposeError(null);
    onPropose(text, sentence, proposal === null || answerOnly ? undefined : { code: proposal.code, note: proposal.note }, id).then(
      (result) => {
        if (mine !== asking.current) return;
        setProposal(result);
        setAskedText(chip?.label ?? typed);
        setAsk("");
        setTookMs(Date.now() - began);
        setAskId(null);
        setWriting(false);
        // A change is drawn in the code, so the code is shown.
        if (result.kind !== "answer") setView((now) => (now === "outline" ? "both" : now));
      },
      (error: unknown) => {
        if (mine !== asking.current) return;
        setAskId(null);
        setWriting(false);
        // A stopped ask is not an error.
        if (isAskCancelled(error)) return;
        setProposeError(actionErrorText(error, "golem could not write a proposal."));
      },
    );
  }

  /** Stops the model call, and drops the reply if one is already on its way. */
  function stopAsk(): void {
    asking.current += 1;
    if (askId !== null) askLive?.cancel(askId);
    setAskId(null);
    setWriting(false);
  }

  /** Undo: the proposal is dropped and the code is as it was. */
  function discard(): void {
    asking.current += 1;
    setProposal(null);
    setProposeError(null);
    setWriting(false);
  }

  /** Keep: the proposed text becomes an edit that is not saved yet, and the Save above writes it. */
  function accept(): void {
    if (proposal === null) return;
    setText(proposal.code);
    setSteps(proposal.steps ?? []);
    setMine(proposal.workflow_model ?? null);
    setProblems(proposal.problems ?? []);
    setChecked(true);
    setCheckError(null);
    setSaveError(null);
    asked.current = proposal.code;
    turn.current += 1;
    setChecking(false);
    setProposal(null);
  }

  // One field of the selected step: the daemon writes that one argument into the text, and the text is an unsaved edit.
  async function editField(name: string, value: string | null): Promise<void> {
    if (selected === null || onEditStep === undefined) return;
    const at = steps.indexOf(selected);
    const result = await onEditStep(text, selected.id, name, value);
    const next = result.steps ?? [];
    setText(result.code);
    setSteps(next);
    setMine(result.workflow_model ?? null);
    setProblems(result.problems ?? []);
    setChecked(true);
    setCheckError(null);
    setChecking(false);
    asked.current = result.code;
    turn.current += 1;
    // The id may follow the argument (the agent type or the key): the step stays selected by its place.
    const same = next.find((step) => step.id === selected.id) ?? (next.length === steps.length ? next[at] : undefined);
    if (same !== undefined) setSelectedId(same.id);
  }

  // The workflow's own model: the daemon writes `model=` into `@workflow(...)`, and the text is an unsaved edit.
  async function pickModel(name: string | null): Promise<void> {
    if (onEditStep === undefined) return;
    try {
      const result = await onEditStep(text, "@workflow", "model", name);
      const next = result.steps ?? [];
      setText(result.code);
      setSteps(next);
      setMine(result.workflow_model ?? null);
      setProblems(result.problems ?? []);
      setChecked(true);
      setCheckError(null);
      setChecking(false);
      asked.current = result.code;
      turn.current += 1;
    } catch (reason) {
      setCheckError(actionErrorText(reason, "The model was not changed."));
    }
  }

  function onCursor(at: number): void {
    setLine(at);
    const step = stepAtLine(steps, at);
    if (step === null) return;
    // A step that is picked from the code is brought into view in the flow.
    if (step.id !== selectedId) setFlowReveal({ id: step.id, nonce: (flowReveal?.nonce ?? 0) + 1 });
    setSelectedId(step.id);
  }

  async function save(): Promise<void> {
    if (onSave === undefined || hash === null || saving || readOnly || !dirty) return;
    setSaving(true);
    setSaveError(null);
    try {
      const result = await onSave(text, hash);
      setHash(result.code_hash);
      setSaved(text);
      setSteps(result.steps ?? []);
      setMine(result.workflow_model ?? null);
      setProblems(result.problems ?? []);
      setChecked(true);
      setCheckError(null);
      asked.current = text;
      turn.current += 1;
      setChecking(false);
    } catch (error) {
      setSaveError(actionErrorText(error, "Could not save the file."));
    } finally {
      setSaving(false);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if ((event.metaKey || event.ctrlKey) && event.key === "k" && onPropose !== undefined && !readOnly) {
      event.preventDefault();
      askBox.current?.focus();
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key === "s") {
      event.preventDefault();
      void save();
    }
  }

  const chips = [
    { label: about === null ? "Explain this workflow" : "Explain this step", sentence: about === null ? "explain this workflow" : `explain step ${selectedAt}` },
    { label: "Make it cheaper", sentence: "make it cheaper" },
    { label: "What can go wrong?", sentence: about === null ? "what can go wrong with this workflow?" : `what can go wrong in step ${selectedAt}?` },
  ];
  // One sheet at a time above the box: what golem is doing, then what it said, then what can be asked once the box has focus.
  const sheet = writing ? (
    <AskWorking question={askLabel} elapsed={clock - askStart} rows={stageRows(live, askStart)} text={live.text} onStop={stopAsk} />
  ) : proposal !== null ? (
    <AskReply
      asked={askedText}
      proposal={proposal}
      answerOnly={answerOnly}
      steps={steps}
      changes={changeList}
      lines={changedLines(text, proposal.code)}
      problems={(proposal.problems ?? []).length}
      took={tookMs}
      onPick={pick}
      onKeep={accept}
      onChange={() => askBox.current?.focus()}
      onClose={discard}
    />
  ) : askFocus && view !== "outline" ? (
    <AskSuggest chips={chips} onAsk={(sentence, label) => askGolem({ sentence, label })} />
  ) : null;
  const counts = problemCounts(shownProblems);
  const hasErrors = shownProblems.some((problem) => problem.severity === "error");
  const showProblems = () => {
    problemList.current?.scrollIntoView?.({ block: "nearest" });
    problemList.current?.focus();
  };
  const status = checking && !proposing ? (
    <span>Checking…</span>
  ) : checkError !== null && !proposing ? (
    <span className="text-wait">Could not check</span>
  ) : !checked && !proposing ? null : shownProblems.length > 0 ? (
    <button type="button" onClick={showProblems} className={cn("underline underline-offset-2 outline-offset-2 outline-clay focus-visible:outline-2", hasErrors ? "text-deny" : "text-wait")}>
      {hasErrors ? "✕" : "!"} {counts}
    </button>
  ) : (
    <span className="text-allow">{proposing ? "✓ Checks pass on the proposal" : "✓ Checks pass"}</span>
  );
  const usual = usualByStep(steps, card?.stats);
  const withCard = view === "outline" && card !== undefined && workflow.state === "ok";
  const showCode = view !== "outline";
  const showOutline = view !== "code";
  const readOnlyNote = readOnly ? (workflow.state === "ok" ? "Read only. Edit the file in your own editor." : "Read only. The project is not trusted. Trust it in Settings to edit.") : null;
  const changeCount = changedLines(saved, text);
  const detailsOf = (step: WorkflowOutlineStep) =>
    proposing || selected === null || step.id !== selected.id ? null : (
      <StepDetails
        step={selected}
        steps={steps}
        text={text}
        onEdit={readOnly || onEditStep === undefined ? undefined : editField}
        agents={agents}
        models={models}
        onOpenAgent={onOpenAgent}
        onJump={jumpTo}
        onPick={pick}
        onAsk={onPropose === undefined || readOnly ? undefined : () => askBox.current?.focus()}
        refused={initial?.refusedField ?? null}
        tryRun={workflow.state === "ok" ? tryRun : undefined}
        peek={view === "outline" ? { onEdit: () => showLines(selected) } : undefined}
        last={lastRun === null || lastRun === undefined || lastGave.length === 0 ? undefined : <LastRunBlock given={lastGave} when={lastRun.when} onOpen={onOpenRun === undefined ? undefined : () => onOpenRun(lastRun.runId)} />}
      />
    );

  const modelFact = mine === null ? null : <WorkflowModelFact info={mine} models={models ?? []} onPick={onEditStep === undefined || readOnly ? undefined : (name) => void pickModel(name)} />;
  // Save, and the three views: at the right end of the header's facts line.
  const controls = (
    <>
      {readOnly || proposing ? null : dirty ? (
        <>
          <span className="text-xs text-faint tabular-nums">{changeCount === 1 ? "1 change not saved" : `${changeCount} changes not saved`}</span>
          <Button
            size="sm"
            onClick={() => {
              setText(saved);
              setSaveError(null);
            }}
          >
            Revert
          </Button>
        </>
      ) : (
        <span className="text-xs text-faint">Saved</span>
      )}
      {readOnly || proposing || !(dirty || saving) ? null : (
        <Button kind="primary" size="sm" aria-label={saving ? "Saving…" : "Save"} disabled={saving} onClick={() => void save()}>
          {saving ? (
            "Saving…"
          ) : (
            <>
              Save <span aria-hidden="true">⌘S</span>
            </>
          )}
        </Button>
      )}
      <div role="group" aria-label="View" className="flex overflow-hidden rounded-lg border border-line-strong">
        {VIEWS.map((option) => (
          <button
            key={option.view}
            type="button"
            aria-pressed={view === option.view}
            onClick={() => setView(option.view)}
            className={cn("px-2.5 py-1 text-meta outline-offset-2 outline-clay focus-visible:outline-2 not-first:border-l not-first:border-line-strong", view === option.view ? "bg-ink text-bg" : "bg-surface text-muted hover:text-ink")}
          >
            {option.label}
          </button>
        ))}
      </div>
    </>
  );

  return (
    // The wrapper only catches ⌘S from the editor inside it.
    <div className="flex flex-col gap-3 lg:h-full" onKeyDown={onKeyDown}>
      {headerSlots === undefined ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-meta text-muted">
          {modelFact}
          <span className="min-w-0 flex-1" />
          {controls}
        </div>
      ) : (
        <>
          {headerSlots.model === null || modelFact === null ? null : createPortal(modelFact, headerSlots.model)}
          {headerSlots.controls === null ? null : createPortal(controls, headerSlots.controls)}
        </>
      )}
      {saveError === null ? null : (
        <p role="alert" className="rounded-lg border border-deny bg-deny-soft px-3 py-2 text-sm text-deny wrap-anywhere">
          Not saved. {saveError}
        </p>
      )}
      {proposeError === null ? null : (
        <p role="alert" className="rounded-lg border border-deny bg-deny-soft px-3 py-2 text-sm text-deny wrap-anywhere">
          {proposeError}
        </p>
      )}
      {checkError === null ? null : (
        <p role="alert" className="text-sm text-deny wrap-anywhere">
          {checkError}
        </p>
      )}
      {shownProblems.length === 0 ? null : (
        <ul ref={problemList} tabIndex={-1} aria-label="Problems" className="flex max-h-40 shrink-0 flex-col overflow-y-auto gap-1.5 rounded-lg border border-line bg-bg p-3 text-sm outline-offset-2 outline-clay focus-visible:outline-2">
          {shownProblems.map((problem, at) => (
            <li key={at} className="flex gap-2">
              <span className={cn("shrink-0", problem.severity === "error" ? "text-deny" : "text-wait")}>
                <ProblemMark problem={problem} />
                <span className="sr-only">{problem.severity === "error" ? "Problem" : "Warning"}</span>
              </span>
              <span className="min-w-0 wrap-anywhere">
                <button type="button" onClick={() => jumpTo(problem.line)} className="font-medium underline underline-offset-2 outline-offset-2 outline-clay focus-visible:outline-2">
                  {whereText(problem, shownSteps)}
                </button>
                {" · "}
                {problem.message}
                {problem.fix ? <span className="text-muted"> Fix: {problem.fix}</span> : null}
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className={cn("flex flex-col gap-3 lg:min-h-48 lg:flex-1 lg:flex-row lg:items-stretch", withCard && "lg:justify-center lg:gap-8")}>
        {showOutline ? (
          <div className={cn("flex min-w-0 flex-col lg:min-h-0 lg:overflow-y-auto", view === "outline" ? cn("lg:flex-1", withCard && "lg:max-w-flow") : "lg:w-110 lg:shrink-0 lg:pr-3")}>
            <div className={cn("flex w-full flex-col gap-3", view === "outline" && (withCard ? "max-w-flow" : "mx-auto max-w-flow-stage"))}>
              <h2 className={cn("flex items-baseline gap-2 text-label font-semibold", view === "outline" && "max-w-flow")}>
                How it runs
                <span className="text-xs font-normal text-faint">read from the code</span>
              </h2>
              <div className={cn("flex flex-col gap-3", view === "outline" && "max-w-flow")}>
              {pathLine === undefined ? null : pathLine(withCard)}
              <Outline
                steps={shownSteps}
                selected={proposing ? null : selectedId}
                problemsOf={problemsOf}
                changes={changes}
                lastRunOf={proposing || (flowRun !== undefined && flowRun !== null) ? undefined : (step) => lastRunWords(gaveOf(step))}
                usual={usual}
                detailsOf={detailsOf}
                onToggle={proposing ? () => undefined : toggle}
                onLines={proposing ? () => undefined : showLines}
                loop={proposing ? undefined : { selected: pickedLoop === null || selected !== null ? null : pickedLoop.id, onPick: pickLoop }}
                reveal={flowReveal}
                run={flowRun}
                takes={workflow.inputs?.map((input) => input.name)}
                onRun={onRun}
                onAsk={onPropose === undefined || readOnly ? undefined : () => askBox.current?.focus()}
              />
              </div>
            </div>
          </div>
        ) : null}
        {withCard ? (
          <div className="min-w-0 lg:sticky lg:top-0 lg:w-80 lg:shrink-0 lg:self-start">
            <GolemCard
              {...card}
              description={workflow.description ?? null}
              outline={steps}
              followed={flowRun === undefined || flowRun === null || flowRun.quiet === true ? null : flowRun}
              lastRun={lastRun}
              asking={writing}
              onAsk={onPropose === undefined || readOnly ? undefined : (sentence, label) => askGolem({ sentence, label })}
              onOpenRun={onOpenRun}
            />
          </div>
        ) : null}
        {showCode ? (
          <div className="flex min-h-96 min-w-0 flex-1 flex-col gap-2 lg:min-h-0">
            {proposing ? (
              <ChangeView before={text} after={proposal.code} />
            ) : (
              <CodePane workflow={workflow} readOnly={readOnly} steps={steps} names={view === "code"} onPickStep={openStep} value={text} onChange={setText} marked={marked} problems={problemLines} bands={bands} onCursor={onCursor} reveal={reveal} />
            )}
            <CodeFoot status={status} line={line} readOnlyNote={readOnlyNote} />
          </div>
        ) : null}
      </div>
      {onPropose === undefined || readOnly ? null : (
        <AskBox
          value={ask}
          onChange={setAsk}
          onAsk={() => askGolem()}
          onStop={stopAsk}
          refining={proposing}
          working={writing}
          about={about === null ? null : about.title}
          onClearAbout={() => setAboutOff(about === null ? null : about.id)}
          inputRef={askBox}
          onFocusChange={setAskFocus}
          sheet={sheet}
        />
      )}
    </div>
  );
}
