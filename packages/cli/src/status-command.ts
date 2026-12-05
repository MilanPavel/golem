import { connectGolem, resolveSocketPath } from "@golem/client/node";

import { formatStatus } from "./format-status.ts";
import { parseApproveArgs, parseStatusArgs } from "./status-watch.ts";
import { watchStatus } from "./status-watch-run.ts";

function connect(reconnect: boolean) {
  return connectGolem({
    socketPath: resolveSocketPath(),
    clientName: "cli",
    reconnect,
    connectTimeoutMs: 2_000,
    heartbeatMs: 30_000,
  });
}

function say(stream: NodeJS.WriteStream, text: string): void {
  stream.write(text.endsWith("\n") ? text : `${text}\n`);
}

/**
 * `golem status --json` and `golem status --watch --json`. The watch prints one JSON line when
 * something changes (see `WatchLine`) and runs until it is stopped; the desktop tray reads it.
 */
export async function runStatusFlags(given: readonly string[]): Promise<number> {
  const parsed = parseStatusArgs(given);
  if (parsed.kind === "error") {
    say(process.stderr, parsed.message);
    return 1;
  }
  if (parsed.kind === "watch") {
    const client = connect(true);
    const watch = watchStatus(client, (text) => process.stdout.write(text), Date.now);
    return new Promise<number>((done) => {
      const end = (): void => {
        watch.stop();
        client.close();
        done(0);
      };
      process.once("SIGINT", end);
      process.once("SIGTERM", end);
      // A tray that quit closes our stdout: stop instead of running on without it.
      process.stdout.once("error", end);
    });
  }
  const client = connect(false);
  try {
    const status = await client.status();
    say(process.stdout, parsed.kind === "json" ? JSON.stringify(status) : formatStatus(status));
    return 0;
  } catch (error) {
    say(process.stderr, error instanceof Error ? error.message : String(error));
    return 1;
  } finally {
    client.close();
  }
}

/** `golem approve <id> allow|deny`: answers one tool call that waits for the user, with `approval.respond`. */
export async function runApprove(given: readonly string[]): Promise<number> {
  const parsed = parseApproveArgs(given);
  if (parsed.kind === "error") {
    say(process.stderr, parsed.message);
    return 1;
  }
  const client = connect(false);
  try {
    await client.respondApproval(parsed.sessionId, parsed.callId, parsed.decision);
    say(process.stdout, `${parsed.decision === "allow" ? "allowed" : "denied"} ${parsed.callId}`);
    return 0;
  } catch (error) {
    say(process.stderr, error instanceof Error ? error.message : String(error));
    return 1;
  } finally {
    client.close();
  }
}
