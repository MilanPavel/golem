# ADR-065: Claude Code sessions are mirrored into golem as read-only sessions

**Date**: 2026-12-04
**Status**: proposed
**Deciders**: Milan Pavel

## Context

Many people run Claude Code in a terminal next to golem. Phase 24 ([#2262](https://github.com/MilanPavel/golem/issues/2262)) shows those sessions in golem's Sessions, live, and lets you answer Claude Code's permission questions from golem or the iPhone. An ended session can be continued.

Four things were open before any code:

- How a Claude Code session gets into golem. golem could start Claude Code itself and own the process. Or it could read what Claude Code already writes.
- What a client sees. The web app, the TUI and the iPhone already show golem sessions. A second kind of screen for another tool would be three more pieces of work.
- How golem learns what is happening now. A transcript file shows the past. It does not say that a question waits for you.
- How an ended session goes on.

Claude Code writes each session as a JSONL file under `~/.claude*/projects/`. It also runs hooks: small commands that get a JSON event on stdin and may answer on stdout. The idea for this phase comes from AgentBus (github.com/staysup/agentbus, FSL license). Only its ideas are used, no code.

## Decision

### Mirror, do not own

golem reads Claude Code's transcripts and mirrors each one into its own store as a session with `origin = "claude-code"`.

- The session is **read-only**. golem never writes to a Claude Code transcript. It only reads `~/.claude*/projects/**.jsonl`.
- The transcript is translated into golem's own `ChatEvent`s (step 24.2). So the web app, the TUI and the iPhone reuse their transcript, Changes, Files, Checks, Todos and approval code. No client learns Claude Code's file format.
- The mirror grows while the session runs in a terminal, because golem keeps reading the file.
- Without the hooks golem still shows every session, from the files alone. It only has no live questions.

### The protocol

`SessionSummary.origin` may be `"claude-code"`. A new optional field `SessionSummary.external` says where the session came from. It is null for every other session.

| `external` field | Meaning |
|---|---|
| `tool` | `"claude-code"`. Other tools come in a later phase. |
| `source_id` | Claude Code's own session id. |
| `transcript_path` | The file golem reads. |
| `cwd` | The folder Claude Code ran in. |
| `live` | `working`, `waiting`, `idle` or `ended`. |
| `read_only` | True while golem may not write to the session. |
| `last_via` | The last Continue choice for this session, or null. |

New methods:

| Method | Access | Meaning |
|---|---|---|
| `claude.hook` | local | One hook event. Params: the event name and the hook's stdin JSON. Result: an optional decision (`allow`, `deny`, `ask`) and a message. |
| `claude.settings.get`, `claude.settings.set` | browser | The `[claude_code]` section. Step 24.4 owns the section. Its keys are `show_sessions`, `config_dir`, `answer_questions`, `send_to_phone`, `continue_in` and `wait_seconds`. |
| `claude.hooks.status`, `claude.hooks.install`, `claude.hooks.remove` | browser | Whether golem's hooks are in Claude Code's settings file, and adding or taking them out. |
| `claude.continue` | device | Go on with an ended session. Params: `session_id`, `text`, `via` (`claude-code` or `golem`) and an optional `model_profile`. Result: `session_id`. |

`claude.hook` is local because only `golem hook`, on the Unix socket, calls it. `claude.continue` is `device` so the iPhone can use it. The other `claude.*` methods change settings files, so they are for the browser and not for a phone.

Until its ticket lands, each handler answers one error: code `-32029` with `data.reason = "not_ready"`.

### Hooks report live state and carry questions

An optional hook command, `golem hook` (step 24.6), forwards each event to the daemon with `claude.hook`.

- Events tell golem when a session works, waits, is idle or has ended. That is `external.live`.
- A **permission question** comes in `PermissionRequest`, not `PreToolUse`. The question becomes an approval in the mirrored session, so every client answers it with the code it already has: Allow once, Always allow, Deny.
- If nobody answers in time, golem answers `ask` and the terminal asks as usual. The wait is 30 seconds by default (`wait_seconds`: 15, 30, 120, or 0 for "Never"). With "Never" golem holds the question until someone answers, and the terminal never takes over.
- A hook that cannot reach the daemon must not block Claude Code. It answers nothing, and the terminal asks.

### Continue is a visible choice

An ended session goes on in one of two ways, and the person picks each time:

- **In Claude Code.** golem runs `claude -p --resume <id>` with the text. The session stays the same, and the new turns appear in the mirror like any others.
- **In golem.** The session is copied into a new golem chat, and the text goes to any model. The result is the id of the new chat.

The setting `continue_in` only says which one the switch starts on. `external.last_via` remembers the last choice for each session, and the switch starts there.

A session open in a terminal cannot be typed into from golem. That needs golem to start Claude Code itself, and it is not in this phase.

### What stays on the Mac

Transcripts can hold secrets from tool output.

- `transcript_path` and `cwd` are for the daemon and the local pages. They are not sent through the relay.
- Nothing from a transcript leaves the Mac through the relay except what a ticket names. Step 24.12 names what the iPhone gets.
- golem reads the files and never writes them.

## Alternatives Considered

### Alternative 1: Own the process (the AgentBus way)

- **Pros**: golem could type into a session, and it would know the state without hooks.
- **Cons**: Only sessions started from golem would show up. The sessions you start in a terminal, which are the point, would be lost. People would have to change how they start Claude Code.
- **Why not**: Mirroring works with what people already do. Owning the process can come later, next to the mirror.

### Alternative 2: A separate screen for each other tool

- **Pros**: Each tool's own words and shapes would show exactly.
- **Cons**: Three clients, each with a new transcript and approval screen, for each tool.
- **Why not**: One translation in the daemon is cheaper than a new screen in every client.

### Alternative 3: Watch the files only, with no hooks

- **Pros**: Nothing to install in Claude Code.
- **Cons**: No live state, and no way to answer a question from golem.
- **Why not**: Hooks stay optional. Files are the base, and hooks add the live part.

### Alternative 4: Use `PreToolUse` for questions

- **Pros**: It runs for every tool call.
- **Cons**: It runs even when Claude Code would not ask, so golem would ask about things the terminal would have allowed.
- **Why not**: `PermissionRequest` fires only when Claude Code would ask.

## Consequences

### Positive

- Every client gets Claude Code sessions with little new code.
- Sessions from a terminal work with no change in how people use Claude Code.
- The hooks are optional and can be removed in one call.

### Negative

- A session is read-only in golem. You cannot type into one that is open in a terminal.
- golem depends on Claude Code's transcript format, which Anthropic can change.
- A continue in Claude Code needs the `claude` command on the PATH.

### Risks

| Risk | Handling |
|---|---|
| The transcript format changes | One reader (step 24.2) with tests on real samples. A line it cannot read is skipped, never fatal. |
| A secret in a transcript leaves the Mac | The paths and the files stay local. A ticket must name each field it sends through the relay. |
| A hook blocks Claude Code | The hook has a time limit and answers nothing when the daemon is not there. |
| golem writes to a transcript by mistake | The reader opens files read-only, and a test checks that no code path writes there. |

## References

- Phase 24 ([#2262](https://github.com/MilanPavel/golem/issues/2262)), this step ([#2249](https://github.com/MilanPavel/golem/issues/2249))
- [ADR-050](050-routines-and-headless-sessions.md), [ADR-051](051-relay-and-pairing.md), [ADR-059](059-helpers-are-child-sessions.md)
- Mock (on the maintainer's Mac): `golem-docs/mocks/claude-sessions/draft2.html`
