import { useCallback, useState } from "react";
import { ADD_ROUTINE_WORDS, checksWords, lastRunWords, routinePillWords } from "@golem/view";
import { routineNewPath, routinePath, runPath, runsPath, settingsPath } from "../../store/router.ts";
import type { RoutineInfo } from "../../store/routines.ts";
import type { RunInfo } from "../../store/runs.ts";
import type { WorkflowRunInfo, WorkflowStepInfo, WorkflowCheckResult, WorkflowEntryInfo, WorkflowModelInfo, WorkflowOutlineStep, WorkflowReadOutputResult, WorkflowSaveResult, WorkflowStatsResult } from "../../store/workflows.ts";
import { Button } from "../../ui/button.tsx";
import { Code } from "../../ui/code.tsx";
import { cn } from "../../ui/cn.ts";
import { IconButton } from "../../ui/icon-button.tsx";
import { AlertIcon, CheckIcon, ChevronDownIcon, ClockIcon, FileIcon, MoreIcon, RunsIcon } from "../../ui/icons.tsx";
import { Link } from "../../ui/link.tsx";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../../ui/menu.tsx";
import { writeClipboard } from "../../ui/clipboard.ts";
import { actionErrorText } from "../../store/errors.ts";
import { Popover, PopoverContent, PopoverTrigger } from "../../ui/popover.tsx";
import { runHref } from "../runs/index.ts";
import { PendingButton } from "../routines/routine-detail.tsx";
import { RunDialog } from "./run-dialog.tsx";
import { WorkflowDot } from "./workflow-dot.tsx";
import { WorkflowEditor, type HeaderSlots, type WorkflowEditorProps } from "./workflow-editor.tsx";
import { isLive, type FollowedRun } from "./editor/run-follow.ts";
import { PathLine, RunBars } from "./editor/path-line.tsx";
import { CHANGED_WORDS, type TryRun } from "./editor/try-step.tsx";
import { WorkflowModelFact } from "./model-pill.tsx";
import { errorLine } from "./text.ts";

export type WorkflowDetailProps = {
  workflow: WorkflowEntryInfo;
  /** The outline steps read from the source, in file order. Empty for a broken or untrusted file. */
  steps: readonly WorkflowOutlineStep[];
  /** The text of the file, or null when it is not shown (a broken or untrusted file, or one that cannot be read). */
  code: string | null;
  /** This workflow's runs, newest first, for the Last run and All runs pills. */
  runs: readonly RunInfo[];
  /** The hash of `code`, which a save names as its base. Without it the code is read only. */
  codeHash?: string | null;
  /** Checks a text without writing it, for the editor. Without it the outline is not redrawn as you type. */
  onCheck?: (code: string) => Promise<WorkflowCheckResult>;
  /** Sets one argument of one step in a text, for the fields of the selected step. Without it, the fields are only shown. */
  onEditStep?: WorkflowEditorProps["onEditStep"];
  /** The agent types a step may name. */
  agents?: readonly string[];
  /** The names of the models you have set up, for the model of the workflow and of a step. */
  models?: readonly string[];
  /** The workflow's own model, as `workflow.get` gave it. */
  workflowModel?: WorkflowModelInfo | null;
  /** Writes the code. Rejects with the daemon's reason. Without it the code is read only. */
  onSave?: (code: string, baseHash: string) => Promise<WorkflowSaveResult>;
  /** Asks golem for a change to the code (workflow.propose). Without it, the ask box is not offered. */
  onPropose?: WorkflowEditorProps["onPropose"];
  /** The editor's state to start in. For the gallery and tests. */
  initialEditor?: WorkflowEditorProps["initial"];
  /** What the steps gave in the last run. Without it, nothing is said about one. */
  lastRun?: WorkflowEditorProps["lastRun"];
  /** What a try of one step takes from: the steps of the latest finished run (null when there is none) and how to start it. Without it, no "Try this step". */
  tryRun?: Omit<TryRun, "onRun">;
  /** The routines whose `workflow` is this one, for the Routine pill. */
  routines?: readonly RoutineInfo[];
  now: number;
  onNavigate: (path: string) => void;
  /** Opens the file's folder in Finder. Without it, the action is not offered. */
  onReveal?: (path: string) => Promise<void>;
  /** Starts a run with these inputs and opens it. Rejects with the daemon's reason, which the Run… dialog shows. Without it, Run… is not offered. */
  onStart?: (inputs: Record<string, unknown>, model?: string) => Promise<void>;
  /** Opens the folder dialog on the daemon's Mac. Without it, a folder input is typed. */
  onChooseFolder?: (start: string | null) => Promise<string | null>;
  /** Takes the workflow's folder off the list. Without it, "Remove from the list" is not offered (only a folder you opened can be taken off). */
  onRemove?: () => void;
  /** Opens the Run… dialog at the start. For the gallery and tests. */
  initialRunOpen?: boolean;
  /** The run the page follows, as `workflow.status` sent it. While it goes the Run button reads Stop; the flow shows it at full strength and one line above the flow says what it does. Without it the page is at rest. */
  followed?: Pick<FollowedRun, "run" | "steps"> | null;
  /** Stops the followed run (`workflow.cancel`). Rejects with the daemon's reason. Without it, Stop is not offered. */
  onStop?: () => Promise<unknown>;
  /** Puts the page back at rest: the followed run is let go. */
  onClear?: () => void;
  /** The text of result `index` of the followed run when it is a file path (`workflow.read_output`). */
  onReadOutput?: (index: number) => Promise<WorkflowReadOutputResult>;
  /** An earlier run to draw on the path when no run is followed: the last run, or the one a bar of the header picked (`workflow.status`). Without it nothing is drawn. */
  past?: { run: WorkflowRunInfo; steps: readonly WorkflowStepInfo[] } | null;
  /** The earlier run is one a bar picked, not the last one. */
  pastPicked?: boolean;
  /** A bar of the header was clicked: draw that run on the path. Without it the bars only show. */
  onPickRun?: (runId: string) => void;
  /** What the past runs say about this workflow (`workflow.stats`): the bars in the header, the usual time of a step, and the golem's card. */
  stats?: WorkflowStatsResult | null;
  /** Starts a new run from the step with this key of the last run, for the golem's card. Rejects with the daemon's reason. */
  onRunFrom?: (key: string) => Promise<void>;
};

/** The state, said only when it is not the usual one. */
const STATE_LINE: Record<Exclude<WorkflowEntryInfo["state"], "ok">, string> = {
  broken: "Broken: the file does not load",
  untrusted: "Not trusted: the project is not trusted, so the file is listed and never run",
};

function ErrorBox({ error }: { error: string }) {
  return (
    <div role="alert" className="flex max-h-40 shrink-0 flex-col gap-1.5 overflow-y-auto rounded-lg border border-deny bg-deny-soft p-3">
      <p className="text-sm font-medium text-deny">{errorLine(error)}</p>
      <pre className="overflow-x-auto font-mono text-code whitespace-pre-wrap text-ink">{error}</pre>
    </div>
  );
}

const FACT = "inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 -mx-1.5 -my-0.5";
const FACT_LINK = `${FACT} outline-offset-2 outline-clay hover:bg-sunken hover:text-ink focus-visible:outline-2`;
const FACT_ICON = "size-3.5 shrink-0 text-faint";

function CodeTab({ workflow, steps, code, codeHash, onCheck, onSave, onPropose, onEditStep, agents, models, workflowModel, onOpenAgent, onReveal, lastRun, tryRun, flowRun, pathLine, onRun, onOpenRun, card, onDirtyChange, onProblemsChange, initialEditor, slots }: Pick<WorkflowDetailProps, "workflow" | "steps" | "code" | "codeHash" | "onCheck" | "onSave" | "onPropose" | "onEditStep" | "agents" | "models" | "workflowModel" | "onReveal" | "initialEditor" | "lastRun"> & { card?: WorkflowEditorProps["card"]; flowRun?: WorkflowEditorProps["flowRun"]; pathLine?: WorkflowEditorProps["pathLine"]; onRun?: () => void; tryRun?: WorkflowEditorProps["tryRun"]; slots: HeaderSlots } & { onDirtyChange: (dirty: boolean) => void; onProblemsChange: (count: number | null) => void; onOpenAgent: (name: string) => void; onOpenRun: (runId: string) => void }) {
  if (code === null) {
    return (
      <div className="flex flex-col gap-2">
        <p className="min-w-0 wrap-anywhere">
          <Code tone="muted">{workflow.path}</Code>
        </p>
        <p className="text-sm text-muted">{workflow.state === "ok" ? "The file could not be read." : "The code is not shown for a file that does not load or is not trusted."}</p>
      </div>
    );
  }
  return (
    <WorkflowEditor
      workflow={workflow}
      steps={steps}
      code={code}
      codeHash={codeHash ?? null}
      onCheck={onCheck}
      onSave={onSave}
      onPropose={onPropose}
      onEditStep={onEditStep}
      agents={agents}
      models={models}
      workflowModel={workflowModel}
      onOpenAgent={onOpenAgent}
      onReveal={onReveal}
      lastRun={lastRun}
      tryRun={tryRun}
      flowRun={flowRun}
      pathLine={pathLine}
      onRun={onRun}
      onOpenRun={onOpenRun}
      card={card}
      headerSlots={slots}
      onDirtyChange={onDirtyChange}
      onProblemsChange={onProblemsChange}
      initial={initialEditor}
    />
  );
}

/** The routine, as a fact: one routine opens it, two or more list them, none offers a new one filled in with this workflow. */
function RoutineFact({ workflow, routines, now, onNavigate }: { workflow: WorkflowEntryInfo; routines: readonly RoutineInfo[]; now: number; onNavigate: (path: string) => void }) {
  const words = routinePillWords(routines, now);
  const [only, second] = routines;
  if (only === undefined) {
    return (
      <Link href={routineNewPath(null, workflow.id)} onNavigate={onNavigate} title="It runs only when you press Run. Add a routine to run it on a schedule." className={FACT_LINK}>
        <ClockIcon className={FACT_ICON} />
        Not scheduled
        <span className="text-clay-ink underline underline-offset-2">{ADD_ROUTINE_WORDS}</span>
      </Link>
    );
  }
  if (second === undefined) {
    return (
      <Link href={routinePath(only.config.name, only.folder)} onNavigate={onNavigate} title={`Routine ${only.config.name}`} className={FACT_LINK}>
        <ClockIcon className={FACT_ICON} />
        <span>{words}</span>
      </Link>
    );
  }
  return (
    <Popover>
      <PopoverTrigger className={cn(FACT_LINK, "cursor-pointer")}>
        <ClockIcon className={FACT_ICON} />
        <span>{words}</span>
        <ChevronDownIcon className="size-3 shrink-0 text-faint" />
      </PopoverTrigger>
      <PopoverContent className="flex w-auto min-w-56 flex-col gap-1 p-2" align="start">
        <ul aria-label="Routines that start it" className="flex flex-col gap-0.5">
          {routines.map((routine) => (
            <li key={`${routine.config.name}/${routine.folder ?? ""}`}>
              <Link href={routinePath(routine.config.name, routine.folder)} onNavigate={onNavigate} className="flex flex-col rounded-md px-2 py-1.5 outline-offset-2 outline-clay hover:bg-line focus-visible:outline-2">
                <span className="text-label font-semibold">{routine.config.name}</span>
                <span className="text-meta text-muted">{routinePillWords([routine], now)}</span>
              </Link>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

/** One quiet line under the description: the file, the routine, the last run, the model, and a state only when it is not the usual one. Save and the view switch sit at its right end. */
function Facts({ workflow, routines, runs, problems, fallbackModel, now, onNavigate, setModelSlot, setControlsSlot }: { workflow: WorkflowEntryInfo; routines: readonly RoutineInfo[]; runs: readonly RunInfo[]; problems: number | null; fallbackModel: WorkflowModelInfo | null | undefined; now: number; onNavigate: (path: string) => void; setModelSlot: (node: HTMLElement | null) => void; setControlsSlot: (node: HTMLElement | null) => void }) {
  const last = runs[0];
  const running = last !== undefined && (last.status === "running" || last.status === "queued");
  const failed = last !== undefined && last.status === "failed";
  return (
    <div aria-label="About this workflow" role="group" className="flex flex-wrap items-center gap-x-5 gap-y-1.5 pl-1.5 text-meta text-muted">
      {workflow.state === "ok" ? null : <span className={cn("-ml-1.5 font-medium", workflow.state === "broken" ? "text-deny" : "text-wait")}>{STATE_LINE[workflow.state]}</span>}
      <span className={cn(FACT, "min-w-0 wrap-anywhere")} title={workflow.path}>
        <FileIcon className={FACT_ICON} />
        {fileName(workflow.path)}
      </span>
      <RoutineFact workflow={workflow} routines={routines} now={now} onNavigate={onNavigate} />
      {last === undefined ? (
        <span className={FACT}>
          <RunsIcon className={FACT_ICON} />
          Never run
        </span>
      ) : (
        <Link href={runHref(last)} onNavigate={onNavigate} title="Open the last run" className={cn(FACT_LINK, failed && "text-deny")}>
          {running ? <span aria-hidden="true" className="size-3 animate-spin rounded-full border-2 border-line-strong border-t-clay motion-reduce:animate-none" /> : failed ? <AlertIcon className="size-3.5 shrink-0" /> : last.status === "succeeded" ? <CheckIcon className={FACT_ICON} /> : <RunsIcon className={FACT_ICON} />}
          <span>{lastRunWords(last, now)}</span>
        </Link>
      )}
      <span ref={setModelSlot} className="contents" />
      {fallbackModel === null || fallbackModel === undefined ? null : <WorkflowModelFact info={fallbackModel} />}
      {problems === null || problems === 0 ? null : <span className="text-deny">{checksWords(problems)}</span>}
      <span ref={setControlsSlot} className="ml-auto flex items-center gap-2" />
    </div>
  );
}

/** The ⋯ menu: the file in Finder, its path, all its runs, and taking it off the list. */
function MoreMenu({ workflow, runs, onReveal, onRemove, onNavigate }: { workflow: WorkflowEntryInfo; runs: readonly RunInfo[]; onReveal?: (path: string) => Promise<void>; onRemove?: () => void; onNavigate: (path: string) => void }) {
  const [note, setNote] = useState<string | null>(null);
  return (
    <>
      <Menu>
        <MenuTrigger asChild>
          <IconButton label="More about this workflow" tooltip="More" className="border border-line-strong">
            <MoreIcon />
          </IconButton>
        </MenuTrigger>
        <MenuContent align="end" className="min-w-64">
          {onReveal === undefined ? null : (
            <MenuItem
              onSelect={() => {
                setNote(null);
                onReveal(workflow.path).catch((err: unknown) => setNote(actionErrorText(err, "Could not open the folder.")));
              }}
            >
              Show in Finder
            </MenuItem>
          )}
          <MenuItem
            className="flex-col items-start gap-0"
            onSelect={() => {
              setNote(null);
              writeClipboard(workflow.path).catch((err: unknown) => setNote(actionErrorText(err, "Could not copy the path.")));
            }}
          >
            <span>Copy the path</span>
            <Code tone="muted" className="max-w-72 text-meta wrap-anywhere">{workflow.path}</Code>
          </MenuItem>
          <MenuItem onSelect={() => onNavigate(runsPath(workflow.id))}>{runs.length === 0 ? "See all runs" : `See all runs (${runs.length})`}</MenuItem>
          {onRemove === undefined ? null : <MenuItem onSelect={onRemove}>Remove from the list</MenuItem>}
        </MenuContent>
      </Menu>
      {note === null ? null : (
        <p role="alert" className="basis-full text-sm text-deny">
          {note}
        </p>
      )}
    </>
  );
}

/** The file's name without its folder. */
function fileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** One workflow in the main area: its title, its pills, Run…, and the editor (Steps, Steps and code, Code). */
export function WorkflowDetail({ workflow, steps, code, runs, routines = [], codeHash, onCheck, onSave, onPropose, onEditStep, agents, models, workflowModel, initialEditor, lastRun, tryRun, now, onNavigate: navigateTo, onReveal, onRemove, onStart, onChooseFolder, initialRunOpen = false, followed = null, past = null, pastPicked = false, onPickRun, onStop, onClear, onReadOutput, stats, onRunFrom }: WorkflowDetailProps) {
  const [runOpen, setRunOpen] = useState(initialRunOpen);
  const [stopping, setStopping] = useState(false);
  const [plain, setPlain] = useState(false);
  const [stopError, setStopError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [modelSlot, setModelSlot] = useState<HTMLElement | null>(null);
  const [controlsSlot, setControlsSlot] = useState<HTMLElement | null>(null);
  const [problems, setProblems] = useState<number | null>(initialEditor?.problems?.length ?? null);
  const onDirtyChange = useCallback((next: boolean) => setDirty(next), []);
  const onProblemsChange = useCallback((next: number | null) => setProblems(next), []);
  // Leaving with code that is not saved asks first.
  const onNavigate = (path: string) => {
    if (dirty && !window.confirm("The code has changes that are not saved. Leave and lose them?")) return;
    navigateTo(path);
  };
  const running = followed !== null && isLive(followed.run);
  // The run on the path: the one the page follows, else the last run or the one a bar picked, in a quiet form, unless the plain flow is asked for.
  const flowRun: WorkflowEditorProps["flowRun"] = followed !== null ? { ...followed, now, onOpenRun: () => onNavigate(runPath(followed.run.workflow_run_id)), onRunAgain: onStart === undefined ? undefined : () => setRunOpen(true), onReadOutput } : past !== null && !plain ? { ...past, now, quiet: true } : null;
  const never = followed === null && past === null && runs.length === 0 && stats !== null && stats !== undefined && (stats.runs ?? []).length === 0;
  const pathLine = (withCard: boolean) => <PathLine followed={followed} past={past === null ? null : { run: past.run, picked: pastPicked }} plain={plain} never={never} outline={steps} stats={stats} now={now} withCard={withCard} onOpenRun={(runId) => onNavigate(runPath(runId))} onClear={onClear} onPlain={setPlain} />;
  const stop = () => {
    if (onStop === undefined) return;
    setStopping(true);
    setStopError(null);
    onStop().then(
      () => setStopping(false),
      (error: unknown) => {
        setStopping(false);
        setStopError(actionErrorText(error, "The run did not stop."));
      },
    );
  };
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4">
      <header className="flex shrink-0 flex-col gap-1.5">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <h1 className="flex min-w-0 flex-1 basis-48 items-center gap-2 font-ui text-title font-semibold">
            {workflow.state === "ok" ? null : <WorkflowDot state={workflow.state} />}
            <span className="min-w-0 truncate">{workflow.title ?? workflow.name}</span>
          </h1>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <RunBars
              stats={stats}
              followed={followed}
              onPath={flowRun === null || flowRun.quiet !== true ? null : flowRun.run.workflow_run_id}
              now={now}
              onPick={
                onPickRun === undefined
                  ? undefined
                  : (runId) => {
                      setPlain(false);
                      onPickRun(runId);
                    }
              }
            />
            {running && onStop !== undefined ? (
              <Button kind="danger" size="sm" disabled={stopping} onClick={stop}>
                {stopping ? "Stopping…" : "Stop"}
              </Button>
            ) : workflow.state === "ok" && onStart !== undefined ? (
              <Button kind="primary" size="sm" onClick={() => setRunOpen(true)}>
                Run…
              </Button>
            ) : workflow.state === "ok" ? (
              <PendingButton kind="primary" reason="Not available here">
                Run…
              </PendingButton>
            ) : (
              <PendingButton kind="primary" reason="A workflow that does not load cannot run">
                Run…
              </PendingButton>
            )}
            <MoreMenu workflow={workflow} runs={runs} onReveal={onReveal} onRemove={onRemove} onNavigate={onNavigate} />
          </div>
        </div>
        {workflow.description ? (
          <p title={workflow.description} className="max-w-column text-body text-muted">
            {workflow.description}
          </p>
        ) : null}
        <Facts workflow={workflow} routines={routines} runs={runs} problems={problems} fallbackModel={code === null ? workflowModel : null} now={now} onNavigate={onNavigate} setModelSlot={setModelSlot} setControlsSlot={setControlsSlot} />
      </header>
      {followed !== null && followed.run.only_step === true && followed.run.from_run?.file_changed === true ? (
        <p role="status" className="shrink-0 text-sm text-wait">
          {CHANGED_WORDS}
        </p>
      ) : null}
      {stopError === null ? null : (
        <p role="alert" className="shrink-0 text-sm text-deny">
          {stopError}
        </p>
      )}
      {onStart === undefined ? null : <RunDialog open={runOpen} workflow={workflow}
          models={models}
          onStart={async (inputs, model) => {
            await (model === undefined ? onStart(inputs) : onStart(inputs, model));
            setRunOpen(false);
          }}
          onCancel={() => setRunOpen(false)} onChooseFolder={onChooseFolder} />}
      {workflow.state === "broken" && workflow.error ? <ErrorBox error={workflow.error} /> : null}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <CodeTab workflow={workflow} steps={steps} code={code} codeHash={codeHash} onCheck={onCheck} onSave={onSave} onPropose={onPropose} onEditStep={onEditStep} agents={agents} models={models} workflowModel={workflowModel} onOpenAgent={() => onNavigate(settingsPath("agents"))} onReveal={onReveal} onDirtyChange={onDirtyChange} onProblemsChange={onProblemsChange} initialEditor={initialEditor} lastRun={lastRun} tryRun={tryRun === undefined ? undefined : { ...tryRun, onRun: onStart === undefined ? undefined : () => setRunOpen(true) }} flowRun={flowRun} pathLine={pathLine} onRun={running || workflow.state !== "ok" || onStart === undefined ? undefined : () => setRunOpen(true)} card={{ stats, onRun: onStart === undefined ? undefined : () => setRunOpen(true), onStop: running && onStop !== undefined ? stop : undefined, stopping, onRunFrom }} slots={{ model: modelSlot, controls: controlsSlot }} onOpenRun={(runId) => onNavigate(runPath(runId))} />
      </div>
    </div>
  );
}
