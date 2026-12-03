# golem's docs

These files are the source of golem's docs site (Phase 11 of the [roadmap](roadmap.md), [ADR-034](adr/034-docs-site.md)). On GitHub, this page is the map. On the site, the same map is the side menu.

A page with a ticket number is planned and not written yet.

## Get started

For someone who wants to use golem today.

| Page | File | Ticket |
|---|---|---|
| Introduction: why golem, how it works | [guide/introduction.md](guide/introduction.md) | |
| Install, upgrade | [install.md](install.md) | |
| First chat | [guide/first-chat.md](guide/first-chat.md) | |
| Uninstall | [guide/uninstall.md](guide/uninstall.md) | |

## Use golem

| Page | File | Ticket |
|---|---|---|
| Models and API keys | [guide/models.md](guide/models.md) | |
| Commands, in the shell and in the chat | [guide/commands.md](guide/commands.md) | |
| Tools and permissions | [guide/permissions.md](guide/permissions.md) | |
| MCP servers | [guide/mcp.md](guide/mcp.md) | |
| Skills | [guide/skills.md](guide/skills.md) | |
| Routines | [guide/routines.md](guide/routines.md) | |
| The web UI | [guide/web.md](guide/web.md) | |
| Serve your agent: your agent behind your app, with Compose and Fly | [guide/serve.md](guide/serve.md) | |
| Settings: every key in `config.toml` | [guide/settings.md](guide/settings.md) | |

## How golem works

golem's architecture, one idea per chapter. Each chapter explains an idea that most agents share, then how golem builds it, and ends with golem's details for contributors. Every chapter follows [architecture/_template.md](architecture/_template.md). Read them in order. [architecture.md](architecture.md) is the overview: the whole system on one page, and one message followed end to end.

| Chapter | File | Ticket |
|---|---|---|
| Overview, and one message end to end | [architecture.md](architecture.md) | [#292](https://github.com/MilanPavel/golem/issues/292) |
| The agent loop | [architecture/agent-loop.md](architecture/agent-loop.md) | |
| Talking to models | [architecture/models.md](architecture/models.md) | |
| The daemon | [architecture/daemon.md](architecture/daemon.md) | |
| The protocol | [architecture/protocol.md](architecture/protocol.md) | |
| Sessions | [architecture/sessions.md](architecture/sessions.md) | |
| Tools | [architecture/tools.md](architecture/tools.md) | |
| Permissions | [architecture/permissions.md](architecture/permissions.md) | |
| Sandboxes | [architecture/sandboxes.md](architecture/sandboxes.md) | |
| Context | [architecture/context.md](architecture/context.md) | |
| Skills | [architecture/skills.md](architecture/skills.md) | |
| MCP | [architecture/mcp.md](architecture/mcp.md) | |
| The terminal app | [architecture/tui.md](architecture/tui.md) | |
| The web UI | [architecture/web.md](architecture/web.md) | |
| Helpers | [architecture/helpers.md](architecture/helpers.md) | [#1379](https://github.com/MilanPavel/golem/issues/1379) |
| Tracing | [architecture/tracing.md](architecture/tracing.md) | |
| What comes next | `architecture/whats-next.md` | [#291](https://github.com/MilanPavel/golem/issues/291) |

## Build golem

For someone who wants to change golem.

| Page | File | Ticket |
|---|---|---|
| Settings, the reference | `settings.md` | [#292](https://github.com/MilanPavel/golem/issues/292) |
| The monorepo | [monorepo.md](monorepo.md) | |
| Hacking: set up, run, ship | [contributing/hacking.md](contributing/hacking.md) | |
| Contributing | [contributing/index.md](contributing/index.md), which includes [CONTRIBUTING.md](../CONTRIBUTING.md) | |
| Building, releasing, and running | [ops/build.md](ops/build.md), [ops/release.md](ops/release.md), [ops/run.md](ops/run.md), [ops/app-folder.md](ops/app-folder.md), [ops/watching.md](ops/watching.md), [ops/relay.md](ops/relay.md), split into pages | [#296](https://github.com/MilanPavel/golem/issues/296) |
| Design: the design system, and the gallery of every screen | [design/index.md](design/index.md). The gallery at `/gallery/` is built from `packages/web`. | |

## Project

| Page | File | Ticket |
|---|---|---|
| The vision | [vision.md](vision.md) | |
| One golem, wherever you are | [vision/everywhere.md](vision/everywhere.md) | |
| Workflows | [vision/workflows.md](vision/workflows.md) | |
| Sub-agents | [vision/sub-agents.md](vision/sub-agents.md) | |
| Serve mode: the agent behind your app | [vision/serve-mode.md](vision/serve-mode.md) | |
| Core features | [vision/core.md](vision/core.md) | |
| Security | [vision/security.md](vision/security.md) | |
| Serve API: the contract of serve mode | [api/serve.md](api/serve.md) | |
| The roadmap | [roadmap.md](roadmap.md) | |
| Decisions (ADRs), by topic | [adr/README.md](adr/README.md) | [#295](https://github.com/MilanPavel/golem/issues/295) |

## Not pages

- `architecture/_template.md`: the shape of a "How golem works" chapter.
- `adr/template.md`: the shape of an ADR.
- `images/`: the pictures the pages use.
- `README.md`: this map. The site's home page is `index.md`, from [#274](https://github.com/MilanPavel/golem/issues/274).
