import { RpcError, type GolemClient, type SessionGroup } from "@golem/client";
import { createStore, type StoreSource } from "./create-store.ts";

export type { SessionGroup };

export type GroupListClient = Pick<GolemClient, "ready" | "state" | "onState" | "listGroups" | "onGroupsChanged">;

/**
 * What the page knows of the person's groups. `available` is false on a daemon without groups (the panel
 * then shows no group controls) and until the first answer is in.
 */
export type GroupsState = { available: boolean; groups: readonly SessionGroup[] };

export type GroupList = StoreSource<GroupsState> & {
  start(): void;
  stop(): void;
};

const METHOD_NOT_FOUND = -32601;
const NONE: GroupsState = { available: false, groups: [] };

const byPosition = (groups: readonly SessionGroup[]): readonly SessionGroup[] => [...groups].sort((a, b) => a.position - b.position);

/** The groups, read once the client is ready and again when the link comes back, then kept by `group.changed`. */
export function createGroupList(client: GroupListClient): GroupList {
  const store = createStore<GroupsState>(NONE);
  const offs: Array<() => void> = [];
  let live = false;

  async function load(): Promise<void> {
    try {
      await client.ready;
      const result = await client.listGroups();
      if (live) store.set({ available: true, groups: byPosition(result.groups) });
    } catch (error) {
      // An older daemon has no groups: no controls. Any other failure leaves what is known.
      if (live && error instanceof RpcError && error.code === METHOD_NOT_FOUND) store.set(NONE);
    }
  }

  return {
    getSnapshot: store.getSnapshot,
    subscribe: store.subscribe,
    start() {
      if (live) return;
      live = true;
      offs.push(
        client.onGroupsChanged((change) => {
          store.set({ available: true, groups: byPosition(change.groups) });
        }),
        client.onState((state) => {
          if (state.status === "connected") void load();
        }),
      );
      void load();
    },
    stop() {
      live = false;
      for (const off of offs.splice(0)) off();
    },
  };
}
