import { useEffect, useRef, useState } from "react";
import { mergeSummary, type GolemClient, type SessionSummary } from "@golem/client";

/** The list without the mirrored Claude Code rows (`external` set), for `[claude_code] show_sessions = false`. */
export function dropMirrored(sessions: readonly SessionSummary[]): readonly SessionSummary[] {
  return sessions.some((summary) => summary.external != null) ? sessions.filter((summary) => summary.external == null) : sessions;
}

/**
 * Every session, newest activity first, kept current by `session.summary`.
 *
 * Watching starts on the first connect. After a reconnect the client lists and
 * watches again by itself.
 *
 * `showClaude` follows `[claude_code] show_sessions`: off drops the mirrored rows at once (the
 * daemon only stops pushing new ones), on lists again so they come back.
 */
export function useSessionIndex(client: GolemClient, connected: boolean, showClaude = true): readonly SessionSummary[] {
  const [sessions, setSessions] = useState<readonly SessionSummary[]>([]);
  const watching = useRef(false);

  useEffect(() => {
    return client.onSessionSummary((summary) => {
      setSessions((current) => mergeSummary(current, summary));
    });
  }, [client]);

  const wasShowing = useRef(showClaude);
  useEffect(() => {
    if (!showClaude) {
      setSessions(dropMirrored);
    } else if (!wasShowing.current && watching.current) {
      void client.watchSessions().catch(() => undefined);
    }
    wasShowing.current = showClaude;
  }, [client, showClaude]);

  useEffect(() => {
    if (!connected || watching.current) {
      return;
    }
    watching.current = true;
    void client.watchSessions().catch(() => {
      watching.current = false;
    });
  }, [client, connected]);

  return sessions;
}
