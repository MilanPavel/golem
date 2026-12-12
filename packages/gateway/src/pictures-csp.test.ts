import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { CONTENT_SECURITY_POLICY } from "./core.ts";

// The web page draws pictures from blob: object URLs (packages/web/src/features/chat/picture-cache.ts,
// store/picture.ts). The dev server sends no policy, so only this test sees a policy that forbids them.

const tauri = JSON.parse(
  readFileSync(new URL("../../../apps/desktop/src-tauri/tauri.conf.json", import.meta.url), "utf8"),
) as { app: { security: { csp: string } } };

function directives(policy: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const part of policy.split(";")) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (name) out.set(name, values);
  }
  return out;
}

const policies = { gateway: CONTENT_SECURITY_POLICY, desktop: tauri.app.security.csp };

for (const [where, policy] of Object.entries(policies)) {
  test(`${where}: img-src allows blob: pictures and no other directive does`, () => {
    const d = directives(policy);
    assert.ok(d.get("img-src")?.includes("blob:"), "img-src must allow blob:");
    for (const [name, values] of d) {
      if (name !== "img-src") assert.equal(values.includes("blob:"), false, `${name} must not allow blob:`);
    }
  });
}
