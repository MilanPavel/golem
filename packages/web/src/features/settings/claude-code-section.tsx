import { useState } from "react";
import { actionErrorText } from "../../store/errors.ts";
import { isClaudeNotReady, type ClaudeHooksStatus, type ClaudeSettings } from "../../store/claude.ts";
import { useClaudeHooks, useClaudeSettings, usePageActions } from "../../store/page-context.tsx";
import { Button } from "../../ui/button.tsx";
import { Code } from "../../ui/code.tsx";
import { Input } from "../../ui/input.tsx";
import { ProviderIcon } from "../../ui/provider-icons.tsx";
import { Row, Segmented, Switch } from "./notifications-section.tsx";

/** The Claude mark as a section icon. */
export function ClaudeCodeIcon(props: React.ComponentProps<"svg">) {
  return <ProviderIcon provider="claude" {...props} />;
}

const WAITS = [
  { seconds: 15, label: "15 s" },
  { seconds: 30, label: "30 s" },
  { seconds: 120, label: "2 min" },
  { seconds: 0, label: "Never" },
] as const;

const CONTINUE_IN = [
  { value: "claude-code", label: "Claude Code" },
  { value: "golem", label: "golem" },
] as const;

export const DEFAULTS: Required<Omit<ClaudeSettings, "config_dir">> & { config_dir: string | null } = {
  show_sessions: true,
  config_dir: null,
  answer_questions: false,
  send_to_phone: false,
  continue_in: "claude-code",
  wait_seconds: 30,
};

export const NOT_READY_NOTE = "golem cannot read these settings yet. The values shown are the defaults.";

export type ClaudeCodeViewProps = {
  settings: Required<ClaudeSettings>;
  /** What the hooks check found, or null while it is unknown. */
  hooks: ClaudeHooksStatus | null;
  /** A quiet line under the intro, or null. */
  note: string | null;
  /** The message of a failed call, or null. */
  error: string | null;
  onChange: (patch: ClaudeSettings) => void;
  onHooks: (on: boolean) => void;
};

function sessionsText(count: number): string {
  return `${count} ${count === 1 ? "session" : "sessions"}`;
}

/** The folder of a settings file, with `~` for the home folder. Null when the daemon named no file. */
export function folderOf(settingsPath: string | null | undefined): string | null {
  if (settingsPath === null || settingsPath === undefined || settingsPath === "") return null;
  const cut = settingsPath.lastIndexOf("/");
  const folder = cut > 0 ? settingsPath.slice(0, cut) : settingsPath;
  return folder.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, "~");
}

/** The first card of the page: is Claude Code here, where, and how many sessions. A Change… button, or the not-found state, opens a field for another folder. */
export function Found({ settings, hooks, onChange }: Pick<ClaudeCodeViewProps, "settings" | "hooks" | "onChange">) {
  const read = folderOf(hooks?.settings_path) ?? settings.config_dir ?? "~/.claude";
  const [folder, setFolder] = useState(settings.config_dir ?? (hooks?.found === true ? read : ""));
  const [editing, setEditing] = useState(false);
  if (hooks === null) return <p className="text-sm text-muted">Looking for Claude Code…</p>;
  const open = !hooks.found || editing;
  const fromEnv = hooks.found && settings.config_dir === null && read !== "~/.claude";
  const save = () => {
    onChange({ config_dir: folder.trim() === "" ? null : folder.trim() });
    setEditing(false);
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="text-sm text-ink">
          <span className={hooks.found ? "font-medium text-allow" : "font-medium text-wait"}>{hooks.found ? "Found" : "Not found"}</span>
          {hooks.found ? (
            <>
              {" · "}
              <Code>{read}</Code>
              {fromEnv ? (
                <>
                  {" from "}
                  <Code>CLAUDE_CONFIG_DIR</Code>
                </>
              ) : null}
              {" · "}
              {sessionsText(hooks.session_count ?? 0)}
            </>
          ) : null}
        </p>
        {hooks.found && !editing ? (
          <Button size="sm" onClick={() => setEditing(true)}>
            Change…
          </Button>
        ) : null}
      </div>
      {hooks.found ? null : (
        <p className="text-xs text-muted">
          golem looks in <Code>CLAUDE_CONFIG_DIR</Code> or <Code>~/.claude</Code>. If yours is somewhere else, set the folder here.
        </p>
      )}
      {open ? (
        <form
          className="flex max-w-column items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <Input aria-label="Claude Code folder" placeholder="~/.claude" value={folder} onChange={(event) => setFolder(event.target.value)} />
          <Button type="submit" size="sm">
            Use this folder
          </Button>
          {editing ? (
            <Button
              size="sm"
              kind="ghost"
              onClick={() => {
                setEditing(false);
                setFolder(settings.config_dir ?? read);
              }}
            >
              Cancel
            </Button>
          ) : null}
        </form>
      ) : null}
      {editing ? <p className="text-xs text-muted">Leave it empty to go back to CLAUDE_CONFIG_DIR or ~/.claude. Sessions from another folder are hidden, not deleted.</p> : null}
    </div>
  );
}

/** What the page shows of `[claude_code]` and the hooks. Apart from the hooks, so the gallery can show it. */
export function ClaudeCodeView({ settings, hooks, note, error, onChange, onHooks }: ClaudeCodeViewProps) {
  const installed = hooks?.installed === true;
  return (
    <div className="flex max-w-column flex-col">
      <p className="text-sm text-muted">Sessions from Claude Code, the coding agent you run in a terminal, show in Sessions with its mark, once you choose to show them.</p>
      {note === null ? null : (
        <p role="status" className="mt-2 text-xs text-faint">
          {note}
        </p>
      )}
      {error === null ? null : (
        <p role="alert" className="mt-2 text-sm text-deny">
          {error}
        </p>
      )}

      <div data-setting="found" className="py-2">
        <Found key={`${hooks?.found ?? "?"}-${settings.config_dir ?? ""}`} settings={settings} hooks={hooks} onChange={onChange} />
      </div>
      <ul aria-label="Claude Code" data-setting="show in sessions">
        <Row
          label="Show in Sessions"
          labelId="claude-show"
          control={<Switch labelledBy="claude-show" checked={settings.show_sessions} onToggle={() => onChange({ show_sessions: !settings.show_sessions })} />}
        >
          Read the transcripts on this Mac. golem never changes them. The list hides them until you choose to show them.
        </Row>
        <Row
          label="Live status and questions"
          labelId="claude-hooks"
          control={
            installed ? (
              <>
                <span className="text-sm text-allow">On</span>
                <Button size="sm" kind="ghost" aria-label="Remove hooks" onClick={() => onHooks(false)}>
                  Remove
                </Button>
              </>
            ) : (
              <Button size="sm" kind="primary" aria-label="Turn on hooks" onClick={() => onHooks(true)}>
                Turn on
              </Button>
            )
          }
        >
          {installed ? (
            <>
              Hooks are in Claude Code&apos;s <Code>settings.json</Code>. Hooks are per folder.
            </>
          ) : (
            <>
              Adds golem&apos;s hooks to Claude Code&apos;s <Code>settings.json</Code>. A backup is kept. Hooks are per folder.
            </>
          )}
        </Row>
        <Row
          label="Answer its questions in golem"
          labelId="claude-answer"
          control={<Switch labelledBy="claude-answer" checked={settings.answer_questions} onToggle={() => onChange({ answer_questions: !settings.answer_questions })} />}
        >
          From the session, the Inbox or the iPhone. Needs the hooks.
        </Row>
        <Row
          label="If nobody answers in golem"
          labelId="claude-wait"
          control={
            <Segmented
              label="If nobody answers in golem"
              choices={WAITS.map((item) => item.label)}
              checked={WAITS.find((item) => item.seconds === settings.wait_seconds)?.label ?? ""}
              onPick={(label) => {
                const next = WAITS.find((item) => item.label === label);
                if (next !== undefined && next.seconds !== settings.wait_seconds) onChange({ wait_seconds: next.seconds });
              }}
            />
          }
        >
          Then the terminal asks as usual. Never means golem holds the question until it is answered.
        </Row>
        <Row
          label="Send its questions to the iPhone"
          labelId="claude-phone"
          control={<Switch labelledBy="claude-phone" checked={settings.send_to_phone} onToggle={() => onChange({ send_to_phone: !settings.send_to_phone })} />}
        >
          Title, folder and the command. Never the transcript.
        </Row>
        <Row
          label="Continue in"
          labelId="claude-continue"
          control={
            <Segmented
              label="Continue in"
              choices={CONTINUE_IN.map((item) => item.label)}
              checked={CONTINUE_IN.find((item) => item.value === settings.continue_in)?.label ?? ""}
              onPick={(label) => {
                const next = CONTINUE_IN.find((item) => item.label === label);
                if (next !== undefined && next.value !== settings.continue_in) onChange({ continue_in: next.value });
              }}
            />
          }
        >
          Where Continue starts: in the same Claude Code session, or in a new golem chat.
        </Row>
      </ul>

      <p className="mt-4 border-t border-line pt-3 text-xs text-muted">
        Transcripts stay on this Mac. golem reads <Code>~/.claude*/projects</Code> and never writes to it. Nothing from a transcript goes to your iPhone except the question you turn on above.
      </p>
    </div>
  );
}

/** Settings › Claude Code: the switches of ADR-065 and the hooks. Each change saves on its own. A daemon that is not ready shows the defaults and a quiet note. */
export function ClaudeCodeSection() {
  const settingsQuery = useClaudeSettings();
  const hooksQuery = useClaudeHooks();
  const actions = usePageActions();
  const [error, setError] = useState<string | null>(null);

  async function run(work: () => Promise<unknown>, fallback: string): Promise<void> {
    try {
      await work();
      setError(null);
    } catch (failure) {
      setError(actionErrorText(failure, fallback));
    }
  }

  const notReady = isClaudeNotReady(settingsQuery.error) || isClaudeNotReady(hooksQuery.error);
  if (settingsQuery.data === undefined && !settingsQuery.isError) return <p className="text-sm text-muted">Loading…</p>;
  const settings = { ...DEFAULTS, ...settingsQuery.data } as Required<ClaudeSettings>;
  const failed = settingsQuery.isError && !notReady;
  const note = notReady ? NOT_READY_NOTE : failed ? actionErrorText(settingsQuery.error, "Could not read the Claude Code settings.") : null;
  return (
    <ClaudeCodeView
      settings={settings}
      hooks={hooksQuery.data ?? (hooksQuery.isError ? { found: false, installed: false } : null)}
      note={note}
      error={error}
      onChange={(patch) => void run(() => actions.setClaudeSettings(patch), "Could not save the settings.")}
      onHooks={(on) => void run(() => (on ? actions.installClaudeHooks() : actions.removeClaudeHooks()), "Could not change the hooks.")}
    />
  );
}
