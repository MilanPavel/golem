// The metrics of the serve listener (ADR-064, step 21.15), kept in this process and written as Prometheus
// text by hand. Everything is counted from what the gateway sees. A label never holds a user id, a run id or a
// key: the route is the template, the workflow is a name the app defines, the limit and the status come from
// short fixed lists.

/** Upper bounds of `golem_http_request_duration_seconds`, in seconds. */
export const DURATION_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60];

/** The limit names a refusal may carry. Anything else is counted as `other`, so a label cannot grow without end. */
const LIMITS = ["requests_per_minute", "streams_at_once", "runs_at_once", "runs_at_once_total", "user_usd_per_day", "key_usd_per_day"];

/** Started runs kept to know which are still going. The oldest are forgotten past this. */
const RUNS_KEPT = 10_000;

type Labels = Record<string, string>;

function escape(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/"/g, '\\"');
}

function labelText(labels: Labels): string {
  const parts = Object.entries(labels).map(([k, v]) => `${k}="${escape(v)}"`);
  return parts.length === 0 ? "" : `{${parts.join(",")}}`;
}

function number(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Number(n.toPrecision(12)));
}

interface Histogram {
  buckets: number[];
  sum: number;
  count: number;
}

export class Metrics {
  private readonly requests = new Map<string, { labels: Labels; n: number }>();
  private readonly durations = new Map<string, Histogram>();
  private readonly started = new Map<string, number>();
  private readonly finished = new Map<string, { labels: Labels; n: number }>();
  private readonly refusals = new Map<string, number>();
  /** Runs this gateway started and has not seen end: id to workflow. Oldest first. */
  private readonly going = new Map<string, string>();
  private streams = 0;

  /** One answered request. `route` is the route template (or a fixed word), never the real path. */
  request(route: string, method: string, status: number, seconds: number): void {
    const key = `${route}\n${method}\n${status}`;
    const found = this.requests.get(key);
    if (found === undefined) this.requests.set(key, { labels: { route, method, status: String(status) }, n: 1 });
    else found.n += 1;
    let h = this.durations.get(route);
    if (h === undefined) {
      h = { buckets: DURATION_BUCKETS.map(() => 0), sum: 0, count: 0 };
      this.durations.set(route, h);
    }
    DURATION_BUCKETS.forEach((bound, i) => {
      if (seconds <= bound) h.buckets[i] = (h.buckets[i] ?? 0) + 1;
    });
    h.sum += seconds;
    h.count += 1;
  }

  /** A run this gateway started (a new one, not a replay). */
  runStarted(workflow: string, id: string): void {
    this.started.set(workflow, (this.started.get(workflow) ?? 0) + 1);
    this.going.set(id, workflow);
    while (this.going.size > RUNS_KEPT) {
      const oldest = this.going.keys().next().value;
      if (oldest === undefined) break;
      this.going.delete(oldest);
    }
  }

  /**
   * A run seen in a final state (`completed`, `failed` or `canceled`). Only a run this gateway started counts, and
   * once: a later read of the same run, or of a run from before this process began, adds nothing.
   */
  runEnded(id: string, status: string): void {
    const workflow = this.going.get(id);
    if (workflow === undefined) return;
    this.going.delete(id);
    const key = `${workflow}\n${status}`;
    const found = this.finished.get(key);
    if (found === undefined) this.finished.set(key, { labels: { workflow, status }, n: 1 });
    else found.n += 1;
  }

  /** A refusal for a limit: the name the problem carries as `limit`. */
  refusal(limit: string): void {
    const name = LIMITS.includes(limit) ? limit : "other";
    this.refusals.set(name, (this.refusals.get(name) ?? 0) + 1);
  }

  /** An event or chat stream was opened. Call the returned function once when it ends (twice is safe). */
  streamOpened(): () => void {
    this.streams += 1;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.streams -= 1;
    };
  }

  /** The text of `GET /metrics`. `daemonUp` and `version` are read by the caller at scrape time. */
  render(daemonUp: boolean, version: string): string {
    const out: string[] = [];
    const head = (name: string, help: string, type: string): void => {
      out.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`);
    };

    head("golem_http_requests_total", "Requests answered, by route template, method and status.", "counter");
    for (const { labels, n } of this.requests.values()) out.push(`golem_http_requests_total${labelText(labels)} ${n}`);

    head("golem_http_request_duration_seconds", "Time to the response headers, by route template. A stream counts until it starts.", "histogram");
    for (const [route, h] of this.durations) {
      DURATION_BUCKETS.forEach((bound, i) => out.push(`golem_http_request_duration_seconds_bucket${labelText({ route, le: number(bound) })} ${h.buckets[i] ?? 0}`));
      out.push(`golem_http_request_duration_seconds_bucket${labelText({ route, le: "+Inf" })} ${h.count}`);
      out.push(`golem_http_request_duration_seconds_sum${labelText({ route })} ${number(h.sum)}`);
      out.push(`golem_http_request_duration_seconds_count${labelText({ route })} ${h.count}`);
    }

    head("golem_runs_started_total", "Runs this gateway started, by workflow.", "counter");
    for (const [workflow, n] of this.started) out.push(`golem_runs_started_total${labelText({ workflow })} ${n}`);

    head("golem_runs_finished_total", "Runs this gateway saw end, by workflow and final status.", "counter");
    for (const { labels, n } of this.finished.values()) out.push(`golem_runs_finished_total${labelText(labels)} ${n}`);

    head("golem_runs_in_flight", "Runs this gateway started and has not yet seen end.", "gauge");
    out.push(`golem_runs_in_flight ${this.going.size}`);

    head("golem_sse_streams_open", "Event and chat streams open now.", "gauge");
    out.push(`golem_sse_streams_open ${this.streams}`);

    head("golem_limit_refusals_total", "Calls refused with 429, by the limit that refused them.", "counter");
    for (const [limit, n] of this.refusals) out.push(`golem_limit_refusals_total${labelText({ limit })} ${n}`);

    head("golem_daemon_up", "1 when the daemon answers and has a model endpoint (what /readyz checks), else 0.", "gauge");
    out.push(`golem_daemon_up ${daemonUp ? 1 : 0}`);

    head("golem_build_info", "The version of this golem. The value is always 1.", "gauge");
    out.push(`golem_build_info${labelText({ version })} 1`);

    return `${out.join("\n")}\n`;
  }
}
