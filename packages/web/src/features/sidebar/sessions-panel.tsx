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
import { cn } from "../../ui/cn.ts";
import { Code } from "../../ui/code.tsx";
import { IconButton } from "../../ui/icon-button.tsx";
import { ChevronDownIcon, ChevronRightIcon, ClockIcon, CloseIcon, FilterIcon, FolderIcon, MoreIcon } from "../../ui/icons.tsx";
import { SourceIcon } from "../../ui/source-icon.tsx";
import { ProviderIcon } from "../../ui/provider-icons.tsx";
import { Link } from "../../ui/link.tsx";
import { Input } from "../../ui/input.tsx";
import { Menu, MenuContent, MenuItem, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger, MenuTrigger } from "../../ui/menu.tsx";
import { HelperRowCard, SQUARE, type HelperCardActions } from "./helper-row-card.tsx";
import { openHelper, useHelperOpen } from "../chat/index.ts";
import { useNavigate, usePageActions, useRoute, useSessionList } from "../../store/page-context.tsx";
import type { SessionSummary } from "../../store/session-list.ts";
import { sessionPath } from "../../store/router.ts";
import { CloseSessionDialog } from "../sessions/close-dialog.tsx";
import { claudeOf, claudeRowNote, hasClaudeSessions, type SourceFilter } from "../sessions/claude-session.ts";
import { folderName } from "../sessions/folder.ts";
import {
  ACTIVITIES,
  GROUP_BYS,
  RECENTS_COUNTS,
  SORT_BYS,
  STATUSES,
  resetSessionsPref,
  setSessionsActivity,
  setSessionsGroupBy,
  setSessionsRecents,
  setSessionsSortBy,
  setSessionsSource,
  setSessionsStatus,
  useSessionRows,
  useSessionsPrefs,
  type ActivityFilter,
  type GroupBy,
  type RecentsCount,
  type SessionRows,
  type SessionsPrefs,
  type SortBy,
  type StatusFilter,
} from "../sessions/sessions-prefs.ts";
import { activeChips, arrangeSessions, type Chunk, type Section } from "../sessions/sessions-list.ts";
import type { ForkRow } from "../sessions/fork-tree.ts";
import { RenameField } from "../sessions/rename-field.tsx";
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
  const name = session.title ?? "Untitled";
  const hasMenu = onRename !== undefined && onAskClose !== undefined;
  const routine = isRoutineSession(session);
  const claude = claudeOf(session);
  const liveNote = claude === null ? null : claudeRowNote(claude.live);
  const item = (
    <li
      aria-level={row.depth + 1}
      className={cn("group relative", INDENT[row.indent])}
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

const SOURCE_WORDS: Record<SourceFilter, string> = { all: "Everywhere", golem: "golem", "claude-code": "Claude Code" };
const ACTIVITY_WORDS: Record<ActivityFilter, string> = { "1d": "1d", "3d": "3d", "7d": "7d", "30d": "30d", all: "All" };
const STATUS_WORDS: Record<StatusFilter, string> = { all: "All", working: "Working", waiting: "Waiting for you" };
const GROUP_WORDS: Record<GroupBy, string> = { none: "None", time: "Time", folder: "Folder" };
const SORT_WORDS: Record<SortBy, string> = { activity: "Last activity", name: "Name" };
const RECENTS_WORDS: Record<RecentsCount, string> = { "5": "5", "8": "8", "10": "10", "20": "20", all: "All" };

/** A row of the filter menu that opens a submenu of radio choices; it shows the choice that holds. */
function FilterSub<T extends string>({
  label,
  value,
  words,
  values,
  onChange,
}: {
  label: string;
  value: T;
  words: Record<T, string>;
  values: readonly T[];
  onChange: (value: T) => void;
}) {
  return (
    <MenuSub>
      <MenuSubTrigger>
        <span className="flex-1">{label}</span>
        <span className="text-faint">{words[value]}</span>
        <ChevronRightIcon className="size-3 text-faint" aria-hidden="true" />
      </MenuSubTrigger>
      <MenuSubContent>
        <MenuRadioGroup value={value} onValueChange={(next) => onChange(next as T)} aria-label={label}>
          {values.map((item) => (
            <MenuRadioItem key={item} value={item}>
              {item === "claude-code" ? (
                <span className="flex items-center gap-1.5">
                  <ProviderIcon provider="claude" width={14} height={14} className="text-claude" />
                  {words[item]}
                </span>
              ) : (
                words[item]
              )}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuSubContent>
    </MenuSub>
  );
}

const SOURCES: readonly SourceFilter[] = ["golem", "claude-code", "all"];

/** Inside the filter field: one menu for the source, the time, the status, the groups and the order. A dot shows when a choice is not the default. */
function FilterMenuButton({ prefs, anyClaude, changed }: { prefs: SessionsPrefs; anyClaude: boolean; changed: boolean }) {
  return (
    <Menu>
      <MenuTrigger asChild>
        <button
          type="button"
          aria-label="Filter options"
          title="Filter options"
          className={cn(
            "absolute top-1/2 right-1.5 flex -translate-y-1/2 items-center gap-0.5 rounded-sm px-1.5 py-1 text-muted outline-offset-2 outline-clay hover:bg-line hover:text-ink focus-visible:outline-2 data-[state=open]:bg-line",
            changed && "text-ink",
          )}
        >
          <FilterIcon className="size-3.5" />
          <ChevronDownIcon className="size-3" />
          {changed ? <span aria-hidden="true" data-testid="filter-dot" className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-clay" /> : null}
        </button>
      </MenuTrigger>
      <MenuContent align="end">
        {anyClaude ? <FilterSub label="Source" value={prefs.source} words={SOURCE_WORDS} values={SOURCES} onChange={setSessionsSource} /> : null}
        <FilterSub label="Last activity" value={prefs.activity} words={ACTIVITY_WORDS} values={ACTIVITIES} onChange={setSessionsActivity} />
        <FilterSub label="Status" value={prefs.status} words={STATUS_WORDS} values={STATUSES} onChange={setSessionsStatus} />
        <MenuSeparator />
        <FilterSub label="Group by" value={prefs.groupBy} words={GROUP_WORDS} values={GROUP_BYS} onChange={setSessionsGroupBy} />
        <FilterSub label="Sort by" value={prefs.sortBy} words={SORT_WORDS} values={SORT_BYS} onChange={setSessionsSortBy} />
        <FilterSub label="Show in Recents" value={prefs.recents} words={RECENTS_WORDS} values={RECENTS_COUNTS} onChange={setSessionsRecents} />
      </MenuContent>
    </Menu>
  );
}

/** Small chips under the field, one for each choice that is not its default; × puts it back. */
function FilterChips({ prefs, anyClaude }: { prefs: SessionsPrefs; anyClaude: boolean }) {
  const chips = activeChips(prefs, anyClaude);
  if (chips.length === 0) return null;
  return (
    <ul aria-label="Active filters" className="flex flex-wrap gap-1">
      {chips.map((chip) => (
        <li key={chip.key} className="flex items-center gap-0.5 rounded-full bg-line py-px pr-0.5 pl-2 text-row-meta text-muted">
          {chip.label}
          <button
            type="button"
            aria-label={`Clear ${chip.label}`}
            onClick={() => resetSessionsPref(chip.key)}
            className="grid size-4 place-items-center rounded-full outline-offset-1 outline-clay hover:bg-line-strong hover:text-ink focus-visible:outline-2"
          >
            <CloseIcon className="size-2.5" aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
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
};

/** The sessions panel's body: a filter with its menu and chips, then Recents, closed sessions left out. */
export function SessionsPanel({ sessions, selectedId, openHelperId = null, now, onNavigate, actions, helperActions, rows: fixedRows, prefs: fixedPrefs }: SessionsPanelProps) {
  const [closing, setClosing] = useState<SessionSummary | null>(null);
  const [filter, setFilter] = useState("");
  const [folded, setFolded] = useState(false);
  const [expanded, setExpanded] = useState(false);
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
  const hidden = useMemo(() => (from === "golem" ? open.filter((session) => claudeOf(session) !== null).length : 0), [open, from]);
  // A helper is not a row of its own (ADR-059), and the filter reads the lead rows only.
  // The lead in view, or the lead of the helper in view, shows its helpers as rows.
  const grouped = useMemo(() => groupHelpers(open, { openId: openHelperId ?? selectedId }), [open, openHelperId, selectedId]);
  const { sections, total, shown } = useMemo(
    () => arrangeSessions(grouped.rows, { ...prefs, source: from, needle: filter, expanded }, now),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `prefs` is rebuilt each render; its parts are listed.
    [grouped, prefs.activity, prefs.status, prefs.groupBy, prefs.sortBy, prefs.recents, from, filter, expanded, now],
  );
  const changed = activeChips(prefs, anyClaude).length > 0;
  return (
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
        <FilterMenuButton prefs={prefs} anyClaude={anyClaude} changed={changed} />
      </div>
      <FilterChips prefs={prefs} anyClaude={anyClaude} />
      <div ref={list} tabIndex={-1} className="relative flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto pr-0.5 outline-none">
        {sections.length === 0 ? (
          <p className="px-2.5 py-2 text-sm text-muted">{open.length === 0 ? "No sessions yet." : "No sessions match."}</p>
        ) : (
          <div className="flex flex-col gap-1.5">
            <button
              type="button"
              id={recentsId}
              aria-expanded={!folded}
              onClick={() => setFolded(!folded)}
              className="flex w-full items-center gap-1 rounded-sm px-2.5 text-left text-xs font-medium text-faint outline-offset-2 outline-clay hover:text-ink focus-visible:outline-2"
            >
              Recents
              <ChevronDownIcon className={cn("size-3 transition-transform", folded && "-rotate-90")} aria-hidden="true" />
            </button>
            {folded ? null : (
              <>
                <div className="flex flex-col gap-3.5">
                  {sections.map((section: Section) => (
                    <SessionSection
                      key={section.key}
                      label={section.label}
                      labelledBy={recentsId}
                      chunks={section.chunks}
                      squares={grouped.squares}
                      helpers={grouped.helpers}
                      nested={grouped.nested}
                      openHelperId={openHelperId}
                      cardActions={helperActions}
                      selectedId={selectedId}
                      now={now}
                      rows={rows}
                      onNavigate={onNavigate}
                      onRename={actions?.rename}
                      onAskClose={actions ? askClose : undefined}
                    />
                  ))}
                </div>
                {total > shown || expanded ? (
                  // The All sessions page is a later step; until then View all shows the whole list here.
                  <button
                    type="button"
                    onClick={() => setExpanded(!expanded)}
                    className="flex items-center gap-1 rounded-sm px-2.5 py-1 text-left text-row-meta text-muted outline-offset-2 outline-clay hover:text-ink focus-visible:outline-2"
                  >
                    {expanded ? "Show fewer" : "View all"}
                    {expanded ? null : <span className="text-faint">{`· ${total}`}</span>}
                  </button>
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
    />
  );
}
