import { expect, test } from "vitest";
import type { SessionSummary } from "../../store/session-list.ts";
import { activeChips, arrangeGroups, arrangeSessions, splitByGroup, filterSessions, recentsLimit, sortSessions, type ListQuery } from "./sessions-list.ts";
import { DEFAULT_PREFS } from "./sessions-prefs.ts";

const NOW = new Date(2026, 10, 17, 12, 0).getTime();
const at = (days: number, hour = 11) => new Date(2026, 10, 17 - days, hour, 0).toISOString();

function s(id: string, title: string | null, days: number, extra: Partial<SessionSummary> = {}): SessionSummary {
  const updated = at(days);
  return { session_id: id, created_at: updated, updated_at: updated, last_seq: 1, model_profile: "default", status: "idle", cwd: "/w/golem", title, ...extra };
}

const claude = (id: string, days: number): SessionSummary =>
  s(id, `Claude ${id}`, days, {
    external: { tool: "claude-code", source_id: id, transcript_path: "/x", cwd: "/w", live: "idle", read_only: true, last_via: null },
  });

const query = (extra: Partial<ListQuery> = {}): ListQuery => ({ ...DEFAULT_PREFS, source: "all", recents: "all", needle: "", expanded: false, ...extra });
const ids = (list: readonly SessionSummary[]) => list.map((item) => item.session_id);
const chunkIds = (result: ReturnType<typeof arrangeSessions>) => result.sections.map((section) => section.chunks.map((chunk) => chunk.rows.map((row) => row.session.session_id)));

const LIST = [s("a", "Beta", 0), s("b", "alpha", 2), s("c", "Gamma", 10), s("d", null, 40), claude("x", 1)];

test("recentsLimit reads the number, and all means no limit", () => {
  expect(recentsLimit("5")).toBe(5);
  expect(recentsLimit("20")).toBe(20);
  expect(recentsLimit("all")).toBeNull();
});

test("filterSessions: last activity keeps the sessions inside the days", () => {
  expect(ids(filterSessions(LIST, query({ activity: "1d" }), NOW))).toEqual(["a"]);
  expect(ids(filterSessions(LIST, query({ activity: "3d" }), NOW))).toEqual(["a", "b", "x"]);
  expect(ids(filterSessions(LIST, query({ activity: "30d" }), NOW))).toEqual(["a", "b", "c", "x"]);
  expect(ids(filterSessions(LIST, query({ activity: "all" }), NOW))).toEqual(["a", "b", "c", "d", "x"]);
});

test("filterSessions: source", () => {
  expect(ids(filterSessions(LIST, query({ source: "golem" }), NOW))).toEqual(["a", "b", "c", "d"]);
  expect(ids(filterSessions(LIST, query({ source: "claude-code" }), NOW))).toEqual(["x"]);
});

test("filterSessions: status working takes running and queued, waiting takes waiting", () => {
  const list = [s("r", "r", 0, { status: "running" }), s("q", "q", 0, { status: "running", wait_reason: "slot", wait_line: "m" }), s("w", "w", 0, { status: "waiting" }), s("i", "i", 0)];
  expect(ids(filterSessions(list, query({ status: "working" }), NOW))).toEqual(["r", "q"]);
  expect(ids(filterSessions(list, query({ status: "waiting" }), NOW))).toEqual(["w"]);
  expect(ids(filterSessions(list, query({ status: "all" }), NOW))).toEqual(["r", "q", "w", "i"]);
});

test("filterSessions: the field matches title and folder, without case", () => {
  expect(ids(filterSessions(LIST, query({ needle: " ALPH " }), NOW))).toEqual(["b"]);
  expect(ids(filterSessions(LIST, query({ needle: "golem" }), NOW))).toEqual(["a", "b", "c", "d", "x"]);
});

test("sortSessions: newest first, or by name with the untitled last; the input is not changed", () => {
  const shuffled = [LIST[2]!, LIST[0]!, LIST[3]!, LIST[1]!];
  expect(ids(sortSessions(shuffled, "activity"))).toEqual(["a", "b", "c", "d"]);
  expect(ids(sortSessions(shuffled, "name"))).toEqual(["b", "a", "c", "d"]);
  expect(ids(shuffled)).toEqual(["c", "a", "d", "b"]);
});

test("arrangeSessions: flat by default, with one head-less section", () => {
  const result = arrangeSessions(LIST, query(), NOW);
  expect(result.sections).toHaveLength(1);
  expect(result.sections[0]!.label).toBeNull();
  expect(chunkIds(result)).toEqual([[["a"], ["x"], ["b"], ["c"], ["d"]]]);
  expect(result).toMatchObject({ total: 5, shown: 5 });
});

test("arrangeSessions: Recents shows the newest N, View all lifts the limit, and a word in the field searches them all", () => {
  expect(chunkIds(arrangeSessions(LIST, query({ recents: "5" }), NOW))).toEqual([[["a"], ["x"], ["b"], ["c"], ["d"]]]);
  const cut = arrangeSessions([...LIST, s("e", "Echo", 50), s("f", "Foxtrot", 60), s("g", "Golf", 70)], query({ recents: "5" }), NOW);
  expect(cut).toMatchObject({ total: 8, shown: 5 });
  expect(chunkIds(cut)[0]!.flat()).toEqual(["a", "x", "b", "c", "d"]);
  const all = arrangeSessions([...LIST, s("e", "Echo", 50), s("f", "Foxtrot", 60), s("g", "Golf", 70)], query({ recents: "5", expanded: true }), NOW);
  expect(all).toMatchObject({ total: 8, shown: 8 });
  const found = arrangeSessions([...LIST, s("g", "Golf", 70)], query({ recents: "5", needle: "golf" }), NOW);
  expect(chunkIds(found)).toEqual([[["g"]]]);
});

test("arrangeSessions: the limit counts roots, and forks stay under their root", () => {
  const list = [s("p", "Parent", 0), s("f1", "Fork one", 1, { forked_from: "p" }), s("q", "Other", 2), s("r", "Third", 3)];
  const result = arrangeSessions(list, query({ recents: "5" }), NOW);
  expect(chunkIds(result)).toEqual([[["p", "f1"], ["q"], ["r"]]]);
  expect(arrangeSessions([...list, s("z1", "z1", 4), s("z2", "z2", 5), s("z3", "z3", 6)], query({ recents: "5" }), NOW).shown).toBe(5);
});

test("arrangeSessions: by time gives the heads, and Sort by Name orders inside a head", () => {
  const byTime = arrangeSessions(LIST, query({ groupBy: "time" }), NOW);
  expect(byTime.sections.map((section) => section.label)).toEqual(["Today", "Yesterday", "Previous 7 days", "Earlier"]);
  const named = arrangeSessions([s("a", "Zed", 0), s("b", "Abe", 0)], query({ groupBy: "time", sortBy: "name" }), NOW);
  expect(chunkIds(named)).toEqual([[["b"], ["a"]]]);
});

test("arrangeSessions: by folder gives one head for each folder, in the order of the list", () => {
  const list = [s("a", "A", 0, { cwd: "/w/notes" }), s("b", "B", 1, { cwd: "/w/golem" }), s("c", "C", 2, { cwd: "/w/notes" }), s("d", "D", 3, { cwd: null })];
  const result = arrangeSessions(list, query({ groupBy: "folder" }), NOW);
  expect(result.sections.map((section) => section.label)).toEqual(["notes", "golem", "No folder"]);
  expect(chunkIds(result)).toEqual([[["a"], ["c"]], [["b"]], [["d"]]]);
});

test("arrangeSessions: nothing that passes gives no section", () => {
  expect(arrangeSessions(LIST, query({ needle: "zzz" }), NOW)).toEqual({ sections: [], total: 0, shown: 0 });
});

test("activeChips: none for the defaults, one for each other choice, and no source chip without Claude Code sessions", () => {
  expect(activeChips(DEFAULT_PREFS, true)).toEqual([]);
  const prefs = { source: "all", activity: "7d", status: "waiting", groupBy: "folder", sortBy: "name", recents: "20" } as const;
  expect(activeChips(prefs, true).map((chip) => [chip.key, chip.label])).toEqual([
    ["source", "Everywhere"],
    ["activity", "7d"],
    ["status", "Waiting for you"],
    ["groupBy", "By folder"],
    ["sortBy", "Sort: name"],
    ["recents", "Recents: 20"],
  ]);
  expect(activeChips(prefs, false).map((chip) => chip.key)).not.toContain("source");
  expect(activeChips({ ...DEFAULT_PREFS, recents: "all" }, true)[0]!.label).toBe("All in Recents");
});

const G1 = { id: "g1", name: "Work", position: 0 };
const G2 = { id: "g2", name: "Ideas", position: 1 };
const GROUPED = [s("a", "Beta", 0, { group_id: "g1" }), s("b", "alpha", 2, { group_id: "g1" }), s("c", "Gamma", 10), claude("x", 1), s("e", "Gone", 3, { group_id: "g_old" })];

test("splitByGroup: a session in a group leaves the rest, an unknown group sends it back", () => {
  const { inGroup, ungrouped } = splitByGroup(GROUPED, [G1, G2]);
  expect(ids(inGroup.get("g1") ?? [])).toEqual(["a", "b"]);
  expect(inGroup.get("g2")).toEqual([]);
  expect(ids(ungrouped)).toEqual(["c", "x", "e"]);
});

test("splitByGroup: with no groups every session is ungrouped", () => {
  expect(ids(splitByGroup(GROUPED, []).ungrouped)).toEqual(ids(GROUPED));
});

test("arrangeGroups: groups keep their order, sessions sort, an empty group stays", () => {
  const { inGroup } = splitByGroup(GROUPED, [G1, G2]);
  const blocks = arrangeGroups(inGroup, [G1, G2], query(), NOW);
  expect(blocks.map((block) => block.group.id)).toEqual(["g1", "g2"]);
  expect(blocks[0]?.chunks.map((chunk) => chunk.root.session_id)).toEqual(["a", "b"]);
  expect(blocks[1]).toMatchObject({ shown: 0, all: 0 });
  expect(arrangeGroups(inGroup, [G1, G2], query({ sortBy: "name" }), NOW)[0]?.chunks.map((chunk) => chunk.root.session_id)).toEqual(["b", "a"]);
});

test("arrangeGroups: the text and the filters apply inside, and a group with no match hides", () => {
  const { inGroup } = splitByGroup(GROUPED, [G1, G2]);
  const typed = arrangeGroups(inGroup, [G1, G2], query({ needle: "alp" }), NOW);
  expect(typed.map((block) => [block.group.id, block.shown])).toEqual([["g1", 1]]);
  const recent = arrangeGroups(inGroup, [G1, G2], query({ activity: "1d" }), NOW);
  expect(recent.map((block) => [block.group.id, block.shown])).toEqual([["g1", 1]]);
});

test("arrangeGroups: the source filter and the Recents limit do not reach into a group", () => {
  const withClaude = [claude("x", 1), s("a", "Beta", 0)].map((item) => ({ ...item, group_id: "g1" }));
  const { inGroup } = splitByGroup(withClaude, [G1]);
  const blocks = arrangeGroups(inGroup, [G1], query({ source: "golem", recents: "5" }), NOW);
  expect(blocks[0]?.chunks.map((chunk) => chunk.root.session_id)).toEqual(["a", "x"]);
});
