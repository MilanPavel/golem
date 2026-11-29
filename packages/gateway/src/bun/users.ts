// `DELETE /v1/users/:user` and `GET /v1/users/:user/export` (ADR-064, step 21.14): erase or export everything golem holds
// about one user of the app. The daemon does the work (`serve.user.delete`, `serve.user.export`) for a user of the app, under any of its keys.
// The export is one JSON document, streamed: the runs and the chats come a page at a time from the daemon, so a user with a
// lot of history never sits in memory whole.

import { problem } from "../problem.ts";
import type { V1Handler } from "./v1.ts";

const USER_MAX = 128;
const PAGE = 20;

function validUser(user: string): boolean {
  return user.length >= 1 && user.length <= USER_MAX && !/[\u0000-\u001f\u007f]/.test(user);
}

const bad = (ctx: { requestId: string }): Response =>
  problem({ status: 400, code: "invalid_request", title: "Invalid request", detail: `\`user\` is 1 to ${USER_MAX} characters, none a control character.`, requestId: ctx.requestId });

/** `DELETE /v1/users/:user`: `202` when it is done. The answer is the same when there was nothing left. */
export function deleteUserRoute(): V1Handler {
  return async ({ ctx, app, daemon, params }) => {
    const user = params["user"] ?? "";
    if (!validUser(user)) return bad(ctx);
    // A delete is not stopped by a caller that hangs up: it is safe to repeat, but there is no reason to leave it half done.
    const never = new AbortController().signal;
    if (daemon.stream !== undefined) await daemon.stream(app.id, "serve.user.delete", { principal: user }, () => undefined, never);
    else await daemon.call(app.id, "serve.user.delete", { principal: user });
    return Response.json({ user, deleted: true }, { status: 202, headers: { "Cache-Control": "no-store" } });
  };
}

interface Page {
  items: unknown[];
  next: string | null;
}

/** `GET /v1/users/:user/export`: `{"user", "exported_at", "runs": [...], "chats": [...], "usage": {...}}`. */
export function exportUserRoute(now: () => number = Date.now): V1Handler {
  return async ({ ctx, app, daemon, params }) => {
    const user = params["user"] ?? "";
    if (!validUser(user)) return bad(ctx);
    const page = async (part: string, after: string | null): Promise<Page> => {
      const got = (await daemon.call(app.id, "serve.user.export", { principal: user, part, limit: PAGE, ...(after === null ? {} : { after }) })) as Partial<Page>;
      return { items: Array.isArray(got.items) ? got.items : [], next: typeof got.next === "string" ? got.next : null };
    };
    // The first page is read now, so a daemon that refuses is a problem response and not a broken body.
    const first = await page("runs", null);
    async function* body(): AsyncGenerator<string> {
      yield `{"user":${JSON.stringify(user)},"exported_at":${JSON.stringify(new Date(now()).toISOString())}`;
      for (const part of ["runs", "chats"] as const) {
        yield `,"${part}":[`;
        let current: Page = part === "runs" ? first : await page(part, null);
        let n = 0;
        for (;;) {
          for (const item of current.items) yield `${n++ === 0 ? "" : ","}${JSON.stringify(item)}`;
          if (current.next === null) break;
          current = await page(part, current.next);
        }
        yield "]";
      }
      const usage = await page("usage", null);
      yield `,"usage":${JSON.stringify(usage.items[0] ?? {})}}`;
    }
    const chunks = body();
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const next = await chunks.next();
          if (next.done === true) controller.close();
          else controller.enqueue(encoder.encode(next.value));
        } catch (error) {
          controller.error(error);
        }
      },
      async cancel() {
        await chunks.return(undefined);
      },
    });
    return new Response(stream, { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
  };
}
