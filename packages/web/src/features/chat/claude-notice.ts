/**
 * Claude Code writes some user turns as XML-ish envelopes: a background task's
 * `<task-notification>` and a slash command's `<command-name>`. Shown raw they read as
 * markup, so the transcript turns them into short notices.
 */

export type ClaudeNotice =
  | { kind: "task"; status: string; summary: string }
  | { kind: "command"; command: string };

export type ParsedUserText = { notices: ClaudeNotice[]; text: string };

const TASK = /<task-notification>([\s\S]*?)<\/task-notification>/g;
const COMMAND = /<command-name>([\s\S]*?)<\/command-name>/;
const COMMAND_PARTS = /<command-(?:name|message|args)>[\s\S]*?<\/command-(?:name|message|args)>/g;
const REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>/g;

function tag(body: string, name: string): string {
  const match = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(body);
  return match?.[1]?.trim() ?? "";
}

/** Pulls the notices out of a user turn's text; what is left stays as the text. */
export function parseUserText(raw: string): ParsedUserText {
  if (!raw.includes("<")) return { notices: [], text: raw };
  const notices: ClaudeNotice[] = [];
  let text = raw.replace(TASK, (_, body: string) => {
    notices.push({ kind: "task", status: tag(body, "status") || "done", summary: tag(body, "summary") || "Background task finished" });
    return "";
  });
  const command = COMMAND.exec(text);
  if (command) {
    const name = command[1]?.trim() ?? "";
    const args = tag(text, "command-args");
    notices.push({ kind: "command", command: args ? `${name} ${args}` : name });
    text = text.replace(COMMAND_PARTS, "");
  }
  if (notices.length === 0) return { notices, text: raw };
  return { notices, text: text.replace(REMINDER, "").trim() };
}
