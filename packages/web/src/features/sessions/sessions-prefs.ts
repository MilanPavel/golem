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
