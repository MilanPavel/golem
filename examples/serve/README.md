# golem in a container

The files that [Serve your agent](../../docs/guide/serve.md) uses. The guide includes its code and commands from these files, and `packages/daemon/tests/test_serve_guide.py` checks them, so the two cannot drift apart.

What goes in `./app`, and what the three variables are, is on [one page](../../docs/ops/app-folder.md). The calls are in [the Serve API](../../docs/api/serve.md).

| File | What it is | How it is checked |
|---|---|---|
| `app/config.toml`, `app/agents/support.md` | The settings and one agent | `golem serve check` passes on the folder |
| `app/workflows/count_words.py`, `review_reply.py` | Two workflows, with no model call | They run against the real daemon, over HTTP |
| `webhooks.toml` | The `[serve.webhooks]` table to add to `config.toml` | `golem serve check` passes with it added |
| `compose.yaml` | The image next to a stub app, `/app` read-only, `/data` a volume, port 8080 on `127.0.0.1` | Parsed. The image is built and smoke-tested in CI (`golem-image`) |
| `Dockerfile`, `fly-entrypoint.sh`, `fly.toml` | The Fly example. Not deployed from CI | Parsed. Not run in CI |
| `run.sh`, `answer.sh`, `users.sh` | `curl`: start, follow and read a run; answer a review; export and delete a user | Run against the real daemon and gateway, with the fake model |
| `clients/run.py`, `clients/run.ts` | Start, follow and read a run | Run against the real daemon and gateway |
| `clients/chat.py` | Chat with the OpenAI SDK | Run against the real daemon and gateway, with the fake model |
| `clients/webhook.py`, `clients/webhook.ts` | Check a webhook's signature | Run against a signature made by golem's own code |
| `commands.sh` | The shell commands of the guide, one `region` for each | The `/v1` calls run; the rest are parsed (`sh -n`) |

## Run it

```sh
export ANTHROPIC_API_KEY=...
docker compose up -d
docker compose exec golem golem serve keys create --name demo   # prints a key once
KEY=gk_app_... GOLEM=http://127.0.0.1:8080 ./run.sh
```

`./answer.sh` starts a run that asks, and answers it (the example app has `[serve] ask = "app"`). `./users.sh u_demo` exports what golem holds about a user, then deletes it.
