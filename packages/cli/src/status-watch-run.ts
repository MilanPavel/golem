import { mergeSummary, type GolemClient, type SessionSummary } from "@golem/client";

import { DOWN_LINE, formatWatchLine, watchLine, type WatchLine } from "./status-watch.ts";

/** What the stream needs from the daemon connection: a fake stands in for it in the tests. */
export type WatchClient = Pick<GolemClient, "state" | "onState" | "onSessionSummary" | "watchSessions" | "status">;

/**
 * Prints a line whenever the daemon, the running count or the items that need the user change, and
 * nothing in between. One connection that stays: the client reconnects by itself and lists again.
 */
export function watchStatus(client: WatchClient, write: (text: string) => void, now: () => number): { stop(): void } {
  let index: readonly SessionSummary[] = [];
  let state = "";
  let connected = false;
  let last = "";
  const emit = (line: WatchLine): void => {
    const text = formatWatchLine(line);
    if (text !== last) {
      last = text;
      write(text);
    }
  };
  const show = (): void => emit(connected ? watchLine(state, index, now()) : DOWN_LINE);
  const connect = (): void => {
    index = [];
    void client
      .status()
      .then((status) => {
        connected = true;
        state = status.state;
        show();
      })
      .catch(() => undefined);
    void client.watchSessions().catch(() => undefined);
  };
  const offState = client.onState((next) => {
    if (next.status === "connected") {
      connect();
    } else {
      connected = false;
      index = [];
      show();
    }
  });
  const offSummary = client.onSessionSummary((summary) => {
    index = mergeSummary(index, summary);
    if (connected) show();
  });
  emit(DOWN_LINE);
  if (client.state.status === "connected") connect();
  return {
    stop(): void {
      offState();
      offSummary();
    },
  };
}
