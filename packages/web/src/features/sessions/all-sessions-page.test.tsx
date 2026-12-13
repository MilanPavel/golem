import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { beforeEach, expect, test, vi } from "vitest";
import type { SessionSummary } from "../../store/session-list.ts";
import { GroupsProvider } from "../sidebar/session-groups.tsx";
import { AllSessionsView, PAGE_SIZE } from "./all-sessions-page.tsx";
import {
  readSessionsActivity,
  readSessionsGroupBy,
  readSessionsRecents,
  setSessionsActivity,
  setSessionsGroupBy,
  setSessionsRecents,
  setSessionsSortBy,
  setSessionsSource,
  setSessionsStatus,
} from "./sessions-prefs.ts";

beforeEach(() => {
  setSessionsSource("all");
  setSessionsActivity("all");
  setSessionsStatus("all");
  setSessionsSortBy("activity");
  setSessionsGroupBy("none");
  setSessionsRecents("8");
});

const NOW = new Date(2026, 10, 17, 12, 0).getTime();
const at = (days: number, hour = 11) => new Date(2026, 10, 17 - days, hour, 0).toISOString();

function session(id: string, title: string | null, cwd: string | null, updated: string, extra: Partial<SessionSummary> = {}): SessionSummary {
  return { session_id: id, created_at: updated, updated_at: updated, last_seq: 1, model_profile: "default", status: "idle", cwd, title, ...extra };
}

const CLAUDE = session("cc", "Claude job", "/w/golem", at(0, 10), {
  origin: "claude-code",
  external: { tool: "claude-code", source_id: "s", transcript_path: "/x.jsonl", cwd: "/w/golem", live: "idle", read_only: true, last_via: null },
});

const SESSIONS: SessionSummary[] = [
  session("a", "Fix the socket", "/Users/you/repos/golem", at(0)),
  session("b", "Weekday digest", "/Users/you/notes", at(1), { origin: "routine:digest" }),
  session("c", "Older idea", "/Users/you/notes", at(3)),
  session("d", "Ancient work", null, at(30)),
  session("e", "Closed one", "/Users/you/notes", at(0), { status: "closed" }),
  CLAUDE,
];

function setup(sessions: SessionSummary[] = SESSIONS) {
  const onNavigate = vi.fn();
  const actions = { rename: vi.fn(() => Promise.resolve()), close: vi.fn(() => Promise.resolve()) };
  const view = render(<AllSessionsView sessions={sessions} now={NOW} onNavigate={onNavigate} actions={actions} />);
  return { ...view, onNavigate, actions };
}

const rows = () => [...document.querySelectorAll<HTMLElement>("[data-session-row]")];

/** Open one of the page's menus and choose a radio with the keys. */
async function choose(user: ReturnType<typeof userEvent.setup>, menu: RegExp, radio: string) {
  await user.click(screen.getByRole("button", { name: menu }));
  const item = await screen.findByRole("menuitemradio", { name: radio });
  item.focus();
  await user.keyboard("{Enter}");
}

test("the heading, the count, and every open session as a row with its folder and age", () => {
  setup();
  expect(screen.getByRole("heading", { name: "All sessions" })).toBeTruthy();
  expect(screen.getByText("5 of 5 sessions")).toBeTruthy();
  expect(screen.queryByText("Closed one")).toBeNull();
  expect(rows()).toHaveLength(5);
  const first = screen.getByRole("link", { name: /Fix the socket/ });
  expect(within(first).getByText("golem")).toBeTruthy();
  expect(within(first).getByText("Updated 1h ago")).toBeTruthy();
  expect(first.getAttribute("href")).toBe("/s/a");
});

test("it ignores the Recents limit", () => {
  setSessionsRecents("5");
  const many = Array.from({ length: 12 }, (_, index) => session(`m${index}`, `Session ${index}`, "/w/x", at(0, 11 - Math.floor(index / 2))));
  setup(many);
  expect(rows()).toHaveLength(12);
  expect(screen.queryByRole("button", { name: /Recents/ })).toBeNull();
  expect(readSessionsRecents()).toBe("5");
});

test("a click on a row opens the session", async () => {
  const user = userEvent.setup();
  const { onNavigate } = setup();
  await user.click(screen.getByRole("link", { name: /Older idea/ }));
  expect(onNavigate).toHaveBeenCalledWith("/s/c");
});

test("search narrows the list by title or folder and Esc clears it", async () => {
  const user = userEvent.setup();
  setup();
  const field = screen.getByRole("textbox", { name: "Search sessions" });
  await user.type(field, "idea");
  expect(rows()).toHaveLength(1);
  expect(screen.getByText("1 of 5 sessions")).toBeTruthy();
  await user.clear(field);
  await user.type(field, "notes");
  expect(rows()).toHaveLength(2);
  await user.keyboard("{Escape}");
  expect((field as HTMLInputElement).value).toBe("");
  expect(rows()).toHaveLength(5);
});

test("Last activity filters, and the choice is the panel's stored one", async () => {
  const user = userEvent.setup();
  setup();
  await choose(user, /^Last activity/, "7d");
  expect(readSessionsActivity()).toBe("7d");
  expect(screen.queryByText("Ancient work")).toBeNull();
  expect(rows()).toHaveLength(4);
  expect(screen.getByRole("list", { name: "Active filters" })).toBeTruthy();
});

test("Source shows only with Claude Code sessions, and filters them", async () => {
  const user = userEvent.setup();
  setup();
  await choose(user, /^Source/, "Claude Code");
  expect(rows()).toHaveLength(1);
  expect(screen.getByText("Claude job")).toBeTruthy();
  expect(screen.getByText("Claude Code", { selector: ".sr-only" })).toBeTruthy();
});

test("without Claude Code sessions there is no Source menu", () => {
  setup(SESSIONS.slice(0, 4));
  expect(screen.queryByRole("button", { name: /^Source/ })).toBeNull();
});

test("Status filters to sessions waiting for you", async () => {
  const user = userEvent.setup();
  setup([...SESSIONS, session("w", "Needs an answer", "/w/x", at(0), { status: "waiting" })]);
  await choose(user, /^Status/, "Waiting for you");
  expect(rows()).toHaveLength(1);
  expect(screen.getByText("Needs an answer")).toBeTruthy();
});

test("Group by folder puts a head over each folder", async () => {
  const user = userEvent.setup();
  setup();
  await choose(user, /^Group by/, "Folder");
  expect(readSessionsGroupBy()).toBe("folder");
  expect(screen.getAllByRole("heading", { level: 2 }).map((head) => head.textContent)).toEqual(expect.arrayContaining(["golem", "notes", "No folder"]));
});

test("Sort by name orders the titles", async () => {
  const user = userEvent.setup();
  setup();
  await choose(user, /^Sort by/, "Name");
  expect(rows().map((row) => row.querySelector("a span span span")?.textContent)).toEqual(["Ancient work", "Claude job", "Fix the socket", "Older idea", "Weekday digest"]);
});

test("an empty result says so and Clear filters puts everything back", async () => {
  const user = userEvent.setup();
  setup();
  await choose(user, /^Last activity/, "1d");
  await user.type(screen.getByRole("textbox", { name: "Search sessions" }), "nothing like this");
  expect(screen.getByText("No sessions match.")).toBeTruthy();
  expect(screen.getByText("0 of 5 sessions")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(readSessionsActivity()).toBe("all");
  // The source goes back to its default too, golem, which hides the Claude Code session.
  expect(rows()).toHaveLength(4);
});

test("no sessions at all: a plain note, no Clear filters", () => {
  setup([]);
  expect(screen.getByText("No sessions yet.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
});

test("a long list is drawn in pages, and Show more adds the next", async () => {
  const user = userEvent.setup();
  const many = Array.from({ length: PAGE_SIZE * 2 + 5 }, (_, index) => session(`n${index}`, `Long ${index}`, "/w/x", new Date(NOW - index * 60_000).toISOString()));
  setup(many);
  expect(rows()).toHaveLength(PAGE_SIZE);
  expect(screen.getByText(`${PAGE_SIZE * 2 + 5} of ${PAGE_SIZE * 2 + 5} sessions`)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: /Show more/ }));
  expect(rows()).toHaveLength(PAGE_SIZE * 2);
  await user.click(screen.getByRole("button", { name: /Show more/ }));
  expect(rows()).toHaveLength(PAGE_SIZE * 2 + 5);
  expect(screen.queryByRole("button", { name: /Show more/ })).toBeNull();
});

test("the row menu renames and closes", async () => {
  const user = userEvent.setup();
  const { actions } = setup();
  await user.click(screen.getByRole("button", { name: "Actions for Older idea" }));
  await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
  const field = screen.getByRole("textbox", { name: "Rename Older idea" });
  await user.clear(field);
  await user.type(field, "Newer idea{Enter}");
  expect(actions.rename).toHaveBeenCalledWith("c", "Newer idea");
  await user.click(screen.getByRole("button", { name: "Actions for Ancient work" }));
  await user.click(await screen.findByRole("menuitem", { name: "Close" }));
  await user.click(await screen.findByRole("button", { name: /^Close/ }));
  expect(actions.close).toHaveBeenCalledWith("d");
});

test("it has no accessibility violations", async () => {
  const { container } = setup();
  expect((await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } })).violations).toEqual([]);
});

test("with groups, the row menu moves a session to a group and takes it out", async () => {
  const user = userEvent.setup();
  const groupActions = { create: vi.fn(), rename: vi.fn(), remove: vi.fn(), move: vi.fn(async () => undefined) };
  const grouped = SESSIONS.map((item) => (item.session_id === "c" ? { ...item, group_id: "g1" } : item));
  render(
    <GroupsProvider groups={[{ id: "g1", name: "Work", position: 0 }]} actions={groupActions}>
      <AllSessionsView sessions={grouped} now={NOW} onNavigate={vi.fn()} actions={{ rename: vi.fn(async () => undefined), close: vi.fn(async () => undefined) }} />
    </GroupsProvider>,
  );
  await user.click(screen.getByRole("button", { name: "Actions for Fix the socket" }));
  screen.getByRole("menuitem", { name: "Move to group" }).focus();
  await user.keyboard("{ArrowRight}");
  const work = await screen.findByRole("menuitemradio", { name: "Work" });
  work.focus();
  await user.keyboard("{Enter}");
  expect(groupActions.move).toHaveBeenCalledWith("a", "g1");
  await user.click(screen.getByRole("button", { name: "Actions for Older idea" }));
  await user.click(screen.getByRole("menuitem", { name: "Remove from group" }));
  expect(groupActions.move).toHaveBeenCalledWith("c", null);
});
