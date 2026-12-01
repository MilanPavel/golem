import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { actionErrorText } from "../../../store/errors.ts";
import type { WorkflowCheckResult, WorkflowEditStepResult, WorkflowEntryInfo, WorkflowModelInfo, WorkflowOutlineStep, WorkflowProblem, WorkflowProposeResult, WorkflowSaveResult } from "../../../store/workflows.ts";
import { Badge } from "../../../ui/badge.tsx";
import { Button } from "../../../ui/button.tsx";
import { Code } from "../../../ui/code.tsx";
import { cn } from "../../../ui/cn.ts";
import { WorkflowModelPill } from "../model-pill.tsx";
import { LastRunBlock, lastRunLine, stepsOfOutline, type LastRun } from "../last-run.tsx";
import { changedLines, compareSteps, lineDiff, problemCounts, stepAtLine, stepNumberLines, stepRange, type StepChange } from "../text.ts";
import { AskBox, AskReply, DiffView } from "./ask-box.tsx";
import { CodePane } from "./code-pane.tsx";
import { Outline, ProblemMark } from "./flow-pane.tsx";
import { StepPane } from "./step-details.tsx";

/** How long the code rests before it is checked. */
export const CHECK_DELAY_MS = 600;

export type EditorView = "outline" | "both" | "code";

const VIEWS: readonly { view: EditorView; label: string }[] = [
  { view: "outline", label: "Steps" },
  { view: "both", label: "Steps and code" },
  { view: "code", label: "Code" },
];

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
  /** Asks golem for a change to `code` (workflow.propose), with the last proposal and its note for a refine. Rejects with the daemon's reason. Without it, the ask box is not offered. */
  onPropose?: (code: string, ask: string, previous?: { code: string; note: string }) => Promise<WorkflowProposeResult>;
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
  /** Opens the file's folder in Finder. Without it, the action is not offered. */
  onReveal?: (path: string) => Promise<void>;
  /** What the steps gave in the workflow's last run. Without it nothing is said about a last run. */
  lastRun?: LastRun | null;
  /** Opens a run's page. Without it the last run has no link. */
  onOpenRun?: (runId: string) => void;
  /** Told whenever the text differs from the saved one, or stops doing so. */
  onDirtyChange?: (dirty: boolean) => void;
  /** Told how many problems the last check found, or null before any check has come back, for the page header's Checks pill. */
  onProblemsChange?: (count: number | null) => void;
  /** A state to start in, for the gallery and tests. */
  initial?: { text?: string; steps?: readonly WorkflowOutlineStep[]; problems?: readonly WorkflowProblem[]; selected?: string; view?: EditorView; saveError?: string; ask?: string; asked?: string; proposal?: WorkflowProposeResult; writing?: boolean; proposeError?: string; refusedField?: { name: string; message: string } };
};

function whereText(problem: WorkflowProblem, steps: readonly WorkflowOutlineStep[]): string {
  const at = problem.step_id === null || problem.step_id === undefined ? -1 : steps.findIndex((step) => step.id === problem.step_id);
  return at < 0 ? `line ${problem.line}` : `line ${problem.line} · step ${at + 1}`;
}

/**
 * The Code tab of a workflow: the outline read from the code, the code with the step numbers in its margin,
 * and the selected step. Typing redraws the outline and the problems after a pause (`workflow.check`); Save
 * (or ⌘S) writes the file (`workflow.save`) against the hash the editor started from.
 */
export function WorkflowEditor({ workflow, steps: savedSteps, code, codeHash, onCheck, onSave, onPropose, onEditStep, agents, models, workflowModel, onOpenAgent, onReveal, lastRun, onOpenRun, onDirtyChange, onProblemsChange, initial }: WorkflowEditorProps) {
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
  const [justSaved, setJustSaved] = useState(false);
  const [view, setView] = useState<EditorView>(initial?.view ?? "both");
  const [selectedId, setSelectedId] = useState<string | null>(initial?.selected ?? null);
  const [reveal, setReveal] = useState<{ line: number; nonce: number } | undefined>(undefined);
  const [revealError, setRevealError] = useState<string | null>(null);
  const [ask, setAsk] = useState(initial?.ask ?? "");
  const [askedText, setAskedText] = useState<string | null>(initial?.asked ?? null);
  const [seeCode, setSeeCode] = useState(0);
  const diffBox = useRef<HTMLDivElement>(null);
  const [proposal, setProposal] = useState<WorkflowProposeResult | null>(initial?.proposal ?? null);
  const [writing, setWriting] = useState(initial?.writing ?? false);
  const [proposeError, setProposeError] = useState<string | null>(initial?.proposeError ?? null);
  const asking = useRef(0);
  const askBox = useRef<HTMLInputElement>(null);
  const asked = useRef<string | null>(initial?.problems !== undefined ? text : null);
  const turn = useRef(0);
  const check = useRef(onCheck);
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
  const diff = proposing ? lineDiff(text, proposal.code) : null;
  const added = [...(changes?.values() ?? [])].filter((change) => change === "new").length;
  const changedSteps = (changes?.size ?? 0) - added;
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
  const range = selected === null ? null : stepRange(selected);
  const lines = text.split("\n");
  const bands: { from: number; to: number; kind: "step" | "problem" }[] = [];
  if (range !== null) bands.push({ from: range[0], to: range[1], kind: "step" });
  for (const problem of problems) if (problem.severity === "error") bands.push({ from: problem.line, to: problem.line, kind: "problem" });
  const problemLines = new Set(problems.map((problem) => problem.line));
  const problemsOf = (step: WorkflowOutlineStep) => shownProblems.filter((problem) => problem.step_id === step.id);

  function pick(step: WorkflowOutlineStep): void {
    setSelectedId(step.id);
    const start = stepRange(step);
    if (start !== null) setReveal({ line: start[0], nonce: (reveal?.nonce ?? 0) + 1 });
  }

  function askGolem(chip?: string): void {
    const sentence = (chip ?? ask).trim();
    if (onPropose === undefined || sentence === "" || writing) return;
    asking.current += 1;
    const mine = asking.current;
    setWriting(true);
    setProposeError(null);
    onPropose(text, sentence, proposal === null || answerOnly ? undefined : { code: proposal.code, note: proposal.note }).then(
      (result) => {
        if (mine !== asking.current) return;
        setProposal(result);
        setAskedText(sentence);
        setAsk("");
        setWriting(false);
      },
      (error: unknown) => {
        if (mine !== asking.current) return;
        setProposeError(actionErrorText(error, "golem could not write a proposal."));
        setWriting(false);
      },
    );
  }

  function cancelAsk(): void {
    asking.current += 1;
    setWriting(false);
  }

  function discard(): void {
    asking.current += 1;
    setProposal(null);
    setProposeError(null);
    setWriting(false);
  }

  /** Shows the diff of the proposal, even from the outline view. */
  function showDiff(): void {
    setView((now) => (now === "outline" ? "both" : now));
    setSeeCode((now) => now + 1);
  }

  /** The proposed text becomes an edit that is not saved yet: the Save above writes it. */
  function accept(): void {
    if (proposal === null) return;
    setText(proposal.code);
    setSteps(proposal.steps ?? []);
    setMine(proposal.workflow_model ?? null);
    setProblems(proposal.problems ?? []);
    setChecked(true);
    setCheckError(null);
    setSaveError(null);
    setJustSaved(false);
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

  function onCursor(line: number): void {
    const step = stepAtLine(steps, line);
    if (step !== null) setSelectedId(step.id);
  }

  async function save(): Promise<void> {
    if (onSave === undefined || hash === null || saving || readOnly || !dirty) return;
    setSaving(true);
    setSaveError(null);
    setJustSaved(false);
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
      setJustSaved(true);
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

  useEffect(() => {
    if (seeCode > 0) diffBox.current?.scrollIntoView?.({ block: "nearest" });
  }, [seeCode]);

  const counts = problemCounts(shownProblems);
  const hasErrors = shownProblems.some((problem) => problem.severity === "error");
  const status = checking && !proposing ? (
    <Badge>Checking…</Badge>
  ) : checkError !== null && !proposing ? (
    <Badge tone="wait">Could not check</Badge>
  ) : !checked && !proposing ? null : hasErrors ? (
    <Badge tone="deny">✕ {counts}</Badge>
  ) : shownProblems.length > 0 ? (
    <Badge tone="wait">! {counts}</Badge>
  ) : (
    <Badge tone="allow">{proposing ? "✓ checks pass on the proposal" : "✓ checks pass"}</Badge>
  );
  const showCode = view !== "outline";
  const showOutline = view !== "code";
  const showStep = view !== "code" && !proposing;

  return (
    // The wrapper only catches ⌘S from the editor inside it.
    <div className="flex flex-col gap-3 lg:h-full" onKeyDown={onKeyDown}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div role="group" aria-label="View" className="flex overflow-hidden rounded-md border border-line-strong">
          {VIEWS.map((option) => (
            <button
              key={option.view}
              type="button"
              aria-pressed={view === option.view}
              onClick={() => setView(option.view)}
              className={cn("px-2.5 py-1 text-xs outline-offset-2 outline-clay focus-visible:outline-2", view === option.view ? "bg-ink text-bg" : "bg-surface text-muted hover:text-ink")}
            >
              {option.label}
            </button>
          ))}
        </div>
        <span role="status" className="flex items-center gap-2">
          {status}
        </span>
        {mine === null || onEditStep === undefined || readOnly ? null : <WorkflowModelPill info={mine} models={models ?? []} onPick={(name) => void pickModel(name)} />}
        <span className="min-w-0 flex-1" />
        {dirty ? <span className="text-meta text-muted">{changedLines(saved, text) === 1 ? "1 change not saved" : `${changedLines(saved, text)} changes not saved`}</span> : justSaved ? <span className="text-meta text-allow">Saved.</span> : null}
        {readOnly || proposing ? null : (
          <>
            {dirty ? (
              <Button
                size="sm"
                onClick={() => {
                  setText(saved);
                  setSaveError(null);
                }}
              >
                Revert
              </Button>
            ) : null}
            <Button kind="primary" size="sm" disabled={!dirty || saving} onClick={() => void save()}>
              {saving ? "Saving…" : "Save"}
            </Button>
          </>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="min-w-0 flex-1 wrap-anywhere">
          <Code tone="muted">{workflow.path}</Code>
        </p>
        {onReveal === undefined ? null : (
          <Button
            size="sm"
            onClick={() => {
              setRevealError(null);
              onReveal(workflow.path).catch((err: unknown) => setRevealError(actionErrorText(err, "Could not open the folder.")));
            }}
          >
            Show in Finder
          </Button>
        )}
      </div>
      {revealError === null ? null : (
        <p role="alert" className="text-sm text-deny">
          {revealError}
        </p>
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
      {writing ? (
        <p role="status" className="flex items-center gap-3 text-sm text-muted">
          golem is writing…
          <Button size="sm" onClick={cancelAsk}>
            Cancel
          </Button>
        </p>
      ) : null}
      {checkError === null ? null : (
        <p role="alert" className="text-sm text-deny wrap-anywhere">
          {checkError}
        </p>
      )}
      {shownProblems.length === 0 ? null : (
        <ul aria-label="Problems" className="flex max-h-40 shrink-0 flex-col overflow-y-auto gap-1.5 rounded-lg border border-line bg-bg p-3 text-sm">
          {shownProblems.map((problem, at) => (
            <li key={at} className="flex gap-2">
              <span className={cn("shrink-0", problem.severity === "error" ? "text-deny" : "text-wait")}>
                <ProblemMark problem={problem} />
                <span className="sr-only">{problem.severity === "error" ? "Problem" : "Warning"}</span>
              </span>
              <span className="min-w-0 wrap-anywhere">
                <button
                  type="button"
                  onClick={() => setReveal({ line: problem.line, nonce: (reveal?.nonce ?? 0) + 1 })}
                  className="font-medium underline underline-offset-2 outline-offset-2 outline-clay focus-visible:outline-2"
                >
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
      <div className="flex flex-col gap-3 lg:min-h-48 lg:flex-1 lg:flex-row lg:items-stretch">
        {showOutline ? (
          <div className={cn("flex min-w-0 flex-col gap-2 lg:min-h-0 lg:shrink-0 lg:overflow-y-auto", view === "outline" ? "lg:w-100" : "lg:w-72")}>
            <h2 className="text-meta font-medium text-faint">Steps, read from the code</h2>
            <Outline steps={shownSteps} selected={proposing ? null : selectedId} problemsOf={problemsOf} changes={changes} lastLineOf={proposing ? undefined : (step) => lastRunLine(gaveOf(step))} onSelect={proposing ? () => undefined : pick} />
          </div>
        ) : null}
        {showCode && diff !== null ? (
          <div ref={diffBox} className="flex min-w-0 flex-1 flex-col lg:min-h-0">
            <DiffView before={text} after={proposal?.code ?? text} name={workflow.name} />
          </div>
        ) : showCode ? (
          <CodePane workflow={workflow} readOnly={readOnly} value={text} onChange={setText} marked={marked} stepNumbers={numbers} problems={problemLines} bands={bands} onCursor={onCursor} reveal={reveal} />
        ) : null}
        {showStep ? (
          <div role="group" aria-label="Selected step" className={cn("flex min-w-0 flex-col gap-2 lg:min-h-0 lg:overflow-y-auto", view === "outline" ? "lg:flex-1" : "lg:w-72 lg:shrink-0")}>
            <h2 className="text-meta font-medium text-faint">Step</h2>
            <StepPane
              step={selected}
              number={selectedAt}
              steps={steps}
              lines={range === null ? [] : lines.slice(range[0] - 1, range[1])}
              text={text}
              onEdit={readOnly || onEditStep === undefined ? undefined : editField}
              agents={agents}
              models={models}
              onOpenAgent={onOpenAgent}
              onJump={(line) => setReveal({ line, nonce: (reveal?.nonce ?? 0) + 1 })}
              onShow={
                view === "both" || range === null
                  ? undefined
                  : () => {
                      setView("both");
                      setReveal({ line: range[0], nonce: (reveal?.nonce ?? 0) + 1 });
                    }
              }
              refused={initial?.refusedField ?? null}
              last={lastRun === null || lastRun === undefined || lastGave.length === 0 ? undefined : <LastRunBlock given={lastGave} when={lastRun.when} onOpen={onOpenRun === undefined ? undefined : () => onOpenRun(lastRun.runId)} />}
            />
          </div>
        ) : null}
      </div>
      {proposal === null ? null : (
        <AskReply
          asked={askedText}
          proposal={proposal}
          answerOnly={answerOnly}
          steps={steps}
          changes={changeList}
          summary={`${added === 1 ? "1 step added" : `${added} steps added`}, ${changedSteps} changed · +${diff?.added ?? 0} −${diff?.removed ?? 0}`}
          onPick={pick}
          onApply={accept}
          onSeeCode={showDiff}
          onChange={() => askBox.current?.focus()}
          onClose={discard}
        />
      )}
      {onPropose === undefined || readOnly ? null : (
        <AskBox value={ask} onChange={setAsk} onAsk={askGolem} chips={["explain this workflow", ...(selectedAt > 0 ? [`explain step ${selectedAt}`] : []), "make it cheaper"]} refining={proposing} working={writing} inputRef={askBox} />
      )}
    </div>
  );
}
