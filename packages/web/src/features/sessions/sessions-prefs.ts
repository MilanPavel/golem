import { useSyncExternalStore } from "react";
import { createStore } from "../../store/create-store.ts";
import type { SourceFilter } from "./claude-session.ts";

export const SOURCE_KEY = "golem.sessions.source";
export const ROWS_KEY = "golem.session-rows";

/** One line per session, or two (the folder under the title). */
export type SessionRows = "one" | "two";

function read<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const value = globalThis.localStorage.getItem(key);
    return allowed.find((item) => item === value) ?? fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: string): void {
  try {
    globalThis.localStorage.setItem(key, value);
  } catch {
    // The choice then lasts until the page closes.
  }
}

const SOURCES = ["golem", "claude-code", "all"] as const satisfies readonly SourceFilter[];
const ROWS = ["one", "two"] as const satisfies readonly SessionRows[];

/** The stored source of the sessions list; with none, golem's own sessions (also when storage is blocked). */
export function readSessionsSource(): SourceFilter {
  return read(SOURCE_KEY, SOURCES, "golem");
}

/** The stored row shape; with none, one line. */
export function readSessionRows(): SessionRows {
  return read(ROWS_KEY, ROWS, "one");
}

const sourceStore = createStore<SourceFilter>(readSessionsSource());
const rowsStore = createStore<SessionRows>(readSessionRows());

export function setSessionsSource(source: SourceFilter): void {
  sourceStore.set(source);
  write(SOURCE_KEY, source);
}

export function setSessionRows(rows: SessionRows): void {
  rowsStore.set(rows);
  write(ROWS_KEY, rows);
}

export function useSessionsSource(): SourceFilter {
  return useSyncExternalStore(sourceStore.subscribe, sourceStore.getSnapshot);
}

export function useSessionRows(): SessionRows {
  return useSyncExternalStore(rowsStore.subscribe, rowsStore.getSnapshot);
}

/** How far back the list reaches. */
export type ActivityFilter = "1d" | "3d" | "7d" | "30d" | "all";
/** Which sessions: all, the ones working, or the ones that wait for you. */
export type StatusFilter = "all" | "working" | "waiting";
export type GroupBy = "none" | "time" | "folder";
export type SortBy = "activity" | "name";
/** How many sessions Recents shows; "all" shows every one. */
export type RecentsCount = "5" | "8" | "10" | "20" | "all";

export const ACTIVITY_KEY = "golem.sessions.activity";
export const STATUS_KEY = "golem.sessions.status";
export const GROUP_BY_KEY = "golem.sessions.group-by";
export const SORT_BY_KEY = "golem.sessions.sort-by";
export const RECENTS_KEY = "golem.sessions.recents";

export const ACTIVITIES = ["1d", "3d", "7d", "30d", "all"] as const satisfies readonly ActivityFilter[];
export const STATUSES = ["all", "working", "waiting"] as const satisfies readonly StatusFilter[];
export const GROUP_BYS = ["none", "time", "folder"] as const satisfies readonly GroupBy[];
export const SORT_BYS = ["activity", "name"] as const satisfies readonly SortBy[];
export const RECENTS_COUNTS = ["5", "8", "10", "20", "all"] as const satisfies readonly RecentsCount[];

/** The choices of the filter menu. */
export type SessionsPrefs = {
  source: SourceFilter;
  activity: ActivityFilter;
  status: StatusFilter;
  groupBy: GroupBy;
  sortBy: SortBy;
  recents: RecentsCount;
};

export const DEFAULT_PREFS: SessionsPrefs = {
  source: "golem",
  activity: "all",
  status: "all",
  groupBy: "none",
  sortBy: "activity",
  recents: "8",
};

/** One stored choice: read it, set it, and follow it in a component. */
function choice<T extends string>(key: string, allowed: readonly T[], fallback: T) {
  const store = createStore<T>(read(key, allowed, fallback));
  return {
    read: () => read(key, allowed, fallback),
    set(value: T): void {
      store.set(value);
      write(key, value);
    },
    use: (): T => useSyncExternalStore(store.subscribe, store.getSnapshot),
  };
}

const activityChoice = choice(ACTIVITY_KEY, ACTIVITIES, DEFAULT_PREFS.activity);
const statusChoice = choice(STATUS_KEY, STATUSES, DEFAULT_PREFS.status);
const groupByChoice = choice(GROUP_BY_KEY, GROUP_BYS, DEFAULT_PREFS.groupBy);
const sortByChoice = choice(SORT_BY_KEY, SORT_BYS, DEFAULT_PREFS.sortBy);
const recentsChoice = choice(RECENTS_KEY, RECENTS_COUNTS, DEFAULT_PREFS.recents);

export const setSessionsActivity = activityChoice.set;
export const setSessionsStatus = statusChoice.set;
export const setSessionsGroupBy = groupByChoice.set;
export const setSessionsSortBy = sortByChoice.set;
export const setSessionsRecents = recentsChoice.set;

export const readSessionsActivity = activityChoice.read;
export const readSessionsStatus = statusChoice.read;
export const readSessionsGroupBy = groupByChoice.read;
export const readSessionsSortBy = sortByChoice.read;
export const readSessionsRecents = recentsChoice.read;

/** The six stored choices of the filter menu. */
export function useSessionsPrefs(): SessionsPrefs {
  return {
    source: useSessionsSource(),
    activity: activityChoice.use(),
    status: statusChoice.use(),
    groupBy: groupByChoice.use(),
    sortBy: sortByChoice.use(),
    recents: recentsChoice.use(),
  };
}

/** Put one choice back to its default. */
export function resetSessionsPref(key: keyof SessionsPrefs): void {
  const value = DEFAULT_PREFS[key];
  if (key === "source") setSessionsSource(value as SourceFilter);
  else if (key === "activity") setSessionsActivity(value as ActivityFilter);
  else if (key === "status") setSessionsStatus(value as StatusFilter);
  else if (key === "groupBy") setSessionsGroupBy(value as GroupBy);
  else if (key === "sortBy") setSessionsSortBy(value as SortBy);
  else setSessionsRecents(value as RecentsCount);
}
