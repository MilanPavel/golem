---
title: Serve API
description: The HTTP API of golem in serve mode, version 1. The runs calls are built; the rest is planned.
---

# Serve API

::: warning Partly built.
`golem serve` answers the runs calls: start a run, read it, list runs, follow its events and cancel it. Answering a review (`resume`), chat, deleting a user and the limits are not built yet. This is the contract that the serve-mode tickets ([Phase 21](https://github.com/MilanPavel/golem/issues/2010)) build against. The curl examples show what a call looks like.
:::

In serve mode golem runs in a container behind your app. Your app's backend calls this API, on a private network, with a key. It starts workflow runs for your own users, follows them, and answers the review questions they raise. It can also chat with an agent in the OpenAI shape.

- The contract is one OpenAPI 3.1 document: [serve-v1.yaml](./serve-v1.yaml).
- The decisions behind it are in [ADR-064](../adr/064-serve-mode.md).
- The idea is in [the vision](../vision/serve-mode.md).

## The basics

| | |
|---|---|
| Base path | `/v1`. The contract changes only by adding. |
| Auth | `Authorization: Bearer gk_...`. A missing or wrong key is `401`. |
| Who a run is for | `user`: your own id for a person. It is in the body of a start, and in the `user` query parameter of every other runs call. A run of another user is `404`, never `403`. |
| Retries | `Idempotency-Key` on a request that creates. |
| Errors | `application/problem+json` with `code` and `request_id`. Branch on `code`. |
| Limits | `429` with `Retry-After`. |
| Tracing | `X-Request-Id` on every response. A `traceparent` you send is kept. |

The examples use `$GOLEM` for the address (such as `http://golem.internal:7480`) and `$KEY` for a key.

## Run states

| `status` | Means |
|---|---|
| `submitted` | Accepted, not started. |
| `working` | Running. |
| `input-required` | Waits on a review. The run's `interrupts` list the open questions. |
| `completed` | Done. `output` has the result. |
| `failed` | Stopped with an error. `error` says why. |
| `canceled` | Cancelled. |

The last three are final. [ADR-064](../adr/064-serve-mode.md#from-golem-s-run-states-to-the-api-s) maps golem's own states to these.

## 1. Start a run

```sh
curl -i "$GOLEM/v1/workflows/draft_reply/runs" \
  -H "Authorization: Bearer $KEY" \
  -H "Idempotency-Key: ticket-1042-first-try" \
  -H "Content-Type: application/json" \
  -d '{"input": {"ticket": "T-1042"}, "user": "u_8f2c"}'
```

The answer is `202`, with the place of the run and the run itself:

```http
HTTP/1.1 202 Accepted
Location: /v1/runs/run_7Hq2Kd9x
X-Request-Id: req_a81

{"id": "run_7Hq2Kd9x", "workflow": "draft_reply", "user": "u_8f2c", "status": "submitted",
 "created_at": "2026-12-01T09:00:00Z", "updated_at": "2026-12-01T09:00:00Z",
 "interrupts": [], "usage": {"cost_usd": 0}, "metadata": {}}
```

Send the same request again with the same `Idempotency-Key` and you get the same run, with `200`. The same key with another body is `409`. `usage` has the cost golem recorded. It has no token counts, because golem does not keep them for workflow steps.

## 2. Follow it

Poll the run:

```sh
curl "$GOLEM/v1/runs/run_7Hq2Kd9x?user=u_8f2c" -H "Authorization: Bearer $KEY"
```

Or follow its events. `-N` keeps curl from buffering:

```sh
curl -N "$GOLEM/v1/runs/run_7Hq2Kd9x/events?user=u_8f2c" -H "Authorization: Bearer $KEY"
```

```text
id: 1
event: run.status
data: {"status": "working"}

id: 2
event: step.started
data: {"key": "fetch-ticket", "kind": "step", "title": "Fetch the ticket", "attempts": 1}

id: 3
event: step.finished
data: {"key": "fetch-ticket", "kind": "step", "title": "Fetch the ticket", "status": "done"}

id: 4
event: run.interrupt
data: {"id": "review:reply", "kind": "review", "title": "Send this reply?", "ask": "Look at the reply before it goes out.", "draft": "Hello Ana, your refund is on its way."}

id: 5
event: run.status
data: {"status": "input-required"}
```

The stream stays open while the run waits, and ends after the final event. If the connection drops, ask again from where you were:

```sh
curl -N "$GOLEM/v1/runs/run_7Hq2Kd9x/events?user=u_8f2c" \
  -H "Authorization: Bearer $KEY" -H "Last-Event-ID: 5"
```

`?starting_after=5` does the same. The events are `run.status`, `step.started`, `step.finished`, `run.interrupt`, `run.output` and `run.error`. Model text is not in this stream in version 1.

## 3. Answer a review

A run in `input-required` has one interrupt for each open review. Answer all of them in one call. The verdicts are golem's own: `approve`, `edit` and `reject`. `edit` needs `text`, your version of the draft.

```sh
curl -i "$GOLEM/v1/runs/run_7Hq2Kd9x/resume" \
  -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{"answers": [{"id": "review:reply", "verdict": "edit", "text": "Hello Ana, your refund is on its way."}]}'
```

The answer is `202` and the run, which goes on as `working`. If you leave an open question out, it is `422` with `"code": "answers_incomplete"`, and the run stays as it was.

When the run is `completed`, `GET /v1/runs/{id}` has its `output`.

## Cancel a run

```sh
curl -X POST "$GOLEM/v1/runs/run_7Hq2Kd9x/cancel?user=u_8f2c" -H "Authorization: Bearer $KEY"
```

It is safe to call twice. A run that has ended is returned as it is.

## Chat

An agent of your app is a `model`. Point an OpenAI client at `$GOLEM/v1`:

```sh
curl "$GOLEM/v1/chat/completions" \
  -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{"model": "support", "messages": [{"role": "user", "content": "Where is my order?"}], "safety_identifier": "u_8f2c"}'
```

The call is stateless: each request starts a short session of that user, seeded with `messages`, and runs the last one, which must be a `user` message. The agent keeps its own instructions, and a `system` message of yours is added to them. Add `"stream": true` for server-sent chunks that end with `data: [DONE]`; they carry the assistant's text only, and a client that hangs up cancels the turn.

Supported: `model`, `messages` (text only), `stream`, `stream_options.include_usage`, `metadata`, `safety_identifier` and `user`. `temperature`, `top_p`, `max_tokens`, `max_completion_tokens` and `stop` are accepted and not applied in version 1. `tools`, `functions`, image and audio parts, `n` above 1 and a `response_format` other than text are refused with `400` and the field's name: the client does not run tools in version 1. Fields golem does not know are ignored.

## Errors

A problem looks like this:

```json
{
  "type": "https://golem.dev/problems/answers-incomplete",
  "title": "Every open question needs an answer",
  "status": 422,
  "detail": "The run waits on review:reply. Answer it.",
  "code": "answers_incomplete",
  "request_id": "req_a8f"
}
```

The `code` values are fixed. New ones are only added.

| `code` | Status | Meaning |
|---|---|---|
| `invalid_request` | 400, 422 | The body or a parameter is wrong. |
| `invalid_key` | 401 | The key is missing, wrong or revoked. |
| `not_found` | 404 | No such run, or it is not yours. |
| `workflow_not_found` | 404 | The app has no such workflow. |
| `model_not_found` | 404 | The app has no such agent. |
| `input_invalid` | 422 | `input` does not fit the workflow's inputs. |
| `idempotency_conflict` | 409 | The key was used with another body. |
| `idempotency_in_progress` | 409 | The first request with this key is still being handled. |
| `run_not_waiting` | 409 | The run is not `input-required`. |
| `answers_incomplete` | 422 | An open interrupt has no answer. |
| `answer_invalid` | 422 | An unknown id, an unknown verdict, or an `edit` without `text`. |
| `user_required` | 400 | A runs call with no `user`, or a chat request with no `safety_identifier` or `user`. |
| `tools_not_supported` | 400 | The request has `tools` or the like. |
| `unsupported_parameter` | 400 | A chat field that version 1 does not do. |
| `payload_too_large` | 413 | The body is too big. |
| `unsupported_media_type` | 415 | The body is not JSON. |
| `events_expired` | 410 | The events asked for are no longer kept. |
| `rate_limited` | 429 | A limit is reached. See `Retry-After`. |
| `budget_exceeded` | 429 | The key's or user's budget is spent. |
| `upstream_error` | 502 | A model endpoint failed. |
| `draining` | 503 | golem is stopping. Try again. |
| `not_ready` | 503 | golem has not loaded the app yet. |
| `internal_error` | 500 | A bug. Quote `request_id`. |

## Other calls

| Call | Meaning |
|---|---|
| `GET /v1/runs?user=&status=&after=&limit=` | List one user's runs, newest first. `user` is required. Pass `next` as `after` for the next page. |
| `GET /v1/models` | The agents of the app. |
| `DELETE /v1/users/{user}` | Delete everything held about one user. |
| `GET /healthz`, `GET /readyz` | No key needed. |
