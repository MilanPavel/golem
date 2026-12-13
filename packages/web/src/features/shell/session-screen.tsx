import { forkPoint, LOCAL_ONLY_HINT, localOnlyLabel, type TodoItem } from "@golem/view";
import { INSPECTOR_ID, InspectorPanel } from "../trace/index.ts";
import { useEffect, useMemo, useRef, type ReactNode, type Ref } from "react";
import { Badge } from "../../ui/badge.tsx";
import { cn } from "../../ui/cn.ts";
import { HEADER_ROW } from "../../ui/header-row.ts";
import { Button } from "../../ui/button.tsx";
import { InspectIcon, LockIcon, PanelIcon } from "../../ui/icons.tsx";
import { SourceIcon } from "../../ui/source-icon.tsx";
import { PixelGolem } from "../../ui/pixel-golem.tsx";
import { useChangedFiles, useGroups, useNavigate, useRememberOpenedFolder, useRoute, useSession, useSessionList } from "../../store/page-context.tsx";
import { inspectPath, sessionPath } from "../../store/router.ts";
import { hasMod, modShortcut } from "../../ui/platform.ts";
import type { SessionModel, SessionView } from "../../store/session-store.ts";
import { closeHelperNotOf, closeHelperOf, Transcript, useHelperOpen } from "../chat/index.ts";
import { ClaudeDock, SessionDock } from "../composer/index.ts";
import { NewSessionModelChip } from "./model-chip-new.tsx";
import { TodoList, useDrawerOpen } from "../drawer/index.ts";
import { ChangesTab, checksBadge, ChecksTab, FilesTab, hasSteps, StepsTab, Workbench, WORKBENCH_ID, type WorkbenchTab } from "../workbench/index.ts";
import { closeModelDialog, ModelDialog, useModelDialogOpen } from "../models/index.ts";
import { claudeOf, HelperPanel, useSessionActions } from "../sessions/index.ts";
import { useRememberSettingsContext } from "../settings/index.ts";
import { MenuBar, MenuButton } from "../sidebar/index.ts";
import { LiveRunBanner } from "../runs/index.ts";
import { SessionTitle } from "./session-title.tsx";

type Header = Pick<SessionView, "title" | "cwd" | "model" | "status">;

function sameHeader(a: Header, b: Header): boolean {
  return a.title === b.title && a.cwd === b.cwd && a.model === b.model && a.status === b.status;
}

const selectTodos = (view: SessionView) => view.chat.todos;

const selectChecksMark = (view: SessionView) => checksBadge(view.chat.checks, view.chat.busy ? view.chat.runId : null);

const selectHasSteps = (view: SessionView) => hasSteps(view.chat);
const selectForkPoint = (view: SessionView) => forkPoint(view.chat.messages);

const selectHeader = (view: SessionView): Header => ({
  title: view.title,
  cwd: view.cwd,
  model: view.model,
  status: view.status,
});

/** The transcript: it is the scrolling column. */
export function TranscriptSlot({ id }: { id: string }) {
  return <Transcript id={id} />;
}

/** The meter, the composer, and the key hints. */
export function DockSlot({ id }: { id: string }) {
  const claude = claudeOf(useSessionList().find((session) => session.session_id === id));
  return claude === null ? <SessionDock key={id} sessionId={id} /> : <ClaudeDock key={id} sessionId={id} golemModel={<NewSessionModelChip />} />;
}

/** The one model dialog of the session. The model chip and `/model` open it; it closes with the session. */
function SessionModelDialog({ sessionId, model }: { sessionId: string; model: SessionModel | null }) {
  const open = useModelDialogOpen(sessionId);
  // The store is cleared before the dialog reports its close, so remember where focus goes back to.
  const returnTo = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (open !== null) returnTo.current = open.returnTo;
  }, [open]);
  useEffect(() => closeModelDialog, [sessionId]);
  return (
    <ModelDialog
      sessionId={sessionId}
      session={model === null ? null : { profile: model.profile, name: model.name }}
      open={open !== null}
      initial={open?.initial}
      onOpenChange={(next) => {
        if (!next) closeModelDialog();
      }}
      onCloseAutoFocus={(event) => {
        // The dialog has no trigger of its own, so focus goes back by hand: to the model chip, or to
        // the composer that ran the command.
        event.preventDefault();
        returnTo.current?.focus();
      }}
    />
  );
}

export function TopBar({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <header className={cn(HEADER_ROW, "gap-2.5 px-4")}>
      <MenuButton />
      {title}
      <div className="flex-1" />
      <div className="flex min-w-0 gap-1.5">{children}</div>
    </header>
  );
}

/** The calm screen for a session the daemon no longer has. */
export function GoneScreen() {
  const navigate = useNavigate();
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <MenuBar />
      <div data-screen="gone" className="grid min-h-0 flex-1 place-items-center overflow-y-auto p-5">
        <div className="flex max-w-lg flex-col items-center gap-4 text-center">
          <PixelGolem state="offline" size="lg" />
          <h1 className="font-prose text-2xl font-normal tracking-tight text-balance">This session is gone</h1>
          <p className="text-pretty text-muted">The daemon no longer has it. It may have been closed.</p>
          <Button onClick={() => navigate("/")}>Back to start</Button>
        </div>
      </div>
    </div>
  );
}

/** The top bar's switch for the drawer; closed, it shows how far the todos are. */
function DrawerToggle({
  open,
  todos,
  onToggle,
  ref,
}: {
  open: boolean;
  todos: readonly TodoItem[];
  onToggle: () => void;
  ref?: Ref<HTMLButtonElement>;
}) {
  const done = todos.filter((todo) => todo.status === "done").length;
  const count = !open && todos.length > 0 ? `${done}/${todos.length}` : null;
  return (
    <Button
      kind="ghost"
      size="sm"
      aria-label={open ? "Hide details" : "Show details"}
      aria-expanded={open}
      aria-controls={WORKBENCH_ID}
      title={count === null ? undefined : `${done} of ${todos.length} todos done`}
      onClick={onToggle}
      ref={ref}
      className="h-8 min-w-8 rounded-sm px-2"
    >
      <PanelIcon />
      {count === null ? null : (
        <span aria-hidden="true" className="text-meta text-muted">
          {count}
        </span>
      )}
    </Button>
  );
}

/** The top bar's switch for the trace inspector beside the chat. */
function InspectToggle({ open, onToggle, ref }: { open: boolean; onToggle: () => void; ref?: Ref<HTMLButtonElement> }) {
  return (
    <Button
      kind="ghost"
      size="sm"
      aria-label="Inspect"
      aria-pressed={open}
      aria-controls={open ? INSPECTOR_ID : undefined}
      title={`Inspect (${modShortcut(".")})`}
      onClick={onToggle}
      ref={ref}
      className="h-8 min-w-8 rounded-sm px-2"
    >
      <InspectIcon />
    </Button>
  );
}

/**
 * The chrome both views of a session share: the top bar with the title, the local-only badge, the
 * inspect and drawer toggles, the model dialog, and the drawer. The view goes in the column
 * below the top bar. A session the daemon no longer has shows the gone screen instead.
 */
export function SessionFrame({ id, children }: { id: string; children: ReactNode }) {
  const header = useSession(id, selectHeader, sameHeader);
  const summary = useSessionList().find((session) => session.session_id === id);
  const claude = claudeOf(summary);
  const groupName = useGroups().groups.find((group) => group.id === summary?.group_id)?.name ?? null;
  const isClaude = claude !== null;
  const remember = useRememberOpenedFolder();
  const todos = useSession(id, selectTodos);
  const [drawerOpen, setDrawerOpen] = useDrawerOpen();
  const changed = useChangedFiles(id).files;
  const checksMark = useSession(id, selectChecksMark);
  const hasBatches = useSession(id, selectHasSteps);
  const hasFolder = typeof summary?.cwd === "string" || (summary === undefined && typeof header.cwd === "string");
  const tabs = useMemo<readonly WorkbenchTab[]>(
    () => [
      ...(hasFolder
        ? [
            {
              id: "changes",
              label: "Changes",
              ...(changed !== null && changed.length > 0 ? { badge: String(changed.length) } : {}),
              render: () => (
                <>
                  {!isClaude ? null : (
                    <p className="mb-3 flex items-start gap-2 text-xs text-muted">
                      <SourceIcon source="claude-code" className="mt-0.5" />
                      <span>From Claude Code&apos;s edits in the transcript. Undo stays in Claude Code.</span>
                    </p>
                  )}
                  <ChangesTab sessionId={id} />
                </>
              ),
            },
            { id: "files", label: "Files", render: () => <FilesTab sessionId={id} /> },
            {
              id: "checks",
              label: "Checks",
              ...(checksMark === undefined ? {} : { badge: checksMark }),
              render: () => <ChecksTab sessionId={id} />,
            },
          ]
        : []),
      ...(hasBatches ? [{ id: "steps", label: "Steps", render: () => <StepsTab sessionId={id} /> }] : []),
      {
        id: "todos",
        label: "Todos",
        ...(todos.length > 0 ? { badge: `${todos.filter((todo) => todo.status === "done").length}/${todos.length}` } : {}),
        render: () => <TodoList todos={todos} />,
      },
    ],
    [todos, hasFolder, changed, checksMark, id, hasBatches, isClaude],
  );
  const helperOpen = useHelperOpen();
  // A helper panel belongs to the chat that opened it: it closes when the chat does.
  // One opened from the sidebar for this chat stays.
  useEffect(() => {
    closeHelperNotOf(id);
    return () => {
      closeHelperOf(id);
    };
  }, [id]);
  const toggle = useRef<HTMLButtonElement>(null);
  const inspectToggle = useRef<HTMLButtonElement>(null);
  const route = useRoute();
  const navigate = useNavigate();
  // Claude Code sessions have no golem trace, so they get no inspector.
  const inspect = route.name === "session" && !isClaude ? route.inspect : null;
  const atMessage = useSession(id, selectForkPoint);
  const session = useSessionActions();
  const titleActions = useMemo(
    () => ({
      rename: (next: string) => session.rename(id, next),
      fork: () => (atMessage === null ? Promise.reject(new Error("Nothing to fork yet.")) : session.fork(id, atMessage)),
      close: () => session.close(id),
    }),
    [session, id, atMessage],
  );

  const title = header.title ?? summary?.title ?? null;
  const cwd = summary ? (summary.cwd ?? null) : header.status === "ready" ? header.cwd : undefined;
  const model: SessionModel | null =
    header.model ?? (summary ? { profile: summary.model_profile, provider: null, name: null } : null);

  useEffect(() => {
    if (cwd !== undefined) {
      remember(cwd);
    }
  }, [cwd, remember]);
  useRememberSettingsContext(id, cwd);

  // ⌘. (Ctrl+. elsewhere) toggles the inspector from anywhere on the chat.
  const inspecting = inspect !== null;
  useEffect(() => {
    if (route.name !== "session" || isClaude) return;
    function onKeyDown(event: KeyboardEvent): void {
      if (event.defaultPrevented || event.isComposing || event.repeat) return;
      if (event.key !== "." || !hasMod(event) || event.shiftKey || event.altKey) return;
      event.preventDefault();
      navigate(inspecting ? sessionPath(id) : inspectPath(id), { replace: true });
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [route.name, inspecting, id, navigate, isClaude]);

  if (header.status === "gone") {
    return <GoneScreen />;
  }
  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <TopBar
          title={
            <>
              <SessionTitle title={title || null} canFork={atMessage !== null} readOnly={claude !== null} actions={titleActions} />
              {groupName === null ? null : (
                <span data-testid="group-pill" title="The group this session is in" className="inline-flex shrink-0 items-center rounded-full bg-line px-2 py-px text-row-meta text-muted">
                  {groupName}
                </span>
              )}
              {!isClaude ? null : (
                <Badge title="This session belongs to Claude Code. golem only shows it.">
                  <SourceIcon source="claude-code" />
                  Claude Code
                </Badge>
              )}
            </>
          }
        >
          {localOnlyLabel(summary) === "" ? null : (
            <Badge title={LOCAL_ONLY_HINT}>
              <LockIcon className="size-3" />
              {localOnlyLabel(summary)}
            </Badge>
          )}
          {route.name === "session" && !isClaude ? (
            <InspectToggle
              ref={inspectToggle}
              open={inspecting}
              onToggle={() => navigate(inspecting ? sessionPath(id) : inspectPath(id), { replace: true })}
            />
          ) : null}
          <DrawerToggle ref={toggle} open={drawerOpen} todos={todos} onToggle={() => setDrawerOpen(!drawerOpen)} />
        </TopBar>
        <LiveRunBanner sessionId={id} />
        {children}
      </div>
      {inspect === null ? null : (
        <InspectorPanel
          id={id}
          span={inspect.span}
          onClose={() => {
            // The panel goes away with its close button, so focus goes back to the toggle.
            navigate(sessionPath(id), { replace: true });
            inspectToggle.current?.focus();
          }}
        />
      )}
      <SessionModelDialog sessionId={id} model={model} />
      {helperOpen !== null ? (
        <HelperPanel leadId={id} open={helperOpen} />
      ) : drawerOpen ? (
        <Workbench
          tabs={tabs}
          onClose={() => {
            // The drawer's own button goes away with it, so focus goes back to the toggle.
            setDrawerOpen(false);
            toggle.current?.focus();
          }}
        />
      ) : null}
    </div>
  );
}

/** The chat view's part of the column: the transcript and the dock. */
export function ChatView({ id }: { id: string }) {
  return (
    <>
      <TranscriptSlot id={id} />
      <div className="mx-auto w-full max-w-column px-5 pb-4">
        <DockSlot id={id} />
      </div>
    </>
  );
}

/** The chat view in the session's frame. */
export function SessionScreen({ id }: { id: string }) {
  return (
    <SessionFrame id={id}>
      <ChatView id={id} />
    </SessionFrame>
  );
}
