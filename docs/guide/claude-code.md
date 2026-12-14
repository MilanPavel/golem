---
title: Claude Code in golem
description: See your Claude Code sessions in golem, answer their questions from golem or your iPhone, and continue an ended session. What golem reads, what it changes, and what it never does.
---

# Claude Code in golem

Many people run Claude Code in a terminal next to golem. golem can show those sessions in Sessions, answer their permission questions, and continue an ended session. The design is [ADR-065](../adr/065-claude-code-sessions.md).

golem reads what Claude Code already writes. It does not start Claude Code and does not own it. Only Claude Code is supported. Codex and OpenCode are not.

## What you see

Sessions from Claude Code show in Sessions with Claude's mark. They are read-only. The session grows while it runs in the terminal, because golem keeps reading its transcript file. Changes, Files, Checks and Todos work as in any other session.

This works without any setup in Claude Code. golem needs no hooks to show a session.

## Show its sessions in the list

The sessions panel starts with golem's own sessions, so Claude Code sessions are hidden at first. The panel says so under the list: `3 Claude Code sessions hidden`, with a **Show** button. Press it and they join the list.

You can also use the filter menu in the panel. **Source** has Everywhere, golem and Claude Code: Everywhere shows both, Claude Code shows only those. The row appears only when you have Claude Code sessions. The choice is kept in this browser. [The sessions panel](./web.md#the-sessions-panel) has the whole menu.

Two other things to know:

- **Show in Sessions** in Settings, then Claude Code, is the switch behind this one. When it is off, golem does not read Claude Code's transcripts at all, so there is nothing to show.
- **A group shows them anyway.** A Claude Code session you put in a group stays visible in that group, even when the list hides the rest. Move it from its `⋯` menu, or drag it.

golem looks for Claude Code's folder in this order:

1. `config_dir` in the `[claude_code]` section of `config.toml`
2. the `CLAUDE_CONFIG_DIR` environment variable
3. `~/.claude`

If yours is somewhere else, open Settings, then Claude Code, and use the **Change…** link to choose the folder. Or set it in `config.toml`:

```toml
[claude_code]
config_dir = "~/.claude-personal"
```

## Turn it on

Settings, then Claude Code, has these rows:

| Row | What it does |
|---|---|
| Show in Sessions | Lets golem read the Claude Code sessions. The sessions panel still hides them until you press **Show**, or choose Source in its filter menu. |
| Live status and questions | **Turn on** adds golem's hooks to Claude Code. |
| Answer its questions in golem | Shows Claude Code's permission questions in golem. |
| If nobody answers in golem | How long golem waits: 15 s, 30 s, 2 min or Never. The default is 30 s. |
| Send its questions to the iPhone | Sends the questions to your paired iPhone too. |
| Continue in | Which choice the switch starts on: Claude Code or golem. |

The Ready step of setup offers Claude Code as a card when it finds it. The card has the same two switches: show its sessions, and turn on live status and questions. The hooks stay off until you press the button.

## What goes into settings.json

**Turn on** adds one hook for each of five events to `settings.json` in Claude Code's folder:

- `SessionStart`
- `UserPromptSubmit`
- `PermissionRequest`
- `Stop`
- `SessionEnd`

Each entry runs `golem hook <Event>`. The events tell golem when a session works, waits, is idle or has ended. golem does not use `PreToolUse`, because it fires for every tool call, even when Claude Code would not ask.

Your other keys and hooks are left alone. The first time golem changes the file, it saves a copy next to it as `settings.json.golem-backup`.

To remove the hooks, press **Remove hooks** in the same row. That takes out only golem's entries. If golem is not running, the hook answers nothing and Claude Code asks in the terminal as usual. It never blocks Claude Code.

## Answer its questions

When Claude Code would ask for a permission, golem shows the question as an approval in the mirrored session. You answer it as any other approval: Allow once, Always allow or Deny. You can do this in the web app, the TUI or on the iPhone.

If nobody answers in golem, the wait ends and the terminal asks as usual. The wait is 30 seconds by default. Change it with **If nobody answers in golem**. With **Never**, golem holds the question until someone answers, and the terminal does not take over.

When the terminal answers, golem does not call it a denial. The question reads "Answered in the terminal".

## Continue an ended session

An ended session goes on in one of two ways. You choose each time.

| Choice | What happens |
|---|---|
| Claude Code | golem runs `claude -p --resume <id>` with your text. It is the same session. The new turns show in Sessions. The `claude` command must be on your PATH, and you must be logged in. |
| golem | golem copies the session into a new golem chat. Your text goes to any model you choose. |

The switch starts on **Continue in**, then on your last choice for that session.

golem refuses to continue a session that is open in a terminal. Two writers on one file would break it. Continue it in the terminal, or copy it to a golem chat.

## On the iPhone

Claude Code sessions are read-only on the phone. In place of a composer it says "Continue on your Mac".

A Claude Code question shows the folder's name after "Claude Code ·", and the command. Shell commands need Face ID to allow.

## What stays on the Mac

Transcripts can hold secrets from tool output.

- golem reads the transcript files and never writes to them.
- Transcripts stay on the Mac. The relay never carries a transcript.
- The phone gets the title, the folder and the command of a question. Nothing else.
- Serve mode shows no Claude Code sessions.

## Limits

- You cannot type into a session that is running in a terminal.
- Chats on claude.ai are not included. Only Claude Code sessions are.
- Only Claude Code. Codex and OpenCode are not supported.
- golem depends on Claude Code's transcript format. A line it cannot read is skipped.
