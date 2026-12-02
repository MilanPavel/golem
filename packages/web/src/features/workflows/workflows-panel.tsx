import { useId, useMemo, useState, type ReactNode } from "react";
import { NEW_WORKFLOW_BUTTON, nextRunText } from "@golem/view";
import { cn } from "../../ui/cn.ts";
import { IconButton } from "../../ui/icon-button.tsx";
import { ClockIcon, PlusIcon } from "../../ui/icons.tsx";
import { Input } from "../../ui/input.tsx";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../../ui/menu.tsx";
import { useNavigate, useNewSessionFolder, usePageActions, useRoute, useRoutineList, useRunList, useWorkflowList, useWorkflowStarters } from "../../store/page-context.tsx";
import type { RoutineInfo } from "../../store/routines.ts";
import type { RunInfo } from "../../store/runs.ts";
import { workflowNewPath, workflowPath } from "../../store/router.ts";
import type { WorkflowEntryInfo, WorkflowListResult, WorkflowStarterInfo } from "../../store/workflows.ts";
import { Link } from "../../ui/link.tsx";
import { folderName } from "../sessions/folder.ts";
import { useNow } from "../sessions/use-now.ts";
import { FolderBrowser } from "../shell/folder-browser.tsx";
import { WorkflowDot } from "./workflow-dot.tsx";
import { routinesStarting, workflowGroups, workflowRowLine, workflowRuns, type WorkflowGroup } from "./text.ts";
import { starterStillToAdd } from "./workflows-empty.tsx";

/** What the panel knows about the runs and routines, to mark a row. */
type RowContext = { runs: readonly RunInfo[]; routines: readonly RoutineInfo[]; now: number };

/** The marks at the right of a row: a clock for a scheduled one, a red dot after a failed run, a spinner while one runs. Only what the data carries. */
function RowMarks({ workflow, context }: { workflow: WorkflowEntryInfo; context: RowContext }) {
  const last = workflowRuns(context.runs, workflow.name)[0];
  const routine = routinesStarting(context.routines, workflow.name)[0];
  const scheduled = routine !== undefined || workflow.trigger?.kind === "schedule";
  const next = routine === undefined ? "" : nextRunText(routine.next_at, context.now).replace(/^next /, "");
  const running = last !== undefined && (last.status === "running" || last.status === "queued");
  const failed = last?.status === "failed";
  if (!scheduled && !running && !failed) return null;
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-xs font-normal text-faint">
      {scheduled ? (
        <span className="flex items-center gap-1" title={routine === undefined ? "Starts on a schedule" : `Scheduled${next === "" ? "" : `, ${next}`}`}>
          <ClockIcon aria-hidden="true" className="size-3.5" />
          {next === "" ? <span className="sr-only">scheduled</span> : <span>{next}</span>}
        </span>
      ) : null}
      {failed ? (
        <span title="The last run failed" className="inline-flex">
          <span aria-hidden="true" className="size-1.5 rounded-full bg-deny" />
          <span className="sr-only">last run failed</span>
        </span>
      ) : null}
      {running ? (
        <span title="Running now" className="inline-flex">
          <span aria-hidden="true" className="size-3 animate-spin rounded-full border-2 border-line-strong border-t-clay motion-reduce:animate-none" />
          <span className="sr-only">running</span>
        </span>
      ) : null}
    </span>
  );
}

function WorkflowRow({ workflow, selected, onNavigate, context }: { workflow: WorkflowEntryInfo; selected: boolean; onNavigate: (path: string) => void; context: RowContext }) {
  return (
    <li>
      <Link
        href={workflowPath(workflow.id)}
        onNavigate={onNavigate}
        aria-current={selected ? "page" : undefined}
        title={workflow.state === "ok" ? workflow.description || workflowRowLine(workflow) : workflowRowLine(workflow)}
        className={cn(
          "flex items-center gap-2 rounded-md py-1.5 pr-2.5 pl-2.5 text-muted outline-offset-2 outline-clay hover:bg-line hover:text-ink focus-visible:outline-2",
          selected && "bg-surface font-medium text-ink ring-1 ring-line ring-inset",
        )}
      >
        {workflow.state === "ok" ? null : <WorkflowDot state={workflow.state} />}
        <span className="min-w-0 flex-1 truncate">{workflow.title ?? workflow.name}</span>
        <RowMarks workflow={workflow} context={context} />
      </Link>
    </li>
  );
}

function Group({ group, selected, onNavigate, context }: { group: WorkflowGroup<WorkflowEntryInfo>; selected: string | null; onNavigate: (path: string) => void; context: RowContext }) {
  const headingId = useId();
  return (
    <div>
      <div id={headingId} className="mb-1 px-2.5 text-xs font-medium text-faint">
        {group.label}
        {group.folder === null || group.label === folderName(group.folder) ? null : <span className="font-normal"> · {folderName(group.folder)}</span>}
      </div>
      <ul aria-labelledby={headingId} className="flex flex-col gap-px">
        {group.workflows.map((workflow) => (
          <WorkflowRow key={workflow.id} workflow={workflow} selected={selected === workflow.id} onNavigate={onNavigate} context={context} />
        ))}
      </ul>
    </div>
  );
}

export const OPEN_FOLDER_BUTTON = "Open folder…";
export const OPEN_FOLDER_LINE = "golem reads the Python files in this folder that define a workflow, and runs them when you start one.";

type OpenedFolder = NonNullable<WorkflowListResult["opened"]>[number];

/** A folder the person opened from disk: its own group, with the way to take it off the list. */
/** The opened folder a file is in (its own folder, or the folder whose `workflows` folder holds it), whatever its project is. */
export function openedFolderOf(workflow: WorkflowEntryInfo, opened: Set<string>): string | null {
  const dir = workflow.path.slice(0, Math.max(workflow.path.lastIndexOf("/"), 0));
  if (opened.has(dir)) return dir;
  const parent = dir.slice(0, Math.max(dir.lastIndexOf("/"), 0));
  return dir.endsWith("/workflows") && opened.has(parent) ? parent : null;
}

function OpenedGroup({ folder, workflows, filtering, selected, onNavigate, onRemove, context }: { folder: OpenedFolder; workflows: WorkflowEntryInfo[]; filtering: boolean; selected: string | null; onNavigate: (path: string) => void; onRemove?: (path: string) => void; context: RowContext }) {
  const headingId = useId();
  return (
    <div data-opened-folder={folder.path}>
      <div className="mb-1 flex items-center gap-2 px-2.5 text-xs font-medium text-faint">
        <span id={headingId} title={folder.path} className="min-w-0 flex-1 truncate">
          {folderName(folder.path)}
        </span>
        {onRemove === undefined ? null : (
          <button type="button" aria-label={`Remove ${folderName(folder.path)} from list`} onClick={() => onRemove(folder.path)} className="shrink-0 rounded-sm font-normal text-muted underline underline-offset-2 outline-offset-2 outline-clay hover:text-ink focus-visible:outline-2">
            Remove from list
          </button>
        )}
      </div>
      {folder.error ? (
        <p role="alert" className="px-2.5 text-xs text-deny">
          {folder.error}
        </p>
      ) : workflows.length === 0 ? (
        filtering ? null : <p className="px-2.5 text-xs text-faint">No workflow files here.</p>
      ) : (
        <ul aria-labelledby={headingId} className="flex flex-col gap-px">
          {workflows.map((workflow) => (
            <WorkflowRow key={workflow.id} workflow={workflow} selected={selected === workflow.id} onNavigate={onNavigate} context={context} />
          ))}
        </ul>
      )}
    </div>
  );
}

/** The starters not added yet. Each opens the New workflow page, where its card adds it. */
function StarterGroup({ starters, onNavigate }: { starters: readonly WorkflowStarterInfo[]; onNavigate: (path: string) => void }) {
  const headingId = useId();
  return (
    <div>
      <div id={headingId} className="mb-1 px-2.5 text-xs font-medium text-faint">
        Starters
      </div>
      <ul aria-labelledby={headingId} className="flex flex-col gap-px">
        {starters.map((starter) => (
          <li key={starter.id}>
            <Link
              href={workflowNewPath()}
              onNavigate={onNavigate}
              className="flex items-center gap-2 rounded-md py-1.5 pr-2.5 pl-2.5 text-muted outline-offset-2 outline-clay hover:bg-line hover:text-ink focus-visible:outline-2"
            >
              <span aria-hidden="true" className="w-2 text-center text-faint">
                +
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="min-w-0 truncate">{starter.title}</span>
                <span className="truncate text-xs text-faint">{starter.line}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

export type WorkflowsPanelProps = {
  /** The daemon's answer, or null while it has not come. */
  list: WorkflowListResult | null;
  /** The reason the answer did not come, if it did not. */
  error?: string | null;
  /** The starters not added yet, listed under the workflows. */
  starters?: readonly WorkflowStarterInfo[];
  /** The id of the workflow in view. */
  selected: string | null;
  onNavigate: (path: string) => void;
  /** Opens a folder from disk; rejects with the daemon's reason, which the panel shows. Without it the button is not shown. */
  onOpenFolder?: (path: string) => Promise<unknown>;
  /** Takes an opened folder off the list. */
  onRemoveFolder?: (path: string) => Promise<unknown>;
  /** The runs, newest first, to mark a row whose last run failed or is running. Without them no row is marked. */
  runs?: readonly RunInfo[];
  /** The routines, to mark a scheduled row with its next time. */
  routines?: readonly RoutineInfo[];
  /** The time the marks are told from. */
  now?: number;
  /** The folder browser, given what to do with the pick. */
  folderBrowser?: (done: { onPick: (path: string) => void; onCancel: () => void }) => ReactNode;
};

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The workflows panel's body: a filter, then the workflows of this project and yours. A broken one shows its error. */
export function WorkflowsPanel({ list, error = null, starters = [], selected, onNavigate, onOpenFolder, onRemoveFolder, runs = [], routines = [], now, folderBrowser }: WorkflowsPanelProps) {
  const clock = useNow();
  const context: RowContext = { runs, routines, now: now ?? clock };
  const [filter, setFilter] = useState("");
  const [browsing, setBrowsing] = useState(false);
  const [folderError, setFolderError] = useState<string | null>(null);
  const needle = filter.trim().toLowerCase();
  const workflows = list?.workflows;
  const shown = useMemo(() => (workflows ?? []).filter((workflow) => needle === "" || (workflow.title ?? workflow.name).toLowerCase().includes(needle) || workflow.name.toLowerCase().includes(needle)), [workflows, needle]);
  const opened = list?.opened ?? [];
  const openedPaths = opened.map((folder) => folder.path).join("\n");
  const grouped = useMemo(() => {
    const own = new Set(openedPaths.split("\n"));
    return workflowGroups(shown.filter((workflow) => (workflow.project == null || !own.has(workflow.project)) && openedFolderOf(workflow, own) === null));
  }, [shown, openedPaths]);
  async function run(job: Promise<unknown>): Promise<void> {
    try {
      await job;
      setFolderError(null);
    } catch (failure) {
      setFolderError(reasonOf(failure));
    }
  }
  let note: string | null = null;
  if (list === null) note = error === null ? "Loading workflows." : "Could not load workflows.";
  else if (list.workflows.length === 0 && opened.length === 0) note = "No workflows yet.";
  else if (shown.length === 0) note = "No workflows match.";
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {onOpenFolder !== undefined && folderBrowser !== undefined && browsing ? (
        <div className="flex flex-col gap-1.5">
          <div className="rounded-lg border border-line">
            {folderBrowser({
              onPick: (path) => {
                setBrowsing(false);
                void run(onOpenFolder(path));
              },
              onCancel: () => setBrowsing(false),
            })}
          </div>
          <p className="px-0.5 text-xs text-muted">{OPEN_FOLDER_LINE}</p>
        </div>
      ) : null}
      {folderError === null ? null : (
        <p role="alert" className="px-0.5 text-xs text-deny">
          {folderError}
        </p>
      )}
      <div className="flex items-center gap-2">
      <Input
        type="text"
        aria-label="Filter workflows"
        placeholder="Filter workflows"
        autoComplete="off"
        spellCheck={false}
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && filter !== "") {
            event.preventDefault();
            setFilter("");
          }
        }}
        className="min-w-0 flex-1 py-1.5"
      />
        <Menu>
          <MenuTrigger asChild>
            <IconButton label="Add a workflow" tooltip="Add a workflow" className="shrink-0 border border-line-strong">
              <PlusIcon />
            </IconButton>
          </MenuTrigger>
          <MenuContent align="end">
            <MenuItem onSelect={() => onNavigate(workflowNewPath())}>{NEW_WORKFLOW_BUTTON.replace(/^\+ /, "")}</MenuItem>
            {onOpenFolder !== undefined && folderBrowser !== undefined ? <MenuItem onSelect={() => setBrowsing(true)}>{OPEN_FOLDER_BUTTON}</MenuItem> : null}
          </MenuContent>
        </Menu>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto pr-0.5">
        {note === null ? null : (
          <p className="px-2.5 py-2 text-sm text-muted">
            {note}
            {list !== null && list.workflows.length === 0 ? (
              <>
                {" "}
                <Link href={workflowPath()} onNavigate={onNavigate} className="text-clay-ink underline underline-offset-2 outline-offset-2 outline-clay focus-visible:outline-2">
                  See what a workflow does
                </Link>
              </>
            ) : null}
          </p>
        )}
        {opened.map((folder) => (
          <OpenedGroup
            key={folder.path}
            folder={folder}
            workflows={shown.filter((workflow) => workflow.project === folder.path || openedFolderOf(workflow, new Set([folder.path])) === folder.path)}
            filtering={needle !== ""}
            selected={selected}
            onNavigate={onNavigate}
            context={context}
            onRemove={onRemoveFolder === undefined ? undefined : (path) => void run(onRemoveFolder(path))}
          />
        ))}
        {grouped.map((group) => (
          <Group key={group.key} group={group} selected={selected} onNavigate={onNavigate} context={context} />
        ))}
        {list === null || list.workflows.length === 0 || needle !== "" || starters.length === 0 ? null : <StarterGroup starters={starters} onNavigate={onNavigate} />}
      </div>
    </div>
  );
}

/** The workflows panel on the live page. */
export function LiveWorkflowsPanel() {
  const query = useWorkflowList();
  const runList = useRunList();
  const routineList = useRoutineList();
  const route = useRoute();
  const navigate = useNavigate();
  const starters = useWorkflowStarters();
  const [folder] = useNewSessionFolder();
  const actions = usePageActions();
  const left = query.data === undefined ? [] : starterStillToAdd(starters.data?.starters ?? [], query.data.workflows, folder);
  return (
    <WorkflowsPanel
      list={query.data ?? null}
      error={query.error?.message ?? null}
      starters={left}
      selected={route.name === "workflow" ? route.id : null}
      runs={runList.data?.runs}
      routines={routineList.data?.routines}
      onNavigate={navigate}
      onOpenFolder={(path) => actions.openWorkflowFolder(path)}
      onRemoveFolder={(path) => actions.closeWorkflowFolder(path)}
      folderBrowser={({ onPick, onCancel }) => <FolderBrowser initialPath={null} autoFocus onPick={onPick} onCancel={onCancel} />}
    />
  );
}
