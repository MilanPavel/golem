import { useId, useMemo, useRef, useState } from "react";
import {
  groupHelpers,
  helperWords,
  type HelperCardSession,
  helperLabel,
  helperRowState,
  type HelperRowState,
  isRoutineSession,
  queuedWords,
  sessionState,
  type HelperSquare,
  type SessionState,
} from "@golem/view";
import type { SessionGroup } from "../../store/groups.ts";
import { cn } from "../../ui/cn.ts";
import { Code } from "../../ui/code.tsx";
import { IconButton } from "../../ui/icon-button.tsx";
import { ChevronDownIcon, ClockIcon, FolderIcon, MoreIcon } from "../../ui/icons.tsx";
import { SourceIcon } from "../../ui/source-icon.tsx";
import { Link } from "../../ui/link.tsx";
import { Input } from "../../ui/input.tsx";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../../ui/menu.tsx";
import { HelperRowCard, SQUARE, type HelperCardActions } from "./helper-row-card.tsx";
import { openHelper, useHelperOpen } from "../chat/index.ts";
import { useNavigate, usePageActions, useRoute, useSessionList } from "../../store/page-context.tsx";
import type { SessionSummary } from "../../store/session-list.ts";
import { allSessionsPath, sessionPath } from "../../store/router.ts";
import { CloseSessionDialog } from "../sessions/close-dialog.tsx";
import { claudeOf, claudeRowNote, hasClaudeSessions, type SourceFilter } from "../sessions/claude-session.ts";
import { folderName } from "../sessions/folder.ts";
import { setSessionsSource, useSessionRows, useSessionsPrefs, type SessionRows, type SessionsPrefs } from "../sessions/sessions-prefs.ts";
import { FilterChips, FilterMenuButton } from "../sessions/filter-menu.tsx";
import { activeChips, arrangeGroups, arrangeSessions, splitByGroup, type Chunk, type Section } from "../sessions/sessions-list.ts";
import type { ForkRow } from "../sessions/fork-tree.ts";
import { RenameField } from "../sessions/rename-field.tsx";
import { startGroupDraft, useGroupDraft } from "../sessions/group-state.ts";
import { DROP_OVER, GroupDraftHead, GroupSection, GroupsProvider, MoveItems, dragProps, useDropTarget, useGroupsApi, useLiveGroups, type GroupActions } from "./session-groups.tsx";
import { useSessionActions } from "../sessions/use-session-actions.ts";
import { timeAgo } from "../sessions/time-ago.ts";
import { useNow } from "../sessions/use-now.ts";

const DOT: Record<SessionState, string> = {
  idle: "border border-line-strong",
  running: "bg-clay animate-pulse",
  waiting: "bg-wait",
  // A ring in the running colour: the run is open, but its call has not started.
  queued: "border border-clay",
};

/** The row's lead: Claude's mark with its state corner for a Claude Code session, else the status square. */
function SessionLead({ session, rows }: { session: SessionSummary; rows: SessionRows }) {
  const claude = claudeOf(session);
  if (claude === null) return <SessionDot session={session} rows={rows} />;
  return (
    <span className="inline-flex w-3.5 shrink-0 justify-center">
      <SourceIcon source="claude-code" state={claude.live} />
    </span>
  );
}

function SessionDot({ session, rows }: { session: SessionSummary; rows: SessionRows }) {
  const state = sessionState(session);
  const words = queuedWords(session, "web");
  if (rows === "one") {
    // One line: an idle session has no mark; a working or waiting one has a small dot.
    return (
      <>
        {state === "idle" ? null : (
          <span className="inline-flex w-2 shrink-0 justify-center" title={words ?? undefined}>
            <span aria-hidden="true" className={cn("size-2 rounded-full", DOT[state])} />
          </span>
        )}
        <span className="sr-only">{words === null ? state : `${state}, ${words}`}</span>
      </>
    );
  }
  return (
    <span className="inline-flex w-3.5 shrink-0 justify-center" title={words ?? undefined}>
      <span aria-hidden="true" className={cn("size-2 rounded-xs", DOT[state])} />
      <span className="sr-only">{words === null ? state : `${state}, ${words}`}</span>
    </span>
  );
}

/** One small square for each helper that is not done, next to the folder. Nothing when all are done. */
function HelperSquares({ squares }: { squares: readonly HelperSquare[] }) {
  const words = helperWords(squares);
  if (words === null) return null;
  return (
    <span data-testid="helper-squares" title={words} className="flex shrink-0 items-center gap-0.5">
      <span aria-hidden="true" className="flex items-center gap-0.5">
        {squares.map((square, index) => (
          <span key={index} data-square={square} className={cn("size-1.5 rounded-xs", SQUARE[square])} />
        ))}
      </span>
      <span className="sr-only">{words}</span>
    </span>
  );
}

const INDENT =["", "pl-3", "pl-6", "pl-9"] as const;

/** What the sidebar can do to a session. Without it a row has no menu. */
export type SidebarActions = {
  rename: (sessionId: string, title: string) => Promise<void>;
  close: (sessionId: string) => Promise<void>;
};

/** A row asks to close its session; `trigger` is its menu button, for focus afterwards. */
type AskClose = (session: SessionSummary, trigger: HTMLButtonElement | null) => void;

/** What a screen reader hears for a fork; the grey tag in the folder line is what you see. */
function ForkMark({ row }: { row: ForkRow }) {
  return (
    <span className="sr-only">
      {row.parentShown ? (row.parentTitle ? `fork of ${row.parentTitle}` : "fork of an untitled session") : "fork"}
    </span>
  );
}

const HELPER_DOT: Record<HelperRowState, string> = {
  working: "bg-clay animate-pulse",
  queued: "border border-clay",
  asking: "bg-wait",
  done: "bg-allow",
};

const HELPER_STATE_WORDS: Record<HelperRowState, string> = { working: "working", queued: "queued", asking: "asks you", done: "done" };

/**
 * A helper under its lead: lighter than a chat row, a clay bar on the left, the agent type and then the
 * brief. No folder and no time of its own. Its click opens the helper.
 */
function HelperTreeRow({
  helper,
  leadId,
  leadTitle,
  level,
  selected,
  onOpen,
}: {
  helper: SessionSummary;
  leadId: string;
  leadTitle: string;
  level: number;
  selected: boolean;
  onOpen: (leadId: string, helperId: string) => void;
}) {
  const state = helperRowState(helper);
  const { agent, brief } = helperLabel(helper);
  const words = HELPER_STATE_WORDS[state];
  return (
    <li aria-level={level} data-helper-row={state} className="ml-4">
      <Link
        href={sessionPath(leadId)}
        onNavigate={() => onOpen(leadId, helper.session_id)}
        aria-current={selected ? "true" : undefined}
        title={brief === "" ? undefined : brief}
        className={cn(
          "flex items-center gap-2 rounded-md border-l-2 border-clay py-1 pr-2 pl-2.5 text-xs text-muted outline-offset-2 outline-clay hover:bg-line hover:text-ink focus-visible:outline-2",
          selected && "bg-surface text-ink ring-1 ring-line ring-inset",
        )}
      >
        <span aria-hidden="true" data-square={state} className={cn("size-2 shrink-0 rounded-xs", HELPER_DOT[state])} />
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium text-ink">{agent}</span>
          {brief === "" ? null : ` · ${brief}`}
        </span>
        <span className="shrink-0 text-faint">{words}</span>
        <span className="sr-only">{`helper of ${leadTitle}`}</span>
      </Link>
    </li>
  );
}

function SessionRow({
  row,
  squares,
  helpers,
  cardActions,
  selected,
  now,
  rows,
  onNavigate,
  onRename,
  onAskClose,
}: {
  row: ForkRow;
  rows: SessionRows;
  squares: readonly HelperSquare[];
  /** The summaries of its helpers that are not done, for the card. */
  helpers: readonly HelperCardSession[];
  cardActions?: HelperCardActions;
  selected: boolean;
  now: number;
  onNavigate: (path: string) => void;
  onRename?: (sessionId: string, title: string) => Promise<void>;
  onAskClose?: AskClose;
}) {
  const { session } = row;
  const href = sessionPath(session.session_id);
  const [renaming, setRenaming] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const chose = useRef(false);
  const afterClose = useRef<(() => void) | null>(null);
  const name = session.title ?? "Untitled";
  const hasMenu = onRename !== undefined && onAskClose !== undefined;
  const movable = useGroupsApi() !== null;
  const routine = isRoutineSession(session);
  const claude = claudeOf(session);
  const liveNote = claude === null ? null : claudeRowNote(claude.live);
  const item = (
    <li
      aria-level={row.depth + 1}
      className={cn("group relative", INDENT[row.indent])}
      {...(movable ? dragProps(session.session_id) : {})}
      onContextMenu={
        hasMenu && !renaming
          ? (event) => {
              event.preventDefault();
              setMenuOpen(true);
            }
          : undefined
      }
    >
      {renaming && onRename ? (
        <div className="flex items-center gap-2 px-2.5 py-1">
          <SessionLead session={session} rows={rows} />
          <RenameField
            initial={session.title ?? ""}
            label={`Rename ${name}`}
            onSave={(title) => onRename(session.session_id, title)}
            onEnd={(how) => {
              setRenaming(false);
              if (how !== "blur") requestAnimationFrame(() => trigger.current?.focus());
            }}
          />
        </div>
      ) : (
        <Link
          href={href}
          onNavigate={onNavigate}
          aria-current={selected ? "page" : undefined}
          title={rows === "one" ? [name, session.cwd ? folderName(session.cwd) : null].filter(Boolean).join(" · ") : undefined}
          className={cn(
            "flex items-center gap-2 rounded-md pr-2 pl-2.5 text-muted outline-offset-2 outline-clay hover:bg-line hover:text-ink focus-visible:outline-2",
            rows === "one" ? "py-1" : "py-1.5",
            selected && "bg-surface text-ink ring-1 ring-line ring-inset",
          )}
        >
          <SessionLead session={session} rows={rows} />
          {row.forked ? <ForkMark row={row} /> : null}
          {rows === "one" ? (
            <>
              <span className="flex min-w-0 flex-1 items-center gap-1.5">
                <span className={cn("min-w-0 truncate text-row", !session.title && "text-faint")}>{name}</span>
                {routine ? (
                  <>
                    <ClockIcon className="size-3 shrink-0 text-faint" />
                    <span className="sr-only">started by a routine</span>
                  </>
                ) : null}
                {row.forked ? (
                  <span aria-hidden="true" data-testid="fork-tag" className="shrink-0 rounded-xs border border-line-strong px-1 text-xs text-faint">
                    fork
                  </span>
                ) : null}
                {liveNote === null ? null : (
                  <span className={cn("shrink-0 text-row-meta", claude?.live === "waiting" ? "text-wait" : "text-faint")}>{`· ${liveNote}`}</span>
                )}
                <HelperSquares squares={squares} />
              </span>
              <time
                dateTime={session.updated_at}
                className={cn("shrink-0 text-row-meta text-faint", hasMenu && "group-focus-within:invisible group-hover:invisible")}
              >
                {timeAgo(session.updated_at, now)}
              </time>
            </>
          ) : (
            <span className="flex min-w-0 flex-1 flex-col">
              <span className={cn("flex min-w-0 items-center gap-1.5", hasMenu && "pr-6")}>
                <span className={cn("min-w-0 truncate text-row", !session.title && "text-faint")}>{name}</span>
                {routine ? (
                  <>
                    <ClockIcon className="size-3 shrink-0 text-faint" />
                    <span className="sr-only">started by a routine</span>
                  </>
                ) : null}
                {row.forked ? (
                  <span aria-hidden="true" data-testid="fork-tag" className="shrink-0 rounded-xs border border-line-strong px-1 text-xs text-faint">
                    fork
                  </span>
                ) : null}
              </span>
              <span className="flex items-center gap-2">
                {session.cwd ? (
                  <span title={session.cwd} className="flex min-w-0 items-center gap-1 text-row-meta text-faint">
                    <FolderIcon className="size-3 shrink-0 text-faint" aria-hidden="true" />
                    <Code tone="muted" className="truncate">{folderName(session.cwd)}</Code>
                  </span>
                ) : null}
                {liveNote === null ? null : (
                  <span className={cn("shrink-0 text-row-meta", claude?.live === "waiting" ? "text-wait" : "text-faint")}>{`· ${liveNote}`}</span>
                )}
                <HelperSquares squares={squares} />
                <time dateTime={session.updated_at} className="ml-auto shrink-0 text-row-meta text-faint">
                  {timeAgo(session.updated_at, now)}
                </time>
              </span>
            </span>
          )}
        </Link>
      )}
      {renaming || !hasMenu ? null : (
        // The menu button sits at the right end of the title line, outside the link. The title
        // keeps its width free (pr-6), so nothing moves when the button shows.
        <span className={cn("absolute right-1.5", rows === "one" ? "top-1/2 -translate-y-1/2" : "top-1")}>
          <Menu open={menuOpen} onOpenChange={setMenuOpen}>
            <MenuTrigger asChild>
              <IconButton
                ref={trigger}
                label={`Actions for ${name}`}
                tooltip="More actions"
                className={cn("size-6 opacity-0 hover:bg-line-strong group-focus-within:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100")}
              >
                <MoreIcon />
              </IconButton>
            </MenuTrigger>
            <MenuContent
              onCloseAutoFocus={(event) => {
                // The next thing takes focus: the rename field, or the confirm dialog.
                if (chose.current) {
                  chose.current = false;
                  event.preventDefault();
                  afterClose.current?.();
                  afterClose.current = null;
                }
              }}
            >
              {claude === null ? (
                <MenuItem
                  onSelect={() => {
                    chose.current = true;
                    setRenaming(true);
                  }}
                >
                  Rename
                </MenuItem>
              ) : null}
              <MoveItems
                session={session}
                onNewGroup={() => {
                  chose.current = true;
                  afterClose.current = () => startGroupDraft(session.session_id);
                }}
              />
              <MenuItem
                onSelect={() => {
                  chose.current = true;
                  onAskClose(session, trigger.current);
                }}
              >
                Close
              </MenuItem>
            </MenuContent>
          </Menu>
        </span>
      )}
    </li>
  );
  return (
    <HelperRowCard helpers={helpers} leadId={session.session_id} title={name} now={now} actions={cardActions}>
      {item}
    </HelperRowCard>
  );
}

/** One head and its rows. With no label the list hangs under the Recents head (`labelledBy`). */
function SessionSection({
  label,
  labelledBy,
  chunks,
  squares,
  helpers,
  nested,
  cardActions,
  selectedId,
  openHelperId,
  now,
  rows,
  onNavigate,
  onRename,
  onAskClose,
}: {
  rows: SessionRows;
  label: string | null;
  labelledBy: string;
  chunks: Chunk[];
  squares: ReadonlyMap<string, readonly HelperSquare[]>;
  helpers: ReadonlyMap<string, readonly HelperCardSession[]>;
  /** The helpers shown as rows under a lead. Such a lead shows no squares and no card. */
  nested: ReadonlyMap<string, readonly SessionSummary[]>;
  openHelperId: string | null;
  cardActions?: HelperCardActions;
  selectedId: string | null;
  now: number;
  onNavigate: (path: string) => void;
  onRename?: (sessionId: string, title: string) => Promise<void>;
  onAskClose?: AskClose;
}) {
  const headingId = useId();
  return (
    <div>
      {label === null ? null : (
        <div id={headingId} className="mb-1 px-2.5 text-xs font-medium text-faint">
          {label}
        </div>
      )}
      <ul aria-labelledby={label === null ? labelledBy : headingId} className="flex flex-col gap-px">
        {chunks.flatMap((chunk) =>
          chunk.rows.flatMap((row) => {
            const id = row.session.session_id;
            const under = nested.get(id) ?? [];
            const open = (leadId: string, helperId: string) => (cardActions ? cardActions.open(leadId, helperId) : onNavigate(sessionPath(leadId)));
            return [
              <SessionRow
                key={id}
                row={row}
                squares={under.length > 0 ? [] : (squares.get(id) ?? [])}
                helpers={under.length > 0 ? [] : (helpers.get(id) ?? [])}
                cardActions={cardActions}
                selected={id === selectedId && openHelperId === null}
                now={now}
                rows={rows}
                onNavigate={onNavigate}
                onRename={onRename}
                onAskClose={onAskClose}
              />,
              ...under.map((helper) => (
                <HelperTreeRow
                  key={helper.session_id}
                  helper={helper}
                  leadId={id}
                  leadTitle={row.session.title ?? "Untitled"}
                  level={row.depth + 2}
                  selected={helper.session_id === openHelperId}
                  onOpen={open}
                />
              )),
            ];
          }),
        )}
      </ul>
    </div>
  );
}

/** The Recents head. A row dropped on it leaves its group. */
function RecentsHead({ id, folded, onToggle }: { id: string; folded: boolean; onToggle: () => void }) {
  const drop = useDropTarget(null);
  return (
    <div {...drop.props} data-recents-head="" data-drop={drop.over ? "" : undefined} className={cn("rounded-sm", drop.over && DROP_OVER)}>
      <button
        type="button"
        id={id}
        aria-expanded={!folded}
        onClick={onToggle}
        className="flex w-full items-center gap-1 rounded-sm px-2.5 text-left text-xs font-medium text-faint outline-offset-2 outline-clay hover:text-ink focus-visible:outline-2"
      >
        Recents
        <ChevronDownIcon className={cn("size-3 transition-transform", folded && "-rotate-90")} aria-hidden="true" />
      </button>
    </div>
  );
}

export type SessionsPanelProps = {
  sessions: readonly SessionSummary[];
  /** The session in view, if any. */
  selectedId: string | null;
  /** The helper the chat shows in its panel, if any. Its lead has its helpers as rows. */
  openHelperId?: string | null;
  now: number;
  onNavigate: (path: string) => void;
  /** Rename and close from each row's menu. Without it the rows have no menu. */
  actions?: SidebarActions;
  /** Open, Stop and the answer buttons of the helper card. Without it a lead shows its squares and no card. */
  helperActions?: HelperCardActions;
  /** Fix the row shape and the source instead of reading the stored choices (the gallery shows both side by side). */
  rows?: SessionRows;
  prefs?: Partial<SessionsPrefs>;
  /** The person's groups, in order, and what to do with them. Without both the panel shows no group controls (an older daemon). */
  groups?: readonly SessionGroup[];
  groupActions?: GroupActions;
};

/** The sessions panel's body: a filter with its menu and chips, then Recents, closed sessions left out. */
export function SessionsPanel({ sessions, selectedId, openHelperId = null, now, onNavigate, actions, helperActions, rows: fixedRows, prefs: fixedPrefs, groups, groupActions }: SessionsPanelProps) {
  const [closing, setClosing] = useState<SessionSummary | null>(null);
  const [filter, setFilter] = useState("");
  const [folded, setFolded] = useState(false);
  const recentsId = useId();
  const storedPrefs = useSessionsPrefs();
  const storedRows = useSessionRows();
  const prefs: SessionsPrefs = { ...storedPrefs, ...fixedPrefs };
  const source = prefs.source;
  const rows = fixedRows ?? storedRows;
  // Where focus goes when the dialog shuts: the row's menu button, or the list once the row is gone.
  const closeTrigger = useRef<HTMLButtonElement | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const askClose: AskClose = (session, trigger) => {
    closeTrigger.current = trigger;
    setClosing(session);
  };
  const open = useMemo(() => sessions.filter((session) => session.status !== "closed"), [sessions]);
  // The source button is there only while Claude Code sessions are; without any, the source filter is off too.
  const anyClaude = useMemo(() => hasClaudeSessions(open), [open]);
  const from: SourceFilter = anyClaude ? source : "all";
  const canGroup = groups !== undefined && groupActions !== undefined;
  const groupList = useMemo(() => (canGroup ? groups : []), [canGroup, groups]);
  // A Claude Code session in a group shows there, so Recents hides only the ones outside every group.
  const hidden = useMemo(
    () => (from === "golem" ? splitByGroup(open, groupList).ungrouped.filter((session) => claudeOf(session) !== null).length : 0),
    [open, from, groupList],
  );
  // A helper is not a row of its own (ADR-059), and the filter reads the lead rows only.
  // The lead in view, or the lead of the helper in view, shows its helpers as rows.
  const grouped = useMemo(() => groupHelpers(open, { openId: openHelperId ?? selectedId }), [open, openHelperId, selectedId]);
  const split = useMemo(() => splitByGroup(grouped.rows, groupList), [grouped, groupList]);
  const { sections, total, shown } = useMemo(
    () => arrangeSessions(split.ungrouped, { ...prefs, source: from, needle: filter, expanded: false }, now),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `prefs` is rebuilt each render; its parts are listed.
    [split, prefs.activity, prefs.status, prefs.groupBy, prefs.sortBy, prefs.recents, from, filter, now],
  );
  const blocks = useMemo(
    () => arrangeGroups(split.inGroup, groupList, { activity: prefs.activity, status: prefs.status, sortBy: prefs.sortBy, needle: filter }, now),
    [split, groupList, prefs.activity, prefs.status, prefs.sortBy, filter, now],
  );
  const draft = useGroupDraft();
  const sectionProps = {
    squares: grouped.squares,
    helpers: grouped.helpers,
    nested: grouped.nested,
    openHelperId,
    cardActions: helperActions,
    selectedId,
    now,
    rows,
    onNavigate,
    onRename: actions?.rename,
    onAskClose: actions ? askClose : undefined,
  };
  const changed = activeChips(prefs, anyClaude).length > 0;
  const panel = (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="relative flex items-center gap-1">
        <Input
          type="text"
          aria-label="Filter sessions"
          placeholder="Filter sessions"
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
          className="py-1.5 pr-14"
        />
        <FilterMenuButton prefs={prefs} anyClaude={anyClaude} changed={changed} canGroup={canGroup} />
      </div>
      <FilterChips prefs={prefs} anyClaude={anyClaude} />
      <div ref={list} tabIndex={-1} className="relative flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto pr-0.5 outline-none">
        {canGroup && (blocks.length > 0 || draft !== null) ? (
          <div className="flex flex-col gap-3.5">
            <GroupDraftHead />
            {blocks.map((block) => (
              <GroupSection key={block.group.id} group={block.group} count={block.shown} empty={block.all === 0}>
                {(headId) => <SessionSection label={null} labelledBy={headId} chunks={block.chunks} {...sectionProps} />}
              </GroupSection>
            ))}
          </div>
        ) : null}
        {sections.length === 0 && !canGroup ? (
          <p className="px-2.5 py-2 text-sm text-muted">{open.length === 0 ? "No sessions yet." : "No sessions match."}</p>
        ) : (
          <div className="flex flex-col gap-1.5">
            <RecentsHead id={recentsId} folded={folded} onToggle={() => setFolded(!folded)} />
            {folded ? null : sections.length === 0 ? (
              <p className="px-2.5 py-1 text-sm text-muted">
                {open.length === 0 ? "No sessions yet." : split.ungrouped.length === 0 && filter === "" ? "Everything is in a group." : "No sessions match."}
              </p>
            ) : (
              <>
                <div className="flex flex-col gap-3.5">
                  {sections.map((section: Section) => (
                    <SessionSection key={section.key} label={section.label} labelledBy={recentsId} chunks={section.chunks} {...sectionProps} />
                  ))}
                </div>
                {total > shown ? (
                  <Link
                    href={allSessionsPath()}
                    onNavigate={onNavigate}
                    className="flex items-center gap-1 rounded-sm px-2.5 py-1 text-left text-row-meta text-muted outline-offset-2 outline-clay hover:text-ink focus-visible:outline-2"
                  >
                    View all
                    <span className="text-faint">{`· ${total}`}</span>
                  </Link>
                ) : null}
              </>
            )}
          </div>
        )}
        {hidden > 0 ? (
          <p className="px-2.5 text-meta text-faint">
            {`${hidden} Claude Code ${hidden === 1 ? "session" : "sessions"} hidden `}
            <button
              type="button"
              onClick={() => setSessionsSource("all")}
              className="rounded-xs text-muted underline underline-offset-2 outline-offset-2 outline-clay hover:text-ink focus-visible:outline-2"
            >
              Show
            </button>
          </p>
        ) : null}
        {actions ? (
          <CloseSessionDialog
            open={closing !== null}
            onOpenChange={(isOpen) => {
              if (!isOpen) setClosing(null);
            }}
            onConfirm={() => (closing ? actions.close(closing.session_id) : Promise.resolve())}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              const trigger = closeTrigger.current;
              closeTrigger.current = null;
              (trigger?.isConnected ? trigger : list.current)?.focus();
            }}
          />
        ) : null}
      </div>
    </div>
  );
  return (
    <GroupsProvider groups={groups} actions={groupActions}>
      {panel}
    </GroupsProvider>
  );
}

/** The sessions panel on the live page. It refreshes its "2m" labels once a minute. */
export function LiveSessionsPanel() {
  const sessions = useSessionList();
  const route = useRoute();
  const navigate = useNavigate();
  const now = useNow();
  const { rename, close } = useSessionActions();
  const actions = useMemo(() => ({ rename, close }), [rename, close]);
  const page = usePageActions();
  const live = useLiveGroups();
  const openHelperId = useHelperOpen()?.helperId ?? null;
  const helperActions = useMemo<HelperCardActions>(
    () => ({
      open(leadId, helperId) {
        // The chat that shows keeps a helper opened for it (see `closeHelperOf`), so open first.
        openHelper({ helperId, leadId });
        navigate(sessionPath(leadId));
      },
      stop: (helperId) => page.stopHelper(helperId),
      answer: (helperId, callId, choice) => page.respond(helperId, callId, choice),
    }),
    [page, navigate],
  );
  return (
    <SessionsPanel
      sessions={sessions}
      selectedId={route.name === "session" ? route.id : null}
      openHelperId={openHelperId}
      now={now}
      onNavigate={navigate}
      actions={actions}
      helperActions={helperActions}
      groups={live.groups}
      groupActions={live.actions}
    />
  );
}
