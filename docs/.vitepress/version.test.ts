import assert from "node:assert/strict";
import { test } from "node:test";
import { latestVersion } from "./version.ts";

test("the newest stable version is the first heading", () => {
  assert.equal(latestVersion("# Changelog\n\n## [0.21.0] - 2026-11-26\n\n## [0.20.0] - 2026-11-24\n"), "0.21.0");
});

test("a prerelease section is skipped", () => {
  assert.equal(latestVersion("## [0.22.0-rc.1] - 2026-11-27\n## [0.21.0] - 2026-11-26\n"), "0.21.0");
});

test("a changelog with no release gives null", () => {
  assert.equal(latestVersion("# Changelog\n"), null);
});
