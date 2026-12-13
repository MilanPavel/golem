import { useSyncExternalStore } from "react";
import { createStore } from "../../store/create-store.ts";

/** Which groups are folded, in this browser. */
export const FOLDED_GROUPS_KEY = "golem.sessions.folded-groups";

function readFolded(): ReadonlySet<string> {
  try {
    const parsed: unknown = JSON.parse(globalThis.localStorage.getItem(FOLDED_GROUPS_KEY) ?? "[]");
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

const folded = createStore<ReadonlySet<string>>(readFolded());

function setFolded(next: ReadonlySet<string>): void {
  folded.set(next);
  try {
    globalThis.localStorage.setItem(FOLDED_GROUPS_KEY, JSON.stringify([...next]));
  } catch {
    // The fold then lasts until the page closes.
  }
}

export function useFoldedGroups(): ReadonlySet<string> {
  return useSyncExternalStore(folded.subscribe, folded.getSnapshot);
}

/** Folds an open group, opens a folded one. */
export function toggleGroupFold(id: string): void {
  const next = new Set(folded.getSnapshot());
  if (!next.delete(id)) next.add(id);
  setFolded(next);
}

/** Opens a group, so a session moved into it shows. */
export function openGroup(id: string): void {
  if (!folded.getSnapshot().has(id)) return;
  const next = new Set(folded.getSnapshot());
  next.delete(id);
  setFolded(next);
}

/** A new group being named, and the session that goes into it once it has a name. */
export type GroupDraft = { moveId: string | null };

const draft = createStore<GroupDraft | null>(null);

export const groupDraft = { getSnapshot: draft.getSnapshot, subscribe: draft.subscribe };

/** Opens the name field for a new group. The panel's header icon, the filter menu and a row's menu call it. */
export function startGroupDraft(moveId: string | null = null): void {
  draft.set({ moveId });
}

export function endGroupDraft(): void {
  draft.set(null);
}

export function useGroupDraft(): GroupDraft | null {
  return useSyncExternalStore(draft.subscribe, draft.getSnapshot);
}
