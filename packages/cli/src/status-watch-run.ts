import { mergeSummary, type GolemClient, type SessionSummary } from "@golem/client";

import { DOWN_LINE, formatWatchLine, loadedFact, routinesFact, watchLine, type Polled, type WatchLine } from "./status-watch.ts";

/** What the stream needs from the daemon connection: a fake stands in for it in the tests. */
export type WatchClient = Pick<GolemClient, "state" | "onState" | "onSessionSummary" | "watchSessions" | "status" | "listRoutines" | "loadedModels">;

/** Facts the daemon does not push are asked again this often while the watch runs. */
export const POLL_MS = 10_000;

/** The repeat timer: a fake stands in for it in the tests. Returns the stop. */
export type Every = (run: () => void, ms: number) => () => void;

const everyTimer: Every = (run, ms) => {
  const id = setInterval(run, ms);
  return () => clearInterval(id);
};

/**
 * Prints a line whenever the daemon, the running sessions, the items that need the user, the default
 * model or the next routines change, and nothing in between. One connection that stays: the client
 * reconnects by itself and lists again. The default model and the routines are asked again every
 * `POLL_MS`; both are plain reads (`daemon.status`, `routine.list`, `model.loaded`) that load no model and wake no engine.
 * A fact the daemon does not answer is left out of the line.
 */
export function watchStatus(client: WatchClient, write: (text: string) => void, now: () => number, every: Every = everyTimer): { stop(): void } {
  let index: readonly SessionSummary[] = [];
  let state = "";
  let connected = false;
  let polled: Polled = {};
  let stopPoll: (() => void) | undefined;
  let last = "";
  const emit = (line: WatchLine): void => {
    const text = formatWatchLine(line);
    if (text !== last) {
      last = text;
      write(text);
    }
  };
  const show = (): void => emit(connected ? watchLine(state, index, now(), polled) : DOWN_LINE);
  const poll = (): void => {
    void client
      .status()
      .then((status) => {
        connected = true;
        state = status.state;
        const ref = status.model_provider && status.model_name ? `${status.model_provider}/${status.model_name}` : undefined;
        polled = { ...polled, defaultModel: ref };
        show();
      })
      .catch(() => undefined);
    void client
      .listRoutines()
      .then((result) => {
        polled = { ...polled, routines: routinesFact(result.routines) };
        if (connected) show();
      })
      .catch(() => {
        polled = { ...polled, routines: undefined };
        if (connected) show();
      });
    // `model.loaded` only reads; serve mode and old daemons refuse it, and then the line has no list.
    void client
      .loadedModels()
      .then((result) => {
        polled = { ...polled, models: loadedFact(result.models) };
        if (connected) show();
      })
      .catch(() => {
        polled = { ...polled, models: undefined };
        if (connected) show();
      });
  };
  const stopPolling = (): void => {
    stopPoll?.();
    stopPoll = undefined;
  };
  const connect = (): void => {
    index = [];
    stopPolling();
    poll();
    stopPoll = every(poll, POLL_MS);
    void client.watchSessions().catch(() => undefined);
  };
  const offState = client.onState((next) => {
    if (next.status === "connected") {
      connect();
    } else {
      connected = false;
      index = [];
      polled = {};
      stopPolling();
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
      stopPolling();
      offState();
      offSummary();
    },
  };
}
