import { expect, test } from "vitest";
import { claudeOf, claudeRowNote, matchesSource, originWhen, type ClaudeSession } from "./claude-session.ts";

const base: ClaudeSession = { tool: "claude-code", source_id: "s", transcript_path: "/x", live: "idle" };

test("claudeOf reads the external part, null for a golem session", () => {
  expect(claudeOf({ external: base })).toBe(base);
  expect(claudeOf({ external: null })).toBeNull();
  expect(claudeOf(undefined)).toBeNull();
});

test("the row note names working and waiting only", () => {
  expect([claudeRowNote("working"), claudeRowNote("waiting"), claudeRowNote("idle"), claudeRowNote("ended")]).toEqual(["in Terminal", "needs you", null, null]);
});

test("matchesSource splits the list", () => {
  expect(matchesSource({ external: base }, "claude-code")).toBe(true);
  expect(matchesSource({ external: base }, "golem")).toBe(false);
  expect(matchesSource({}, "golem")).toBe(true);
  expect(matchesSource({}, "all")).toBe(true);
});

test("originWhen says started or ended, with the weekday for another day", () => {
  const now = new Date(2026, 11, 4, 15, 0).getTime();
  const created = new Date(2026, 11, 4, 14, 2).toISOString();
  expect(originWhen(base, created, created, now)).toBe("started at 14:02");
  const ended = new Date(2026, 11, 3, 11, 58).toISOString();
  expect(originWhen({ ...base, live: "ended" }, created, ended, now)).toMatch(/^ended at \w+ 11:58$/);
});
