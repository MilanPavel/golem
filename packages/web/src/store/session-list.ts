import { mergeSummary, type GolemClient, type SessionSummary } from "@golem/client";
import { createStore, type StoreSource } from "./create-store.ts";

export type { SessionSummary };

export type SessionListClient = Pick<GolemClient, "onSessionSummary" | "watchSessions" | "ready">;

export type SessionList = StoreSource<readonly SessionSummary[]> & {
  /** True once the first list from the daemon is in, so an empty list means no sessions rather than not yet. */
  loaded: StoreSource<boolean>;
  /** Watch the list once the client is ready. The client watches again after a reconnect. */
  start(): void;
  stop(): void;
  /**
   * `[claude_code] show_sessions` changed. Off drops the mirrored rows already in the list at once, since the
   * daemon only stops pushing new ones. On lists again, so they come back.
   */
  claudeShown(on: boolean): void;
};

/** The live list, newest activity first. It does not need a session to be attached. */
export function createSessionList(client: SessionListClient): SessionList {
  const store = createStore<readonly SessionSummary[]>([]);
  const loaded = createStore(false);
  let off: (() => void) | undefined;
  return {
    loaded,
    getSnapshot: store.getSnapshot,
    subscribe: store.subscribe,
    start() {
      if (off) {
        return;
      }
      off = client.onSessionSummary((summary) => {
        store.set(mergeSummary(store.getSnapshot(), summary));
      });
      void (async () => {
        try {
          await client.ready;
          await client.watchSessions();
          loaded.set(true);
        } catch {
          // No link, or a rejected one. The connection screens say so.
        }
      })();
    },
    stop() {
      off?.();
      off = undefined;
    },
    claudeShown(on) {
      if (!on) {
        store.set(store.getSnapshot().filter((summary) => summary.external == null));
        return;
      }
      if (!off) {
        return;
      }
      void client.watchSessions().catch(() => {
        // No link: the list is listed again when it comes back.
      });
    },
  };
}
