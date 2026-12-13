import { useId, useMemo, useRef, useState } from "react";
import { groupHelpers, isRoutineSession, queuedWords, sessionState } from "@golem/view";
import { useNavigate, useSessionList } from "../../store/page-context.tsx";
import type { SessionSummary } from "../../store/session-list.ts";
import { sessionPath } from "../../store/router.ts";
import { cn } from "../../ui/cn.ts";
import { Code } from "../../ui/code.tsx";
import { IconButton } from "../../ui/icon-button.tsx";
import { ClockIcon, CloseIcon, FolderIcon, MoreIcon, SearchIcon } from "../../ui/icons.tsx";
import { Input } from "../../ui/input.tsx";
import { Link } from "../../ui/link.tsx";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../../ui/menu.tsx";
import { SourceIcon } from "../../ui/source-icon.tsx";
import { claudeOf, claudeRowNote, hasClaudeSessions, type SourceFilter } from "./claude-session.ts";
import { MoveItems, useLiveGroups, GroupsProvider } from "../sidebar/session-groups.tsx";
import { startGroupDraft } from "./group-state.ts";
import { CloseSessionDialog } from "./close-dialog.tsx";
import { FilterChips, FilterMenuRow } from "./filter-menu.tsx";
import { folderName } from "./folder.ts";
import { RenameField } from "./rename-field.tsx";
import type { ForkRow } from "./fork-tree.ts";
import { activeChips, arrangeSessions, type Section } from "./sessions-list.ts";
import { resetSessionsPref, useSessionsPrefs, type SessionsPrefs } from "./sessions-prefs.ts";
import { timeAgo } from "./time-ago.ts";
import { useNow } from "./use-now.ts";
import { useSessionActions } from "./use-session-actions.ts";

/** How many rows the page draws at first, and how many each "Show more" adds. A long list stays quick. */
export const PAGE_SIZE = 50;

/** What the page can do to a session from a row's menu. Without it a row has no menu. */
export type AllSessionsActions = {
  rename: (sessionId: string, title: string) => Promise<void>;
  close: (sessionId: string) => Promise<void>;
};

export type AllSessionsViewProps = {
  sessions: readonly SessionSummary[];
  now: number;
  onNavigate: (path: string) => void;
  actions?: AllSessionsActions;
  /** Fix some choices instead of reading the stored ones (the gallery shows several side by side). */
  prefs?: Partial<SessionsPrefs>;
  /** The text in the search field at first. */
  search?: string;
};

function Row({
  session,
  now,
  onNavigate,
  actions,
  onAskClose,
}: {
  session: SessionSummary;
  now: number;
  onNavigate: (path: string) => void;
  actions?: AllSessionsActions;
  onAskClose: (session: SessionSummary, trigger: HTMLButtonElement | null) => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const chose = useRef(false);
  const afterClose = useRef<(() => void) | null>(null);
  const name = session.title ?? "Untitled";
  const claude = claudeOf(session);
  const liveNote = claude === null ? null : claudeRowNote(claude.live);
  const state = sessionState(session);
  const words = queuedWords(session, "web");
  const ago = timeAgo(session.updated_at, now);
  return (
    <li
      data-session-row={session.session_id}
      className="group relative border-b border-line last:border-b-0"
      onContextMenu={
        actions && !renaming
          ? (event) => {
              event.preventDefault();
              setMenuOpen(true);
            }
          : undefined
      }
    >
      {renaming && actions ? (
        <div className="flex items-center gap-2 px-2.5 py-2.5">
          <RenameField
            initial={session.title ?? ""}
            label={`Rename ${name}`}
            onSave={(title) => actions.rename(session.session_id, title)}
            onEnd={(how) => {
              setRenaming(false);
              if (how !== "blur") requestAnimationFrame(() => trigger.current?.focus());
            }}
          />
        </div>
      ) : (
        <Link
          href={sessionPath(session.session_id)}
          onNavigate={onNavigate}
          className={cn("flex items-center gap-3 rounded-md py-2.5 pl-2.5 outline-offset-2 outline-clay hover:bg-line focus-visible:outline-2", actions ? "pr-10" : "pr-2.5")}
        >
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className={cn("min-w-0 truncate text-row text-ink", !session.title && "text-faint")}>{name}</span>
              {isRoutineSession(session) ? (
                <>
                  <ClockIcon className="size-3 shrink-0 text-faint" />
                  <span className="sr-only">started by a routine</span>
                </>
              ) : null}
              {state === "idle" ? null : (
                <span title={words ?? undefined} className="inline-flex shrink-0 items-center gap-1 text-row-meta text-faint">
                  <span aria-hidden="true" className={cn("size-2 rounded-full", state === "waiting" ? "bg-wait" : state === "running" ? "bg-clay animate-pulse" : "border border-clay")} />
                  {state === "waiting" ? "Waiting for you" : "Working"}
                </span>
              )}
              {liveNote === null ? null : <span className={cn("shrink-0 text-row-meta", claude?.live === "waiting" ? "text-wait" : "text-faint")}>{`· ${liveNote}`}</span>}
            </span>
            <span className="flex min-w-0 items-center gap-2 text-row-meta text-faint">
              {claude === null ? null : (
                <span className="inline-flex shrink-0 items-center gap-1" title="Claude Code">
                  <SourceIcon source="claude-code" state={claude.live} />
                  <span className="sr-only">Claude Code</span>
                </span>
              )}
              {session.cwd ? (
                <span title={session.cwd} className="flex min-w-0 items-center gap-1">
                  <FolderIcon className="size-3 shrink-0" aria-hidden="true" />
                  <Code tone="muted" className="truncate">
                    {folderName(session.cwd)}
                  </Code>
                </span>
              ) : null}
              {ago === "" ? null : (
                <time dateTime={session.updated_at} className="shrink-0">
                  {`Updated ${ago === "now" ? "just now" : /^\d+[mhd]$/.test(ago) ? `${ago} ago` : `on ${ago}`}`}
                </time>
              )}
            </span>
          </span>
        </Link>
      )}
      {renaming || !actions ? null : (
        <span className="absolute top-1/2 right-1.5 -translate-y-1/2">
          <Menu open={menuOpen} onOpenChange={setMenuOpen}>
            <MenuTrigger asChild>
              <IconButton ref={trigger} label={`Actions for ${name}`} tooltip="More actions" className="size-7 hover:bg-line-strong data-[state=open]:bg-line-strong">
                <MoreIcon />
              </IconButton>
            </MenuTrigger>
            <MenuContent
              align="end"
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
}

/** The first `count` rows of the sections, a section only when one of its rows is drawn. */
function firstRows(sections: readonly Section[], count: number): { section: Section; rows: ForkRow[] }[] {
  const out: { section: Section; rows: ForkRow[] }[] = [];
  let left = count;
  for (const section of sections) {
    if (left <= 0) break;
    const rows = section.chunks.flatMap((chunk) => chunk.rows).slice(0, left);
    left -= rows.length;
    if (rows.length > 0) out.push({ section, rows });
  }
  return out;
}

/**
 * Every open session on one page: a search field, the panel's choices as menus (the same stored
 * choices, but not Show in Recents), the count, and the list in pages of 50.
 */
export function AllSessionsView({ sessions, now, onNavigate, actions, prefs: fixedPrefs, search = "" }: AllSessionsViewProps) {
  const [needle, setNeedle] = useState(search);
  const [shown, setShown] = useState(PAGE_SIZE);
  const [closing, setClosing] = useState<SessionSummary | null>(null);
  const closeTrigger = useRef<HTMLButtonElement | null>(null);
  const page = useRef<HTMLDivElement>(null);
  const stored = useSessionsPrefs();
  const prefs: SessionsPrefs = { ...stored, ...fixedPrefs };
  const open = useMemo(() => sessions.filter((session) => session.status !== "closed"), [sessions]);
  const anyClaude = useMemo(() => hasClaudeSessions(open), [open]);
  const from: SourceFilter = anyClaude ? prefs.source : "all";
  // A helper is not a row of its own (ADR-059), as in the panel.
  const grouped = useMemo(() => groupHelpers(open, { openId: null }), [open]);
  const { sections, total } = useMemo(
    () => arrangeSessions(grouped.rows, { ...prefs, source: from, recents: "all", needle, expanded: true }, now),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `prefs` is rebuilt each render; its parts are listed.
    [grouped, prefs.activity, prefs.status, prefs.groupBy, prefs.sortBy, from, needle, now],
  );
  const everything = grouped.rows.length;
  const headingId = useId();
  const chips = activeChips(prefs, anyClaude).filter((chip) => chip.key !== "recents");
  const filtered = needle.trim() !== "" || chips.length > 0;
  // Draw the first `shown` rows, a head only when one of its rows is drawn.
  const drawn = firstRows(sections, shown);
  const rowCount = sections.reduce((sum, section) => sum + section.chunks.reduce((inner, chunk) => inner + chunk.rows.length, 0), 0);
  const drawnCount = drawn.reduce((sum, entry) => sum + entry.rows.length, 0);
  const askClose = (session: SessionSummary, trigger: HTMLButtonElement | null) => {
    closeTrigger.current = trigger;
    setClosing(session);
  };
  return (
    <div ref={page} tabIndex={-1} data-screen="all-sessions" className="min-h-0 flex-1 overflow-y-auto outline-none">
      <div className="mx-auto flex max-w-3xl flex-col gap-4 px-7 pt-8 pb-10">
        <header className="flex flex-col gap-1">
          <h1 id={headingId} className="m-0 text-xl font-semibold tracking-tight">
            All sessions
          </h1>
          <p aria-live="polite" className="m-0 text-sm text-muted">{`${total} of ${everything} ${everything === 1 ? "session" : "sessions"}`}</p>
        </header>
        <div className="flex flex-col gap-2.5">
          <div className="relative">
            <SearchIcon aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-faint" />
            <Input
              type="text"
              aria-label="Search sessions"
              placeholder="Search sessions"
              autoComplete="off"
              spellCheck={false}
              value={needle}
              onChange={(event) => {
                setNeedle(event.target.value);
                setShown(PAGE_SIZE);
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape" && needle !== "") {
                  event.preventDefault();
                  setNeedle("");
                }
              }}
              className="py-1.5 pl-8"
            />
          </div>
          <FilterMenuRow prefs={prefs} anyClaude={anyClaude} />
          <FilterChips prefs={prefs} anyClaude={anyClaude} omit={["recents"]} />
        </div>
        {rowCount === 0 ? (
          <div data-testid="all-sessions-empty" className="flex flex-col items-start gap-2 px-1 py-4">
            <p className="m-0 text-sm text-muted">{everything === 0 ? "No sessions yet." : "No sessions match."}</p>
            {filtered ? (
              <button
                type="button"
                onClick={() => {
                  setNeedle("");
                  for (const chip of chips) resetSessionsPref(chip.key);
                }}
                className="flex items-center gap-1 rounded-sm text-sm text-clay-ink underline underline-offset-2 outline-offset-2 outline-clay focus-visible:outline-2"
              >
                <CloseIcon className="size-3" aria-hidden="true" />
                Clear filters
              </button>
            ) : null}
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            {drawn.map(({ section, rows }) => (
              <section key={section.key} aria-label={section.label ?? "Sessions"} className="flex flex-col gap-1">
                {section.label === null ? null : <h2 className="m-0 px-2.5 text-xs font-medium text-faint">{section.label}</h2>}
                <ul className="m-0 flex list-none flex-col p-0">
                  {rows.map((row) => (
                    <Row key={row.session.session_id} session={row.session} now={now} onNavigate={onNavigate} actions={actions} onAskClose={askClose} />
                  ))}
                </ul>
              </section>
            ))}
            {drawnCount < rowCount ? (
              <button
                type="button"
                onClick={() => setShown(shown + PAGE_SIZE)}
                className="self-start rounded-md border border-line px-3 py-1.5 text-sm text-muted outline-offset-2 outline-clay hover:bg-line hover:text-ink focus-visible:outline-2"
              >
                {`Show more · ${rowCount - drawnCount} left`}
              </button>
            ) : null}
          </div>
        )}
      </div>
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
            (trigger?.isConnected ? trigger : page.current)?.focus();
          }}
        />
      ) : null}
    </div>
  );
}

/** The All sessions page on the live page. It refreshes its "2m" labels once a minute. */
export function AllSessionsScreen() {
  const sessions = useSessionList();
  const navigate = useNavigate();
  const now = useNow();
  const { rename, close } = useSessionActions();
  const actions = useMemo(() => ({ rename, close }), [rename, close]);
  const live = useLiveGroups();
  return (
    <GroupsProvider groups={live.groups} actions={live.actions}>
      <AllSessionsView sessions={sessions} now={now} onNavigate={navigate} actions={actions} />
    </GroupsProvider>
  );
}
