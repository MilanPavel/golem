import { RpcError, SESSION_NOT_FOUND, type GolemClient } from "@golem/client";
import { createSessionStore, type Frame, type SessionStore } from "./session-store.ts";

export type SessionsClient = Pick<GolemClient, "onEvent" | "attachSession" | "detachSession">;

export type Sessions = {
  /** The store for `id`, attached from the start so the whole history replays. Idempotent. */
  open(id: string): SessionStore;
  /**
   * Done with `id` for now. The store stays attached and is kept, so opening it again is instant,
   * until `RECENT_SESSIONS` newer chats push it out. A chat that is gone is dropped at once.
   */
  close(id: string): void;
  get(id: string): SessionStore | undefined;
  /** Stop listening and drop every store. */
  stop(): void;
};

/** How many opened chats stay in memory, still attached. */
export const RECENT_SESSIONS = 8;

/**
 * The sessions this page has open. One client listener routes each event to its session's store.
 * A reconnect needs nothing here: the client attaches again from the last `seq` by itself.
 */
export function createSessions(client: SessionsClient, frame?: Frame): Sessions {
  // Oldest first. `open` moves a chat to the end.
  const stores = new Map<string, SessionStore>();
  const closed = new Set<string>();

  function drop(id: string): void {
    const store = stores.get(id);
    if (!store) {
      return;
    }
    stores.delete(id);
    closed.delete(id);
    store.dispose();
    client.detachSession(id).catch(() => undefined);
  }

  function evict(): void {
    for (const id of stores.keys()) {
      if (stores.size <= RECENT_SESSIONS) {
        return;
      }
      if (closed.has(id)) {
        drop(id);
      }
    }
  }

  const off = client.onEvent((event) => {
    stores.get(event.session_id)?.dispatch(event);
  });

  async function attach(id: string, store: SessionStore): Promise<void> {
    try {
      await client.attachSession(id);
      if (stores.get(id) === store) {
        store.setStatus("ready");
      }
    } catch (error) {
      if (error instanceof RpcError && error.code === SESSION_NOT_FOUND && stores.get(id) === store) {
        store.setStatus("gone");
        if (closed.has(id)) {
          drop(id);
        }
      }
      // Any other failure is the link going away. The client attaches again when it is back.
    }
  }

  return {
    open(id) {
      const existing = stores.get(id);
      if (existing) {
        stores.delete(id);
        stores.set(id, existing);
        closed.delete(id);
        return existing;
      }
      const store = createSessionStore(frame, `session ${id}`);
      stores.set(id, store);
      void attach(id, store);
      evict();
      return store;
    },
    close(id) {
      const store = stores.get(id);
      if (!store) {
        return;
      }
      if (store.getSnapshot().status === "gone") {
        drop(id);
        return;
      }
      closed.add(id);
      evict();
    },
    get: (id) => stores.get(id),
    stop() {
      off();
      for (const store of stores.values()) {
        store.dispose();
      }
      stores.clear();
      closed.clear();
    },
  };
}
