import { useId, useState } from "react";
import { actionErrorText } from "../../store/errors.ts";
import type { ClaudeHooksStatus, ClaudeSettings } from "../../store/claude.ts";
import { useClaudeHooks, useClaudeSettings, usePageActions } from "../../store/page-context.tsx";
import { Button } from "../../ui/button.tsx";
import { ProviderIcon } from "../../ui/provider-icons.tsx";
import { Switch } from "../settings/notifications-section.tsx";

export type ClaudeCardProps = {
  sessions: number;
  showSessions: boolean;
  hooksOn: boolean;
  /** The message of a failed call, or null. */
  error: string | null;
  onShowSessions: (on: boolean) => void;
  onHooks: (on: boolean) => void;
};

/** The offer of Claude Code on the Ready step. The hooks stay off unless the person presses the button. */
export function ClaudeCard({ sessions, showSessions, hooksOn, error, onShowSessions, onHooks }: ClaudeCardProps) {
  const showId = useId();
  return (
    <section aria-label="Claude Code" className="flex w-full flex-col gap-3 rounded-md border border-line bg-surface px-3.5 py-3 text-left">
      <h3 className="flex items-center gap-2 text-sm font-medium text-ink">
        <ProviderIcon provider="claude" aria-hidden="true" className="size-4" />
        <span>
          Claude Code found · {sessions} {sessions === 1 ? "session" : "sessions"}
        </span>
      </h3>
      <div className="flex items-center gap-3">
        <span id={showId} className="text-sm text-ink">
          Show its sessions in golem
        </span>
        <span className="ml-auto">
          <Switch labelledBy={showId} checked={showSessions} onToggle={() => onShowSessions(!showSessions)} />
        </span>
      </div>
      {hooksOn ? (
        <div className="flex items-center gap-3">
          <div className="flex flex-col">
            <span className="text-sm text-ink">Live status and questions</span>
            <span className="text-xs text-muted">golem&apos;s hooks are in Claude Code&apos;s settings.json</span>
          </div>
          <span className="ml-auto flex items-center gap-3">
            <span className="text-sm text-allow">On</span>
            <Button size="sm" kind="ghost" aria-label="Remove hooks" onClick={() => onHooks(false)}>
              Remove
            </Button>
          </span>
        </div>
      ) : (
        <div className="flex flex-col items-start gap-1">
          <Button size="sm" kind="primary" onClick={() => onHooks(true)}>
            Turn on live status and questions
          </Button>
          <span className="text-xs text-muted">adds golem&apos;s hooks to Claude Code&apos;s settings.json</span>
        </div>
      )}
      {error === null ? null : (
        <p role="alert" className="text-sm text-deny">
          {error}
        </p>
      )}
    </section>
  );
}

/** The card for a Claude Code that is found, on the page's own Claude queries, so Settings shows the same state. Nothing when it is not found or the check fails. */
export function ClaudeOffer() {
  const hooksQuery = useClaudeHooks();
  const settingsQuery = useClaudeSettings();
  const actions = usePageActions();
  const [error, setError] = useState<string | null>(null);
  const hooks: ClaudeHooksStatus | undefined = hooksQuery.data;
  if (hooksQuery.isError || hooks === undefined || !hooks.found) return null;
  const settings: ClaudeSettings = settingsQuery.data ?? {};

  async function run(work: () => Promise<unknown>, fallback: string): Promise<void> {
    try {
      await work();
      setError(null);
    } catch (failure) {
      setError(actionErrorText(failure, fallback));
    }
  }
  return (
    <ClaudeCard
      sessions={hooks.session_count ?? 0}
      showSessions={settings.show_sessions ?? true}
      hooksOn={hooks.installed === true}
      error={error}
      onShowSessions={(on) => void run(() => actions.setClaudeSettings({ ...settings, show_sessions: on }), "Could not save the setting.")}
      onHooks={(on) => void run(() => (on ? actions.installClaudeHooks() : actions.removeClaudeHooks()), "Could not change the hooks.")}
    />
  );
}
