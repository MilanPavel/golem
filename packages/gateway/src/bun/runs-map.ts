// The one place golem's run states and event names become the API's (ADR-064, "From golem's run states to
// the API's"). The API never shows golem's names. Both maps are total: a test fails for a golem state or
// event that is not in them (`runs-map.test.ts`, and `test_serve_api_spec.py` on the daemon side).

/** `WorkflowRunStatus` of the protocol: golem's `workflow_runs.status`. */
export const GOLEM_STATES = ["pending", "running", "waiting", "done", "failed", "cancelled"] as const;
export type GolemState = (typeof GOLEM_STATES)[number];

/** `RunStatus` of `docs/api/serve-v1.yaml`. */
export const API_STATES = ["submitted", "working", "input-required", "completed", "failed", "canceled"] as const;
export type ApiState = (typeof API_STATES)[number];

/** A `waiting` run is `input-required` when a review is open, else `working` (ADR-064). */
const STATE_MAP: Record<GolemState, ApiState | { reviewing: ApiState; idle: ApiState }> = {
  pending: "submitted",
  running: "working",
  waiting: { reviewing: "input-required", idle: "working" },
  done: "completed",
  failed: "failed",
  cancelled: "canceled",
};

/** The API state of a golem state. `reviewing` says whether a review of the run is open. */
export function apiState(golem: string, reviewing: boolean): ApiState {
  const mapped = (STATE_MAP as Record<string, ApiState | { reviewing: ApiState; idle: ApiState } | undefined>)[golem];
  if (mapped === undefined) throw new Error(`a golem run state with no API state: ${golem}`);
  if (typeof mapped === "string") return mapped;
  return reviewing ? mapped.reviewing : mapped.idle;
}

export function isTerminal(state: ApiState): boolean {
  return state === "completed" || state === "failed" || state === "canceled";
}

/** The `{status, reviewing}` terms of `workflow.runs` that make up an API state: golem's states say it in two parts. */
export function termsOf(state: ApiState): { status: GolemState; reviewing?: boolean }[] {
  const terms: { status: GolemState; reviewing?: boolean }[] = [];
  for (const golem of GOLEM_STATES) {
    const mapped = STATE_MAP[golem];
    if (typeof mapped === "string") {
      if (mapped === state) terms.push({ status: golem });
    } else {
      if (mapped.reviewing === state) terms.push({ status: golem, reviewing: true });
      if (mapped.idle === state) terms.push({ status: golem, reviewing: false });
    }
  }
  return terms;
}

/** An event of the API (`RunEvent` of the YAML). `id` is the sequence number in the run. */
export interface ApiEvent {
  id: number;
  event: "run.status" | "step.started" | "step.finished" | "run.interrupt" | "run.output" | "run.error";
  data: Record<string, unknown>;
}

/** An event as the daemon logged it (`WorkflowLoggedEvent`). */
export interface LoggedEvent {
  seq: number;
  name: string;
  at?: string;
  params: Record<string, unknown>;
}

type Mapper = (e: LoggedEvent) => ApiEvent | null;

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const orNull = (v: unknown): unknown => (v === undefined ? null : v);

const status =
  (state: (params: Record<string, unknown>) => ApiState): Mapper =>
  (e) => ({ id: e.seq, event: "run.status", data: { status: state(e.params) } });

const finished =
  (fallback: string): Mapper =>
  (e) => ({
    id: e.seq,
    event: "step.finished",
    data: {
      key: e.params["key"],
      kind: e.params["kind"],
      title: e.params["title"],
      status: str(e.params["status"]) ?? fallback,
      error: orNull(e.params["error"]),
      cost_usd: orNull(e.params["cost_usd"]),
      line: orNull(e.params["line"]),
    },
  });

/**
 * The `error` of a failed run. A step stopped by a money limit of `[serve.limits]` leaves an error text that holds the
 * daemon's `BudgetExceeded: <why>`: that run's code is `budget_exceeded`, any other is `workflow_failed`.
 */
export function runError(text: string | null): { code: string; message: string } {
  const message = text ?? "the workflow failed";
  const marker = "BudgetExceeded: ";
  const at = message.indexOf(marker);
  return at < 0 ? { code: "workflow_failed", message } : { code: "budget_exceeded", message: message.slice(at + marker.length) };
}

/** golem's event names (the notifications the daemon logs, and `workflow.run.error` after a failed run) to the API's. `null`: not sent. */
export const EVENT_MAP: Record<string, Mapper | null> = {
  "workflow.run.started": status(() => "working"),
  "workflow.run.waiting": status((p) => apiState("waiting", p["reviewing"] === true)),
  "workflow.run.resumed": status(() => "working"),
  "workflow.run.done": status(() => "completed"),
  "workflow.run.failed": status(() => "failed"),
  "workflow.run.cancelled": status(() => "canceled"),
  "workflow.run.error": (e) => ({
    id: e.seq,
    event: "run.error",
    data: runError(str(e.params["error"])),
  }),
  "workflow.step.started": (e) => ({
    id: e.seq,
    event: "step.started",
    data: {
      key: e.params["key"],
      kind: e.params["kind"],
      title: e.params["title"],
      group: orNull(e.params["group"]),
      item: orNull(e.params["item"]),
      attempts: typeof e.params["attempts"] === "number" && e.params["attempts"] >= 1 ? e.params["attempts"] : 1,
    },
  }),
  "workflow.step.done": finished("done"),
  "workflow.step.failed": finished("failed"),
  "workflow.step.in_doubt": finished("in_doubt"),
  "workflow.step.waiting": (e) => ({
    id: e.seq,
    event: "run.interrupt",
    data: { id: e.params["key"], kind: "review", title: e.params["title"], ask: str(e.params["ask"]) ?? "", draft: orNull(e.params["draft"]) },
  }),
  "workflow.output.added": (e) => {
    const size = e.params["size"];
    const value = e.params["value"];
    return {
      id: e.seq,
      event: "run.output",
      data: {
        position: e.params["position"],
        title: orNull(e.params["title"]),
        summary: orNull(e.params["summary"]),
        ...(value === null || value === undefined ? (typeof size === "number" && size > 0 ? { size } : {}) : { value }),
      },
    };
  },
  // Model text of a step and the run's session: nothing for a reader of a run in version 1.
  "workflow.step.progress": null,
  "workflow.run.updated": null,
};

/** The API event for a logged one, or null when the API does not send it. An unknown name is an error, not silence. */
export function toApiEvent(e: LoggedEvent): ApiEvent | null {
  if (!(e.name in EVENT_MAP)) throw new Error(`a golem run event with no API event: ${e.name}`);
  const map = EVENT_MAP[e.name];
  return map === null || map === undefined ? null : map(e);
}

/** A golem event that ends a run: the stream ends after it. */
export function isEnding(name: string): boolean {
  return name === "workflow.run.done" || name === "workflow.run.failed" || name === "workflow.run.cancelled";
}

/**
 * The first event of a fresh connection: the run's current state, as a `run.status`. It has no `id:` line, so it does not
 * move a client's `Last-Event-ID`: a client that drops before it saw a stored event asks again with no position and gets the
 * state again; one that saw a stored event resumes after that event's own id (ADR-064, step 21.18).
 */
export function stateFrame(state: ApiState): string {
  return `event: run.status\ndata: ${JSON.stringify({ status: state })}\n\n`;
}

/** The text of one server-sent event. */
export function sseFrame(e: ApiEvent): string {
  return `id: ${e.id}\nevent: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`;
}

/**
 * The open reviews of a run as interrupts (`Interrupt` of the YAML): the id is the review's step key, the title is the
 * review step's own title (the `title=` of `run.review`, else its `ask`). A review the list gave without a key
 * (`GET /v1/runs` knows only that one is open) is left out; read the run for its interrupts.
 */
function interruptsOf(status: { reviews?: unknown[]; steps?: unknown[] }): Record<string, unknown>[] {
  const titles = new Map<string, string>();
  for (const s of status.steps ?? []) {
    if (typeof s === "object" && s !== null) {
      const step = s as Record<string, unknown>;
      if (step["kind"] === "review" && typeof step["key"] === "string" && typeof step["title"] === "string") titles.set(step["key"], step["title"]);
    }
  }
  const out: Record<string, unknown>[] = [];
  for (const r of status.reviews ?? []) {
    if (typeof r !== "object" || r === null) continue;
    const review = r as Record<string, unknown>;
    const key = review["key"];
    if (typeof key !== "string") continue;
    const ask = str(review["ask"]) ?? "";
    out.push({ id: key, kind: "review", title: titles.get(key) ?? ask, ask, draft: orNull(review["draft"]) });
  }
  return out;
}

/** The run resource (`Run` of the YAML) from `workflow.status`'s answer and the user who owns it. */
export function toRun(
  status: { run: Record<string, unknown>; reviews?: unknown[]; steps?: unknown[] },
  user: string,
): Record<string, unknown> {
  const run = status.run;
  const state = apiState(String(run["status"]), (status.reviews ?? []).length > 0);
  const outputs = Array.isArray(run["outputs"]) ? (run["outputs"] as Record<string, unknown>[]) : [];
  const result = run["result"] ?? null;
  const out: Record<string, unknown> = {
    id: run["workflow_run_id"],
    workflow: run["name"],
    user,
    status: state,
    created_at: run["created_at"] ?? run["started_at"] ?? null,
    updated_at: run["updated_at"] ?? run["finished_at"] ?? run["started_at"] ?? null,
    interrupts: interruptsOf(status),
    usage: { cost_usd: typeof run["cost_usd"] === "number" ? run["cost_usd"] : 0 },
    metadata: typeof run["metadata"] === "object" && run["metadata"] !== null ? run["metadata"] : {},
  };
  if (state === "completed" || outputs.length > 0) {
    out["output"] = {
      result,
      items: outputs.map((o, position) => ({ position, title: orNull(o["title"]), summary: orNull(o["summary"]), value: orNull(o["value"]) })),
    };
  }
  if (state === "failed") {
    out["error"] = runError(str(run["error"]));
  }
  return out;
}
