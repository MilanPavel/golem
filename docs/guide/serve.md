---
title: Serve your agent
description: Put your own agent behind your app. Start from an empty folder and end with golem running in a container that your app calls, with a Compose example and a Fly example.
---

# Serve your agent

By the end of this page, your own agent runs in a container, and your app calls it over HTTP. It takes about an hour. You need Docker, `curl`, and an API key for a model.

Each step has the command, and what you should see. Every command and snippet comes from a file in [`examples/serve`](https://github.com/MilanPavel/golem/tree/main/examples/serve), and a test runs or parses that file, so the page matches the code.

## 1. What serve mode is

`golem serve` is golem on a server, as the agent behind your app. It is not golem on your own machine.

| | golem on your machine | `golem serve` |
|---|---|---|
| Who talks to it | You, in a terminal or the browser | Your app's backend, over HTTP, with a key |
| What it can do | Shell, file edits, your folders | Only what your app folder allows. No shell, no file writes |
| Who answers a question | You | Nobody (`deny`), or your app's user (`app`) |
| Secrets | The Keychain | Environment variables and files |
| Settings | You change them while it runs | Read from one folder at start, never written |
| Models | A local one, or a hosted one | Endpoints by URL. The model is never inside the container |

Your app talks to it in two ways:

- **A workflow run.** Your app starts a Python workflow for one of its users, follows the run, and reads the result. A workflow can ask a person to review a draft, and it can run for minutes or days.
- **Chat.** Your app points an OpenAI client at golem. The `model` is the name of an agent.

The design is in [ADR-064](../adr/064-serve-mode.md) and [the vision](../vision/serve-mode.md). The calls are in [the Serve API](../api/serve.md).

## 2. The app folder

An app is a folder. golem reads it and never writes into it. The page [What goes in /app](../ops/app-folder.md) has every part. Start with three files.

Make a folder, `app`, in an empty project, with the layout below. The example has the same files, so you can copy `examples/serve/app` to start.

```text
app/
├── config.toml
├── agents/support.md
└── workflows/count_words.py
```

**`config.toml`** says which model to use, where its key comes from, and how the container behaves:

<<< @/../examples/serve/app/config.toml#config

- `api_key_env` is the name of a variable. A key written in this file is refused.
- `ask = "app"` lets a workflow wait for your app's user. Step 6 uses it.
- The limits and `keep_days` are step 8. `metrics` is step 9.
- Every key is in [the settings](./settings.md#serve).

**An agent** is a Markdown file. Its name, `support`, is the `model` of a chat call:

<<< @/../examples/serve/app/agents/support.md

**A workflow** is a Python function. This one counts words and needs no model, so you can try everything without spending anything. Its name is the name in the URL:

<<< @/../examples/serve/app/workflows/count_words.py

The example also has `review_reply.py`, a workflow that asks before it sends a reply. Step 6 uses it. How to write a workflow is in [Workflows](./workflows.md).

## 3. Check it, then run it

First check the folder. The check starts nothing and calls no model:

<<< @/../examples/serve/commands.sh#check

```text
ok
```

Each problem is one line, and the exit code is 1. It finds a `config.toml` that does not parse, an agent or workflow that does not load, a secret that is named and not set, and a model with no endpoint. Run it in your CI before you build.

You have no `golem` on this machine? Use the image's own:

<<< @/../examples/serve/commands.sh#check-image

Now run it. The Compose file runs the image with your `app` folder read-only at `/app`, and a volume at `/data` where golem keeps everything it writes. It also publishes port 8080 on `127.0.0.1` only, so you can call it from your shell.

<<< @/../examples/serve/compose.yaml

<<< @/../examples/serve/commands.sh#up

```text
ok
```

`/readyz` says `ok` when golem has loaded the app and has a model it can reach. Before that it answers `503`.

Now make a key for your app. The key is shown once, and golem keeps only a digest of it:

<<< @/../examples/serve/commands.sh#key

```text
gk_app_x5ZdZjeqrjXYDtikGgBhgmxIfEXrbVksbXum4Rdqu6j_1GoFMF
Key key_... (my-app). This is the only time it is shown: keep it now.
```

Put the key in a variable for the next steps: `export KEY=gk_app_...`. Your app keeps it in its own secrets.

## 4. Call it

Your app starts a run for one of its users. `user` is your own id for a person. You pick it, and golem trusts it. A user can only see their own runs.

### With curl

<<< @/../examples/serve/run.sh#start

```http
HTTP/1.1 202 Accepted
Location: /v1/runs/wr_663b6f15248d4ee5bba09da5fad9e9b4

{"id":"wr_663b6f15248d4ee5bba09da5fad9e9b4","workflow":"count_words","user":"u_demo","status":"working", ...}
```

- `202` means golem took the run. The run goes on without you.
- `Location` is the run's place. A run id is opaque: keep it and do not read it.
- A retry with the same `Idempotency-Key` returns the same run, with `200`. The same key with another body is `409`.

Follow it:

<<< @/../examples/serve/run.sh#follow

```text
id: 1
event: run.status
data: {"status":"working"}

id: 2
event: step.started
data: {"key":"Count","kind":"step","title":"Count","group":null,"item":null,"attempts":1}

id: 3
event: step.finished
data: {"key":"Count","kind":"step","title":"Count","status":"done","error":null,"cost_usd":null,"line":"4"}

id: 4
event: run.output
data: {"position":0,"title":"Words","summary":"4 words","value":{"words":4}}

id: 5
event: run.status
data: {"status":"completed"}
```

- A new connection starts with the run's state, in a `run.status` with no `id:`. You may see that state twice.
- The stream stays open while the run goes on, and ends after the last event.
- If the connection drops, connect again with `Last-Event-ID: <the last id you saw>`. You get the events after it, with no gap and no repeat.

Read the run:

<<< @/../examples/serve/run.sh#read

```json
{"id": "wr_...", "workflow": "count_words", "user": "u_demo", "status": "completed",
 "interrupts": [], "usage": {"cost_usd": 0},
 "output": {"result": {"words": 4}, "items": [{"position": 0, "title": "Words", "summary": "4 words", "value": {"words": 4}}]}}
```

`status` is one of `submitted`, `working`, `input-required`, `completed`, `failed` and `canceled`. The last three are final. When it is `completed`, `output.result` is what the workflow returned.

### With Python and TypeScript

The same three calls. Each file runs on its own, with `KEY` and `GOLEM` set.

::: code-group

<<< @/../examples/serve/clients/run.py#run [Python]

<<< @/../examples/serve/clients/run.ts#run [TypeScript]

:::

The Python file needs `pip install httpx`. The TypeScript file needs Node 22 or newer and nothing else.

### When a call fails

A failed call is `application/problem+json`. Branch on `code`, not on the text. The full list is in [Errors](../api/serve.md#errors). The ones you meet first:

| Status | `code` | Means |
|---|---|---|
| 401 | `invalid_key` | The key is missing, wrong or revoked |
| 404 | `workflow_not_found` | The app has no such workflow |
| 404 | `not_found` | No such run, or it is another user's |
| 422 | `input_invalid` | `input` does not fit the workflow. `field` names it |
| 429 | `rate_limited`, `budget_exceeded` | A limit. See `Retry-After`. Step 8 |
| 503 | `draining`, `not_ready` | golem is stopping, or has not loaded the app. Try again |

## 5. Chat with the OpenAI SDK

An agent of your app is a model. Point any OpenAI client at `$GOLEM/v1`, and use the agent's name as `model`. `GET /v1/models` lists them:

<<< @/../examples/serve/commands.sh#models

```json
{"object":"list","data":[{"id":"support","object":"model","owned_by":"app","description":"Answers questions from the customers of a small shop, in a few short sentences."}]}
```

<<< @/../examples/serve/clients/chat.py#chat

- Every call needs `user` (or `safety_identifier`), your own id for the person. Without it the call is `400`, `user_required`.
- Each call is stateless: golem seeds a short session with the `messages` you send, and runs the last one. Send the history you want it to see.
- Your `system` message is added to the agent's own instructions. It does not replace them.
- With `stream=True` you get the assistant's text as it comes. A client that hangs up cancels the turn.
- `tools` are refused with `400`. Your client does not run tools in version 1.

## 6. Ask your user

Some work should not go out without a person. A workflow can ask for a review. The run then waits as `input-required`, for as long as it takes, and it waits through a restart.

This needs `ask = "app"` in `config.toml`. The example has it. With the default, `ask = "deny"`, golem answers every review `reject` at once, and the run never waits.

`review_reply.py` drafts a reply and asks:

<<< @/../examples/serve/app/workflows/review_reply.py

Start it, and read the run. It holds the question in `interrupts`:

<<< @/../examples/serve/answer.sh#ask

```json
{"id":"wr_...","workflow":"review_reply","status":"input-required",
 "interrupts":[{"id":"review:reply","kind":"review","title":"Send this reply?","ask":"Look at the reply before it goes out.","draft":"Hello Ana, your refund is on its way."}], ...}
```

Show the `draft` to your user in your app. Then send their answer. Answer every open question in one call. A verdict is `approve`, `reject`, or `edit` with your user's own `text`:

<<< @/../examples/serve/answer.sh#answer

```json
{"id":"wr_...","status":"working","interrupts":[], ...}
```

The run goes on. Read it again and it is `completed`, with the reply your user wrote in `output`.

| If | Then |
|---|---|
| An open question has no answer | `422`, `answers_incomplete`. `missing` lists the ids |
| The verdict is unknown, or `edit` has no `text` | `422`, `answer_invalid` |
| The run is not waiting | `409`, `run_not_waiting` |

The events of the run have the question too (`run.interrupt`), so you can show it as soon as it comes. A tool call that would ask is denied in both settings, so a tool is never a question in version 1.

## 7. Know when a run ends

Instead of polling, let golem call your app when a run ends or needs an answer. Add this to `config.toml`:

<<< @/../examples/serve/webhooks.toml#webhooks

Make a signing secret, and give it to the container. It is never in a file of the app:

<<< @/../examples/serve/commands.sh#webhook-secret

`docker compose up -d` reads `GOLEM_SECRET_WEBHOOK_APP` from your shell. Run `golem serve check` again: it refuses a secret that is not set, and a url that is not `https`. Plain `http` passes only for `localhost` and private names, such as `app` here, and it prints a warning.

golem sends a `POST` for each event. The body is small on purpose. It has no input, no output and no draft, so nothing private leaves golem:

```http
POST /hooks/golem HTTP/1.1
Content-Type: application/json
webhook-id: msg_2f1c0b9a7e4d4c0f8a1b3d5e6f708192
webhook-timestamp: 1796115600
webhook-signature: v1,K5oZfzN95Z9UkDG9n6bC6Wt2Ow3xC5kq1pU0m0hQ0aY=

{"type":"run.input_required","timestamp":"2026-12-01T09:00:00+00:00","data":{"run":{"id":"wr_...","workflow":"review_reply","status":"input-required","user":"u_demo"}}}
```

Check the signature before you trust a call. Do it on the raw body, before you parse the JSON:

::: code-group

<<< @/../examples/serve/clients/webhook.py#verify [Python]

<<< @/../examples/serve/clients/webhook.ts#verify [TypeScript]

:::

Then read the run with `GET /v1/runs/{id}?user=...` for what you need.

- Answer `2xx` to end the delivery. golem tries again after 5 seconds, 30 seconds, 2 minutes, 10 minutes and 1 hour, then every 6 hours, for 3 days.
- `webhook-id` is the same on every try. Use it to ignore a repeat.
- `410 Gone` tells golem to stop sending to that address.
- See what is stuck:

<<< @/../examples/serve/commands.sh#deliveries

The rules are in [Webhooks](../api/serve.md#webhooks).

## 8. Keep it safe and cheap

### Keys and users

- A **key** is your app. Make one for each place that calls golem, such as your backend and your metrics scraper. Name it for what it is.
- A **user** is your own id for a person. A key can reach every user of the app. Your app decides who may call, and golem keeps one user's runs apart from another's: a run of another user is `404`.
- To change a key, make a new one, switch your app to it, and revoke the old one. The data it made stays with the user.

<<< @/../examples/serve/commands.sh#keys

### Limits and budgets

One user, or one leaked key, cannot run up the bill. Set the limits in `config.toml`. The example has these:

<<< @/../examples/serve/app/config.toml#limits

A caller that goes over gets `429`, and `Retry-After` says how many seconds to wait. `limit` names the limit:

```json
{"status": 429, "code": "budget_exceeded", "limit": "user_usd_per_day", "detail": "..."}
```

- `runs_at_once` and `requests_per_minute` give `rate_limited`. The money limits give `budget_exceeded`, and `Retry-After` is the time to midnight UTC. Show your user "come back tomorrow".
- Money is checked before a run starts, and before each model call inside it. A run that reaches the limit in the middle ends `failed`, with `error.code` `budget_exceeded`.
- Show your user how much is left:

<<< @/../examples/serve/commands.sh#usage

```json
{"user":"u_demo","day":"2026-11-29","cost_usd":0,"limits":{"runs_at_once":4,"user_usd_per_day":2,"runs_at_once_total":32},"remaining_usd":2}
```

All the limits are in [the settings](./settings.md#serve-limits) and in [Limits](../api/serve.md#limits).

### Delete and export a user

Your users may ask you to erase what you hold about them, or to hand it over. Two calls do it. A user is your id of a person, across all the keys of the app, so any key may do both, and data made under a revoked key is included.

<<< @/../examples/serve/users.sh#export

<<< @/../examples/serve/users.sh#delete

```json
{"user":"u_demo","deleted":true}
```

- Export is one JSON document: the user's runs with their steps, outputs, reviews, events and webhook deliveries, their chats, and their usage. It changes nothing.
- Delete cancels the user's runs that have not ended, then removes it all. It is done when it answers `202`. Call it twice and you get the same answer.
- The usage numbers stay, without the user's id, so a key's spend of the day does not drop.
- golem cannot reach what you already hold: the webhook bodies you received, and the answers you stored.
- [What golem stores about a user](../api/serve.md#what-golem-stores-about-a-user) lists every place.

### Old data leaves by itself

`keep_days = 90` in the example removes a run that ended more than 90 days ago, and everything that belongs to it, once a day. Leave it out to keep runs for ever. `keep_events_days` may not be longer.

## 9. Watch it

**Logs.** golem writes one JSON object per line to its output. No key and no message text is ever in it:

<<< @/../examples/serve/commands.sh#logs

```json
{"ts":"2026-12-01T09:00:00.000Z","process":"gateway","level":"info","msg":"request","request_id":"req_1f0c","trace_id":"0af7651916cd43dd8448eb211c80319c","method":"POST","path":"/v1/workflows/count_words/runs","route":"/v1/workflows/:name/runs","status":202,"ms":41}
```

Send a `traceparent` header and its trace id is on every log line of the request, and in the trace of the run. Every response has `X-Request-Id`. Quote it when you ask for help.

**Metrics.** The example turns on `metrics = true`. `GET /metrics` is Prometheus text, and it needs a key:

<<< @/../examples/serve/commands.sh#metrics

```text
# HELP golem_daemon_up 1 when the daemon answers and has a model endpoint (what /readyz checks), else 0.
# TYPE golem_daemon_up gauge
golem_daemon_up 1
...
golem_runs_started_total{workflow="count_words"} 1
golem_runs_finished_total{workflow="count_words",status="completed"} 1
```

Use `golem_daemon_up == 1` for "is it up", and `golem_limit_refusals_total` for "is a limit biting". No user id and no run id is ever a label. The list of metrics, a Prometheus scrape example and some queries are in [Watching a served golem](../ops/watching.md).

**Load.** One container, with a workflow that calls no model, ran about 70 runs a second at 20 at once on 4 cpus in CI, with no errors, and the gateway and the daemon used about 300 MiB together. A real model takes seconds and sets the pace of a real app, so read this as the room the container has. How it was measured is in [Watching a served golem](../ops/watching.md#load-test).

## 10. Deploy

### One small server, with Compose

Any server with Docker will do. Plan for 1 GB of memory: the container used about 300 MiB at its peak in the load test.

1. Copy the `examples/serve` folder to the server, and put your `app` folder in it.
2. Export `ANTHROPIC_API_KEY` in the shell, and run `docker compose up -d`, as in step 3.
3. Make a key, as in step 3.
4. Replace the stub `app` service with your own container. It calls `http://golem:8080` on the private network. Take out the `ports` line when only your app calls golem.

`restart: unless-stopped` starts it again after a reboot. `stop_grace_period` is long enough for `drain_seconds`, so a stop lets open requests finish. Runs that are still going wait for the next start.

To change the app, edit the `app` folder and run `docker compose up -d` again. To get a new golem:

<<< @/../examples/serve/commands.sh#update

Back up the `golem-data` volume. It is the state of the app: runs, chats and keys.

Run one golem for one `/data`. More than one replica on the same volume is not supported, and the request limits are kept in memory for one replica.

### Fly.io

::: warning Not run in CI.
The Fly example follows Fly's documented `fly.toml` format. It is not deployed from CI, so read it, and try it before you rely on it.
:::

On Fly there is no folder to mount, so the `Dockerfile` copies your app into the image:

<<< @/../examples/serve/Dockerfile {dockerfile}

A new Fly volume belongs to root, and golem runs as the user `golem`. This small script gives the volume to that user, and then starts golem as that user:

<<< @/../examples/serve/fly-entrypoint.sh

<<< @/../examples/serve/fly.toml

- `internal_port = 8080` is where golem listens.
- The volume `golem_data` is `/data`.
- The check is `GET /healthz`. It needs no key.
- `auto_stop_machines = "off"`, because a stopped machine cannot finish a run.
- The secrets are set with `fly secrets set`. They never go in `fly.toml` or in the image.

The commands, in order:

<<< @/../examples/serve/commands.sh#fly

Fly gives the app a public address by default. golem's API is made for a private network: it needs a key, and it has no CORS, so a browser cannot call it. Use Fly's private network between your app and golem, and release the public address. See [Fly's documentation](https://fly.io/docs/networking/flycast/).

## What is not in version 1

The list is in one place: [Not in version 1](../api/serve.md#not-in-version-1).

## Next

- [The Serve API](../api/serve.md), every call, code and limit.
- [What goes in /app](../ops/app-folder.md) and [the settings](./settings.md#serve).
- [Watching a served golem](../ops/watching.md).
- [Workflows](./workflows.md), to write your own.
