import { groupByTime, sessionState } from "@golem/view";
import type { SessionGroup } from "../../store/groups.ts";
import type { SessionSummary } from "../../store/session-list.ts";
import { matchesSource, type SourceFilter } from "./claude-session.ts";
import { forkRows, type ForkRow } from "./fork-tree.ts";
import { folderName } from "./folder.ts";
import {
  DEFAULT_PREFS,
  type ActivityFilter,
  type GroupBy,
  type RecentsCount,
  type SessionsPrefs,
  type SortBy,
  type StatusFilter,
} from "./sessions-prefs.ts";

const DAY = 86_400_000;
const DAYS: Record<Exclude<ActivityFilter, "all">, number> = { "1d": 1, "3d": 3, "7d": 7, "30d": 30 };

/** What the filter menu and the filter field ask of the list. */
export type ListQuery = SessionsPrefs & {
  /** The text in the filter field. */
  needle: string;
  /** View all was pressed: Recents shows every session that passes. */
  expanded: boolean;
};

/** A root session with the forks under it. */
export type Chunk = { root: SessionSummary; rows: ForkRow[] };

/** A head and its sessions. A null label is the flat list under the Recents head. */
export type Section = { key: string; label: string | null; chunks: Chunk[] };

export type Arranged = {
  sections: Section[];
  /** The sessions (roots) that pass the filter. */
  total: number;
  /** The sessions (roots) in the sections. */
  shown: number;
};

/** The number of sessions Recents shows, or null for all of them. */
export function recentsLimit(recents: RecentsCount): number | null {
  return recents === "all" ? null : Number(recents);
}

/** True when the session is working or waiting for you, as the menu's Status asks. */
function matchesStatus(session: SessionSummary, status: StatusFilter): boolean {
  if (status === "all") return true;
  const state = sessionState(session);
  return status === "waiting" ? state === "waiting" : state === "running" || state === "queued";
}

function matchesActivity(session: SessionSummary, activity: ActivityFilter, now: number): boolean {
  if (activity === "all") return true;
  const time = Date.parse(session.updated_at);
  return Number.isNaN(time) || time >= now - DAYS[activity] * DAY;
}

/** The sessions that pass the menu's source, last activity and status, and the text in the field. */
export function filterSessions(sessions: readonly SessionSummary[], query: Pick<ListQuery, "source" | "activity" | "status" | "needle">, now: number): SessionSummary[] {
  const needle = query.needle.trim().toLowerCase();
  return sessions.filter(
    (session) =>
      matchesSource(session, query.source) &&
      matchesActivity(session, query.activity, now) &&
      matchesStatus(session, query.status) &&
      (needle === "" ||
        (session.title ?? "").toLowerCase().includes(needle) ||
        (session.cwd ? folderName(session.cwd) : "").toLowerCase().includes(needle)),
  );
}

const time = (session: SessionSummary): number => {
  const parsed = Date.parse(session.updated_at);
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
};

/** A copy in the asked order: newest first, or by title with the untitled last. Equal ones keep their order. */
export function sortSessions(sessions: readonly SessionSummary[], sortBy: SortBy): SessionSummary[] {
  const copy = [...sessions];
  if (sortBy === "name") {
    return copy.sort((a, b) => {
      const x = a.title ?? "";
      const y = b.title ?? "";
      if (x === "" || y === "") return x === y ? 0 : x === "" ? 1 : -1;
      return x.localeCompare(y, undefined, { sensitivity: "base" });
    });
  }
  return copy.sort((a, b) => {
    const x = time(a);
    const y = time(b);
    return x === y ? 0 : y > x ? 1 : -1;
  });
}

/** Forks under their root, and the roots in the order the list came in. */
function chunksOf(sessions: readonly SessionSummary[]): Chunk[] {
  const chunks: Chunk[] = [];
  for (const row of forkRows(sessions)) {
    if (row.depth === 0) chunks.push({ root: row.session, rows: [row] });
    else chunks.at(-1)?.rows.push(row);
  }
  return chunks;
}

function sectionsOf(chunks: Chunk[], groupBy: GroupBy, sortBy: SortBy, now: number): Section[] {
  if (groupBy === "none") return chunks.length === 0 ? [] : [{ key: "all", label: null, chunks }];
  if (groupBy === "folder") {
    const byFolder = new Map<string, Chunk[]>();
    for (const chunk of chunks) {
      const key = chunk.root.cwd ?? "";
      const list = byFolder.get(key);
      if (list) list.push(chunk);
      else byFolder.set(key, [chunk]);
    }
    return [...byFolder].map(([key, list]) => ({ key: `folder:${key}`, label: folderName(key), chunks: list }));
  }
  const byRoot = new Map(chunks.map((chunk) => [chunk.root.session_id, chunk]));
  return groupByTime(
    chunks.map((chunk) => chunk.root),
    now,
  ).map((group) => ({
    key: `time:${group.label}`,
    label: group.label,
    // groupByTime puts the newest first; with Sort by Name the order of the list holds.
    chunks: (sortBy === "name" ? sortSessions(group.items, "name") : group.items).map((root) => byRoot.get(root.session_id)!),
  }));
}

/**
 * The list the panel draws: filter, sort, keep forks under their root, cut to the Recents limit, then
 * group. A word in the field searches every session that passes the menu, not only the first N, and
 * View all (`expanded`) lifts the limit.
 */
export function arrangeSessions(sessions: readonly SessionSummary[], query: ListQuery, now: number): Arranged {
  const chunks = chunksOf(sortSessions(filterSessions(sessions, query, now), query.sortBy));
  const limit = recentsLimit(query.recents);
  const cut = limit === null || query.expanded || query.needle.trim() !== "" ? chunks : chunks.slice(0, limit);
  return { sections: sectionsOf(cut, query.groupBy, query.sortBy, now), total: chunks.length, shown: cut.length };
}

/** A group of the person's with the sessions in it that pass the filters. */
export type GroupBlock = {
  group: SessionGroup;
  chunks: Chunk[];
  /** The sessions (roots) in the group that pass the filters. */
  shown: number;
  /** The open sessions in the group, before any filter. Zero is an empty group. */
  all: number;
};

/** The sessions in a group, as the daemon says (`group_id`), and the rest, which go to Recents. A group the list does not know sends its sessions to Recents. */
export function splitByGroup(
  sessions: readonly SessionSummary[],
  groups: readonly SessionGroup[],
): { inGroup: ReadonlyMap<string, SessionSummary[]>; ungrouped: SessionSummary[] } {
  const inGroup = new Map<string, SessionSummary[]>(groups.map((group) => [group.id, []]));
  const ungrouped: SessionSummary[] = [];
  for (const session of sessions) {
    const list = session.group_id == null ? undefined : inGroup.get(session.group_id);
    if (list) list.push(session);
    else ungrouped.push(session);
  }
  return { inGroup, ungrouped };
}

/**
 * The person's groups in their order, each with its sessions. The menu's last activity and status and the
 * text in the field apply inside a group; the source does not (a Claude Code session in a group shows there
 * even when Recents hides it), and the Recents limit does not. While anything narrows the list, a group with
 * nothing left is dropped. An empty group stays when nothing narrows it.
 */
export function arrangeGroups(
  inGroup: ReadonlyMap<string, readonly SessionSummary[]>,
  groups: readonly SessionGroup[],
  query: Pick<ListQuery, "activity" | "status" | "sortBy" | "needle">,
  now: number,
): GroupBlock[] {
  const narrowing = query.needle.trim() !== "" || query.activity !== DEFAULT_PREFS.activity || query.status !== DEFAULT_PREFS.status;
  const blocks: GroupBlock[] = [];
  for (const group of groups) {
    const members = inGroup.get(group.id) ?? [];
    const chunks = chunksOf(sortSessions(filterSessions(members, { ...query, source: "all" }, now), query.sortBy));
    if (narrowing && chunks.length === 0) continue;
    blocks.push({ group, chunks, shown: chunks.length, all: members.length });
  }
  return blocks;
}

/** A choice that is not the default, as a chip: the menu key to put back, and the words. */
export type Chip = { key: keyof SessionsPrefs; label: string };

const SOURCE_CHIP: Record<SourceFilter, string> = { golem: "golem", "claude-code": "Claude Code", all: "Everywhere" };
const STATUS_CHIP: Record<StatusFilter, string> = { all: "All", working: "Working", waiting: "Waiting for you" };
const GROUP_CHIP: Record<GroupBy, string> = { none: "No groups", time: "By time", folder: "By folder" };
const SORT_CHIP: Record<SortBy, string> = { activity: "Sort: last activity", name: "Sort: name" };

/** One chip for each choice that is not its default. The source counts only when `claudeSessions` is true (else the menu has none). */
export function activeChips(prefs: SessionsPrefs, claudeSessions: boolean): Chip[] {
  const chips: Chip[] = [];
  if (claudeSessions && prefs.source !== DEFAULT_PREFS.source) chips.push({ key: "source", label: SOURCE_CHIP[prefs.source] });
  if (prefs.activity !== DEFAULT_PREFS.activity) chips.push({ key: "activity", label: prefs.activity });
  if (prefs.status !== DEFAULT_PREFS.status) chips.push({ key: "status", label: STATUS_CHIP[prefs.status] });
  if (prefs.groupBy !== DEFAULT_PREFS.groupBy) chips.push({ key: "groupBy", label: GROUP_CHIP[prefs.groupBy] });
  if (prefs.sortBy !== DEFAULT_PREFS.sortBy) chips.push({ key: "sortBy", label: SORT_CHIP[prefs.sortBy] });
  if (prefs.recents !== DEFAULT_PREFS.recents) chips.push({ key: "recents", label: prefs.recents === "all" ? "All in Recents" : `Recents: ${prefs.recents}` });
  return chips;
}
