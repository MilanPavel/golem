// `GET /v1/webhooks/deliveries` (ADR-064, step 21.13): the latest webhook deliveries of the runs this key started, so an
// operator can see what is stuck. The daemon keeps the outbox and does the sending (`serve.webhook.deliveries`): it holds
// the state and survives a restart. The gateway only lists.

import { problem } from "../problem.ts";
import type { V1Handler } from "./v1.ts";

const STATUSES = ["pending", "delivered", "failed"] as const;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

/** The fields of a delivery the API shows, in the order of the YAML. A field that is null is left out. */
const FIELDS = ["id", "type", "run_id", "status", "attempts", "last_status", "last_error", "created_at", "next_try"] as const;

export function webhookDeliveriesRoute(): V1Handler {
  return async ({ req, ctx, app, daemon }) => {
    const query = new URL(req.url).searchParams;
    const status = query.get("status");
    if (status !== null && !(STATUSES as readonly string[]).includes(status)) {
      return problem({ status: 400, code: "invalid_request", title: "Invalid request", detail: `\`status\` is one of ${STATUSES.join(", ")}.`, requestId: ctx.requestId });
    }
    const given = query.get("limit");
    const limit = given === null ? DEFAULT_LIMIT : Number(given);
    if (given !== null && (!/^\d+$/.test(given) || limit < 1 || limit > MAX_LIMIT)) {
      return problem({ status: 400, code: "invalid_request", title: "Invalid request", detail: `\`limit\` is a whole number from 1 to ${MAX_LIMIT}.`, requestId: ctx.requestId });
    }
    const got = (await daemon.call(app.id, "serve.webhook.deliveries", { ...(status === null ? {} : { status }), limit })) as { deliveries?: Record<string, unknown>[] };
    const data = (got.deliveries ?? []).map((row) => {
      const out: Record<string, unknown> = {};
      for (const field of FIELDS) if (row[field] !== null && row[field] !== undefined) out[field] = row[field];
      if (row["gave_up"] === true) out["gave_up"] = true;
      return out;
    });
    return Response.json({ data }, { headers: { "Cache-Control": "no-store" } });
  };
}
