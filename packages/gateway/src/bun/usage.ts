// `GET /v1/usage` (ADR-064, step 21.12): what one user, or the key itself, has spent today (UTC) and what the
// limits of `[serve.limits]` leave, so an app can show "you have used 80%". The daemon works it out
// (`serve.usage`): it reads the cost golem recorded, for the user's sessions and runs, or for everything the key started.

import { problem } from "../problem.ts";
import type { V1Handler } from "./v1.ts";

const USER_MAX = 128;

export function usageRoute(): V1Handler {
  return async ({ req, ctx, app, daemon }) => {
    const user = new URL(req.url).searchParams.get("user");
    if (user !== null && (user === "" || user.length > USER_MAX || /[\u0000-\u001f\u007f]/.test(user))) {
      return problem({ status: 400, code: "invalid_request", title: "Invalid request", detail: `\`user\` is 1 to ${USER_MAX} characters, none a control character.`, requestId: ctx.requestId });
    }
    const got = (await daemon.call(app.id, "serve.usage", user === null ? {} : { principal: user })) as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    if (typeof got["user"] === "string") out["user"] = got["user"];
    out["day"] = got["day"];
    out["cost_usd"] = got["cost_usd"];
    out["limits"] = got["limits"] ?? {};
    if (typeof got["remaining_usd"] === "number") out["remaining_usd"] = got["remaining_usd"];
    return Response.json(out, { headers: { "Cache-Control": "no-store" } });
  };
}
