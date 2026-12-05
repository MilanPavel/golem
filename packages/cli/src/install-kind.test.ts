import assert from "node:assert/strict";
import { test } from "node:test";

import { isAppTree } from "./install-kind.ts";

const none = (): string => {
  throw new Error("ENOENT");
};

test("a tree inside .app/Contents/Resources is the desktop app", () => {
  assert.equal(isAppTree("/Applications/Golem.app/Contents/Resources/golem/bin/golem", none), true);
});

test("a libexec/install-kind file that says app marks the tree", () => {
  const seen: string[] = [];
  const read = (file: string): string => {
    seen.push(file);
    return "app\n";
  };
  assert.equal(isAppTree("/opt/golem/bin/golem", read), true);
  assert.deepEqual(seen, ["/opt/golem/libexec/install-kind"]);
});

test("other trees are not the app", () => {
  assert.equal(isAppTree("/opt/homebrew/Cellar/golem/1.0.0/bin/golem", none), false);
  assert.equal(isAppTree("/opt/golem/bin/golem", () => "homebrew"), false);
});
