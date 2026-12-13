# Architecture Decision Records

An Architecture Decision Record (ADR) is a short note of one choice: what was decided, what else was considered, and what the code does with that choice today.

| ADR | Title | Status | Date |
|-----|-------|--------|------|
| [001](001-process-split.md) | One long-running process, clients that only attach | accepted | 2026-10-05 |
| [002](002-langgraph-boundary.md) | The graph library only runs graphs | accepted | 2026-10-05 |
| [003](003-protocol.md) | One Python model, generated TypeScript | accepted | 2026-10-05 |
| [004](004-pid-lock.md) | A flock on the pid file owns the socket | accepted | 2026-10-06 |
| [005](005-client-package.md) | One TypeScript client, and that client owns the golem command | accepted | 2026-10-06 |
| [006](006-checkpoint-continuity.md) | The checkpoint is the chat's memory | accepted | 2026-10-07 |
| [007](007-attach-and-fan-out.md) | A connection sees only the sessions it attached | accepted | 2026-10-14 |
| [008](008-cancellation.md) | A cancelled run keeps what it said | accepted | 2026-10-14 |
| [009](009-session-list.md) | The session list has its own notification | accepted | 2026-10-15 |
| [010](010-fork.md) | A fork is cut from the checkpoint history | accepted | 2026-10-15 |
| [011](011-tools.md) | Tools run in golem's own node, inside the session folder | accepted | 2026-10-19 |
| [012](012-permission-rules.md) | Tool rules: first match wins, and a project cannot allow itself | accepted | 2026-10-19 |
| [013](013-approvals.md) | An approval is an interrupt, and the waiting run has no task | accepted | 2026-10-19 |
| [014](014-shell-sandbox.md) | The shell runs under sandbox-exec, or not at all | accepted | 2026-10-19 |
| [015](015-write-tools.md) | A file change is planned, shown as a diff, and applied only as shown | accepted | 2026-10-20 |
| [016](016-artifacts.md) | Big tool output is an artifact in golem.db, and the model reads it in pages | accepted | 2026-10-20 |
| [017](017-web-fetch.md) | web_fetch asks per host, refuses private addresses, and returns data | accepted | 2026-10-20 |
| [018](018-tool-state-updates.md) | A tool returns a state update, and the node applies only the keys it allows | accepted | 2026-10-20 |
| [019](019-single-binary.md) | The `golem` command is one bun binary | accepted | 2026-10-20 |
| [020](020-safe-upgrades.md) | An upgrade copies a database first, and a newer one is refused with a way back | accepted | 2026-10-21 |
| [021](021-release-signing.md) | Releases are signed with one self-signed certificate, and published only after a clean runner checks them | accepted | 2026-10-21 |
| [022](022-homebrew-tap.md) | Homebrew installs the signed release unchanged, from a tap the release workflow keeps up to date | accepted | 2026-10-22 |
| [023](023-mcp-client.md) | MCP servers run under golem's own small client, and their tools ask first | accepted | 2026-10-23 |
| [024](024-commits-prs-releases.md) | Conventional commits reach main as squashed pull requests, and git-cliff turns them into the release notes | accepted | 2026-10-23 |
| [025](025-skill-sources.md) | Skills come from the project, then the user, then golem, and a broken one never wins a name | accepted | 2026-10-25 |
| [026](026-local-model-server.md) | golem starts a local Ollama when it needs one, and stops only the one it started | accepted | 2026-10-27 |
| [027](027-terminal-tab-status.md) | The tab shows golem's state with escape sequences, and iTerm2 gets its own | accepted | 2026-10-28 |
| [028](028-web-gateway.md) | A browser reaches the daemon only through a strict gateway in the golem binary | accepted, amended 2026-11-12 | 2026-10-31 |
| [029](029-web-stack.md) | The web UI is React and Vite, styled only through golem's own Tailwind tokens | accepted | 2026-10-31 |
| [030](030-skill-read-roots.md) | The folder of a skill the session ran is a read root, never a write root | accepted | 2026-10-31 |
| [031](031-system-prompt.md) | The system prompt is built for each model call, and never stored | accepted | 2026-11-01 |
| [032](032-pinned-skills.md) | Pinned skills live in the session record, not in graph state | accepted | 2026-11-01 |
| [033](033-golem-offers-to-start-the-service.md) | `golem` offers to start the service when nothing answers, and launchd still owns it | accepted | 2026-11-01 |
| [034](034-docs-site.md) | The docs are a VitePress site over `docs/`, published to GitHub Pages | accepted | 2026-11-01 |
| [035](035-daemon-installs-ollama.md) | The daemon installs Ollama, Node, and uv, and checks a key before it stores it | accepted | 2026-11-03 |
| [036](036-setup-window-asks-for-the-service.md) | The setup window asks for the service, inside the chat screen | accepted | 2026-11-03 |
| [037](037-browser-manages-mcp-and-config.md) | The browser manages MCP servers and `config.toml`, but cannot move a secret or widen trust | accepted | 2026-11-05 |
| [038](038-shell-unsandboxed.md) | A command you approve may run outside the sandbox, as a tool of its own | accepted | 2026-11-06 |
| [039](039-web-setup-as-pages.md) | The browser sets up golem on pages, not in a dialog | accepted | 2026-11-06 |
| [040](040-browser-lists-home-folders.md) | The browser may list folders under your home | accepted | 2026-11-06 |
| [041](041-session-trace.md) | golem records a trace of each session and shows it in the browser | accepted | 2026-11-07 |
| [042](042-roadmap-in-issues.md) | The plan lives in GitHub issues and Project 1, not in a file | accepted | 2026-11-09 |
| [043](043-ollama-context-window.md) | golem finds the context window of a local model from what Ollama says, and never sends a `num_ctx` nobody asked for | accepted | 2026-11-09 |
| [044](044-recover-text-tool-calls.md) | golem recovers tool calls a model writes as text | accepted | 2026-11-10 |
| [045](045-thinking.md) | golem keeps a model's thinking, shows it as one line, and never sends it back | accepted | 2026-11-10 |
| [046](046-web-search.md) | `web_search` asks DuckDuckGo's HTML page first, behind a provider setting | accepted | 2026-11-10 |
| [047](047-permission-modes.md) | Permission modes change only the built-in defaults: careful, balanced, and autopilot | accepted | 2026-11-11 |
| [048](048-mcp-read-only-tools.md) | An MCP server's read-only tools can run without asking, if you trust that server | accepted | 2026-11-11 |
| [049](049-mcp-oauth.md) | A hosted MCP server signs in with OAuth, through a loopback listener in the daemon | accepted | 2026-11-08 |
| [050](050-routines-and-headless-sessions.md) | A routine fires a headless session; `runs` stay agent turns, `routine_runs` are firings | accepted, amended 2026-11-13 | 2026-11-13 |
| [051](051-relay-and-pairing.md) | A phone reaches the Mac through a relay that sees only ciphertext | accepted | 2026-11-13 |
| [052](052-iphone-app.md) | The iPhone app is SwiftUI on iOS 17 over a shared GolemKit package, and may save "Always allow" with Face ID | accepted | 2026-11-13 |
| [053](053-golem-opens-the-web.md) | `golem` opens the web UI, and `golem tui` opens the terminal chat | accepted | 2026-11-14 |
| [054](054-browser-edits-skills.md) | The browser edits user skills, and project skills only in a trusted project; writing a skill never trusts it | accepted | 2026-11-14 |
| [055](055-model-routing.md) | golem picks a model by fixed rules: three tiers, a route mode per session, and caps on spending | accepted | 2026-11-14 |
| [056](056-planned-window-and-context-view.md) | golem plans the window of a local model, and sends a view of the history, never a shorter history | accepted | 2026-11-14 |
| [057](057-change-set.md) | golem keeps a snapshot of every file it changes, and undo is a new change | accepted | 2026-11-15 |
| [058](058-child-runs.md) | A helper is a child run on its own thread, with its steps in the parent's log | superseded by 059 | 2026-11-15 |
| [059](059-helpers-are-child-sessions.md) | A helper is a headless session with a parent, started for a reason, never by habit | accepted | 2026-11-19 |
| [060](060-dispatcher-and-engine-profile.md) | One dispatcher decides how many model calls run at once, and every wait has a named reason | proposed | 2026-11-19 |
| [061](061-memory.md) | golem keeps long-term memory in `memory.db`, recalls it inside a small budget, and never sends it somewhere less private than the chat | proposed | 2026-11-19 |
| [062](062-workflows.md) | Workflows on `golem.workflow`: your code decides the order, golem keeps every step | proposed | 2026-11-24 |
| [063](063-data-engine.md) | SQL over your files runs in DuckDB in a worker process, read-only by construction, with its extensions installed once | proposed | 2026-11-26 |
| [064](064-serve-mode.md) | Serve mode: one app per deployment, runs before chat, and an HTTP API that is a profile of existing standards | proposed | 2026-11-29 |
| [065](065-claude-code-sessions.md) | Claude Code sessions are mirrored into golem as read-only sessions | proposed | 2026-12-04 |
| [066](066-desktop-app.md) | The desktop app is a Tauri shell around the unchanged release tree, and installs without admin rights | proposed | 2026-12-05 |
| [067](067-windows-transport-and-service.md) | On Windows the daemon listens on loopback TCP behind a token file, and an HKCU Run entry starts it | proposed | 2026-12-05 |
| [068](068-inputs.md) | A file is stored once and sent as an id, and each model gets a reading it can take | proposed | 2026-12-11 |
| [069](069-session-groups.md) | Groups of sessions live in the daemon, and a session is in at most one | accepted | 2026-12-13 |

How the running code fits together is in [../architecture.md](../architecture.md).

New records use [template.md](template.md). Number the next file `070-….md` and add a row here.
