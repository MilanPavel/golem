# ADR-068: A file is stored once and sent as an id, and each model gets a reading it can take

**Date**: 2026-12-11
**Status**: proposed
**Deciders**: Milan Pavel

## Context

golem takes text only, on every client. You cannot give it a picture or a file. Phase 27 (#2488) changes that. Pictures come first, then files, then sound. The plan with the reasons is `golem-docs/inputs-plan.html`.

What the code does today:

- **The message has no other field.** `message.send` takes `text`, 1 to 100,000 characters, and nothing else for content (`MessageSendParams` in `packages/protocol/golem_protocol/commands.py`).
- **The wire is small.** One protocol line is at most 1 MiB (`MAX_LINE_BYTES` in `packages/daemon/golem/server/framing.py`). A relay frame is at most 32 KiB (`MAX_FRAME_BYTES` in `packages/relay/src/protocol.ts`). A phone photo is 3 to 5 MB, so it cannot ride inside a message.
- **The model call is text.** The user turn is a plain string. No client, no event, and no checkpoint has a place for bytes.
- **Many models cannot see.** golem runs many models, most of them small and local. Every model has a `vision` fact (`ModelFacts.vision` in `packages/daemon/golem/models/facts.py`), filled from Ollama's `/api/show` and from the price list. The router knows the trait `has_image`, and `pick.py` rejects a model that cannot see with "cannot read images". Nothing sets `has_image` yet.
- **There are roles for side jobs.** `Role` in `packages/daemon/golem/config.py` is `titles`, `summarise`, or `explore`, and `models/roles.py` picks a model for each.
- **One word is taken.** In the code, "attach" means a client following a session: `session.attach` ([ADR-007](007-attach-and-fan-out.md)) and the `Attachments` class in the client and in GolemKit.

## Decision

This record is the design of the whole phase. Stage A is decided and built first. Later stages are named here so that Stage A does not block them. Each later stage gets its own design when its wave starts, and may amend this record.

### The file store

A file is bytes on disk, kept once under their sha256, in `files/ab/abcdef…` in golem's data folder. The same screenshot sent twice is stored once. SQLite holds a `files` row: id, sha256, name, type, size, width, height, session, created. Bytes never go into SQLite.

- The type comes from the first bytes, never from the name or from what the client says.
- Width and height are read from the file head. The daemon adds no image package.
- A file is bound to a session by the first `message.send` that names it. A file that no message names is removed after 24 hours.
- A file lives as long as its session. Deleting the session deletes its files, unless another session holds the same bytes. A fork shares them. The upgrade copy of `golem.db` does not include the bytes.
- The limits are config keys: 20 MB a file, 10 files a message, 2 GB in all. At a limit golem says which one.

### Ids everywhere, bytes only at the model call

A message, an event, and the checkpoint hold a file id, never the bytes.

- The checkpoint stays small. LangGraph saves the whole message list at every step, and a picture in it would be saved again and again.
- The session can change model. Turn 1 may go to a vision model and turn 5 to a small local one. With an id, each call gets the form its model can take.
- Events stay small. Clients replay events when they reconnect, and the relay moves 32 KiB at a time.
- The trace stays honest. A model call records which form it sent.

Just before the request, golem swaps the id for the picture, the description, or the text. This is hydration, and it happens only at the model call.

### Readings

A reading is the form of a file that a given model can take: the picture itself, a description, or the file's text. A reading is made on demand, the first time a model needs it, and then kept. It is stored in a `readings` table with the file, the kind, the model that wrote it, the text, and the token count. It is reused for the rest of the session and after a restart.

A text reading is input from outside. It goes through the same untrusted-text wrapper as web pages and tool output.

### The reader

The reader is a new role, next to `titles`, `summarise`, and `explore`. It is a vision model that writes descriptions for models that cannot see. The default is the best local vision model that is ready. It is set in Settings › Models.

When a fixed model cannot see (D2), the reader writes the description. A notice under the composer says so before you send. One click uses a vision model for that turn. golem never switches the model without asking, and never blocks the send.

### Moving the bytes

The contract for Stage A:

```
file.begin    { name, size, session_id? }            -> { upload_id }
file.chunk    { upload_id, seq, data }               # base64, at most 256 KiB of bytes
file.commit   { upload_id }                          -> { file: FileInfo }
file.abort    { upload_id }
file.add_path { path, session_id? }                  -> { file: FileInfo }   # local connections only
file.fetch    { file_id, offset, length }            -> { data, eof }   # file.read is taken (a text file of a session folder)
FileInfo      { id, name, mime, size, width?, height? }

message.send  { ..., files: [file_id] }              # at most 10; text may be empty when files is not
user message event { ..., files: [FileInfo] }
model call (trace)  { ..., inputs: [{ file, form: "picture" | "description" | "text" | "note", tokens, by? }] }
```

- **Chunked calls** run on the connection every client already has: the Unix socket, the web gateway, and the relay. They need no new channel, and over the relay they stay inside the encrypted channel.
- **A local path** is a shortcut. The TUI and the desktop app run beside the daemon, so they pass a path and the daemon reads it. `file.add_path` is refused on a connection that is not local.
- `text` may be empty when `files` is not. Today `text` has `min_length=1`, and that rule changes in ticket 27.2.

### Who shrinks a picture

The client shrinks a picture to 1,568 px on the long side before it uploads (D4). The browser does it on a canvas. The original is not kept. Re-encoding also drops the location and camera data from a photo. The daemon only reads the size from the file head.

### Aging

A picture is tokens on every turn. When the window gets tight, the oldest pictures are swapped for their descriptions before any text is summarised (D5). The transcript still shows the picture. "Look again" sends the full picture once more. The context meter and the router's estimate count pictures. Today that estimate is characters divided by four, and a picture has no characters.

### Safety

- **A reading is untrusted text.** Text inside a picture can tell a model to do things. A vision model reads the picture directly, so no wrapper can sit in between. Approvals keep their job.
- **Local-only folders stay local.** In a local-only folder only a local model may see or describe a file. The bytes never leave this Mac.
- **Consent.** A picture follows the same rules as text. The existing consent for a paid model covers the first picture, and the question names it (D9).
- **SVG is never drawn.** An SVG is text. A picture is drawn in the UI only from bytes the daemon sniffed as PNG, JPEG, WebP or GIF. Files are served with their sniffed type and `nosniff`.
- **Pixel caps.** A cap on pixels as well as bytes, checked from the file head before anything decodes the file.
- **The first bytes decide the type.** A file named `.png` that is not a PNG is refused.

### The words

The UI says "picture" and "file". The protocol says `file.*` and `files`. The role is "reader" (D7).

golem does not say "attach" or "attachment". It is the usual word for this, but it already means a client following a session. A new `attach` in the protocol would make `session.attach` and `file.attach` look like one family.

### The nine decisions

Decided on 11 December 2026.

| | Question | Decision |
|---|---|---|
| D1 | What ships first | Pictures on the web, to vision models (Stage A) |
| D2 | A fixed model that cannot see | The reader describes the picture; a notice says so; one click uses the vision model for the turn |
| D3 | How bytes travel | Chunked calls on the existing connection; a path for local clients |
| D4 | Who shrinks | The client, to 1,568 px on the long side; the original is not kept |
| D5 | Old pictures | They age into descriptions when the window is tight |
| D6 | A file in a folder session | It stays in golem's store |
| D7 | Words | UI: "picture", "file". Protocol: `file.*`, `files`. The role: "reader" |
| D8 | Roadmap | This phase, Phase 27 |
| D9 | First picture to a paid model | The existing consent covers it and names the picture |

For D6: the model can save the file into the folder if you ask. golem never copies it there on its own, because that would change your repo without a word.

### What is decided now, and what comes later

| Stage | What | State |
|---|---|---|
| A | The store, the contract above, the model call, routing with `has_image`, the web composer and transcript, the context meter and trace | decided here |
| B | The reader role, the readings table, notices, text recognition on a screenshot, aging, a vision check case | the shape is decided here; the details are settled in the stage |
| C | Text files, PDF, tables | later; PDF text needs a new Python package, and the choice is open |
| D | TUI, iPhone, desktop app, relay | later; `file.add_path` and chunked upload are already in the contract |
| E | Tools that see: read a file, MCP picture results, helpers | later; the block shape per provider is settled by the spike (27.0.1) |
| F | Serve API, workflows, sound, docs | later; limits for Serve users are open |

The spike (27.0.1) measures the block shape each provider takes and the real token counts. If it shows that a provider needs another shape, the model-call code changes and the contract above does not.

## Alternatives Considered

### Alternative 1: The bytes inside the message

- **Pros**: One call. No store, no ids.
- **Cons**: A line holds 1 MiB and a relay frame holds 32 KiB, so a photo does not fit. The checkpoint would save the picture at every step. A session that changes model would send a picture to a model that cannot take it, and the call would fail.
- **Why not**: It breaks on the first phone photo, and it fixes the form of a file at the moment of sending.

### Alternative 2: An HTTP upload

- **Pros**: Fast for the browser. Streams large files.
- **Cons**: A second path with its own auth. The relay cannot carry it, so the phone would need a third path.
- **Why not**: Chunked calls work on all three transports with no new channel. If they turn out too slow, an HTTP upload can be added later for the gateway, and the file store does not change.

### Alternative 3: Shrinking in the daemon with Pillow

- **Pros**: One place, the same result for every client. It also covers the Serve API and files read by tools.
- **Cons**: A new package with native parts on three systems, and a change to `uv.lock`. The client would upload 4 MB over the relay before the daemon shrank it.
- **Why not**: The client shrinks, so the upload is about 300 KB and the daemon needs no new package. Pillow can come later for the Serve API and for tools, where there is no client to shrink.

### Alternative 4: Switching the model silently

- **Pros**: Simple. The picture always reaches a model that can see.
- **Cons**: It overrides a model you chose, and it can move a private picture to a paid model.
- **Why not**: golem informs and never overrides. The reader describes the picture, a notice says so, and one click uses the vision model for the turn.

## Consequences

### Positive

- The message, the event, and the checkpoint stay small, and a session can change model between turns.
- Some model always reads a picture. A text-only model gets a description marked as one.
- The same bytes are stored once, and a reading is made once.
- Every client uses the same six calls. The relay needs no change.
- The trace says which form each model got, and what it cost.

### Negative

- A new store on disk that grows. Shrinking, one copy by hash, removal with the session, and a size line in Settings limit it.
- The original is not kept, so "look again" cannot zoom past 1,568 px.
- A picture from a client that does not shrink (the Serve API, a tool) is not covered until Stage E and F.
- The protocol changes in three places (`message.send`, the user event, the model call), in one PR, with a minor version bump.
- `text` may now be empty, which changes a rule that clients and tests assume.

### Risks

- A small local vision model may describe badly. The text-only fallback is only as good as the reader. The notice names the model that wrote the description, and one click uses a better one.
- The `vision` fact comes from lists that are sometimes wrong. A model check case with a tiny picture of a word (Stage B) settles it.
- A text inside a picture can carry instructions to the model. Approvals and the untrusted wrapper limit the harm, but a vision model sees the picture directly.
- A 20 MB file is about 900 relay frames. The relay has rate limits, and ticket 27.22 tests the big case before Stage D ships.
- The token figures and the block shape per provider come from the providers' public rules, not from a run. The spike measures them.
