import { serviceManager } from "@golem/client/node";

import type { DaemonStatus } from "../../protocol/gen/daemon-status.ts";

type Manager = ReturnType<typeof serviceManager>;

/** Where the service's own output is: launchd's log file, or the journal under systemd. */
export function serviceLogsHint(manager: Manager = serviceManager()): string {
  if (manager === "run-key") return "logs/golem.jsonl";
  return manager === "systemd" ? "journalctl --user -u golem-daemon" : "logs/launchd.stderr.log";
}

export type RestartWait = {
  /** `daemon.status`, or null while nothing answers. */
  readStatus: () => Promise<DaemonStatus | null>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  timeoutMs: number;
  pollMs: number;
  /** True once waiting is pointless, such as when the daemon being waited for exited. */
  giveUp?: () => boolean;
};

/**
 * Waits for a daemon other than `previousPid` to answer and be running.
 * The old one can still answer while it drains, so its pid does not count.
 */
export async function awaitRestart(
  previousPid: number | null,
  wait: RestartWait,
): Promise<DaemonStatus | null> {
  const deadline = wait.now() + wait.timeoutMs;
  for (;;) {
    const status = await wait.readStatus();
    if (status !== null && status.pid !== previousPid && status.state === "running") {
      return status;
    }
    if (wait.now() >= deadline || wait.giveUp?.() === true) {
      return null;
    }
    await wait.sleep(wait.pollMs);
  }
}

export function formatRestarted(status: DaemonStatus | null, timeoutMs: number, manager: Manager = serviceManager()): string {
  if (status === null) {
    const seconds = Math.round(timeoutMs / 1000);
    return `the daemon did not come back within ${seconds} s; see golem daemon logs and ${serviceLogsHint(manager)}`;
  }
  return `daemon ${status.version} is running (pid ${status.pid})`;
}
