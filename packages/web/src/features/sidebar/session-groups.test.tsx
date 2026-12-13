import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { SessionGroup } from "../../store/groups.ts";
import type { SessionSummary } from "../../store/session-list.ts";
import { rpcError } from "../../store/test-support.ts";
import { endGroupDraft, FOLDED_GROUPS_KEY, startGroupDraft } from "../sessions/group-state.ts";
import { setSessionRows, setSessionsActivity, setSessionsGroupBy, setSessionsRecents, setSessionsSortBy, setSessionsSource, setSessionsStatus } from "../sessions/sessions-prefs.ts";
import type { GroupActions } from "./session-groups.tsx";
import { SessionsPanel } from "./sessions-panel.tsx";

const NOW = new Date(2026, 10, 17, 12, 0).getTime();
const at = (days: number) => new Date(2026, 10, 17 - days, 11, 0).toISOString();

function session(id: string, title: string, days: number, extra: Partial<SessionSummary> = {}): SessionSummary {
  const updated = at(days);
  return { session_id: id, created_at: updated, updated_at: updated, last_seq: 1, model_profile: "default", status: "idle", cwd: null, title, ...extra };
}

const claude = (id: string, title: string, extra: Partial<SessionSummary> = {}): SessionSummary =>
  session(id, title, 1, {
    external: { tool: "claude-code", source_id: id, transcript_path: "/x", cwd: "/w", live: "idle", read_only: true, last_via: null },
    ...extra,
  });

const WORK: SessionGroup = { id: "g1", name: "Work", position: 0 };
const IDEAS: SessionGroup = { id: "g2", name: "Ideas", position: 1 };

const SESSIONS: SessionSummary[] = [
  session("a", "Fix the socket", 0, { group_id: "g1" }),
  session("b", "Weekday digest", 1),
  session("c", "Older idea", 3),
  claude("x", "Timeline bug", { group_id: "g1" }),
];

beforeEach(() => {
  setSessionRows("one");
  setSessionsSource("golem");
  setSessionsActivity("all");
  setSessionsStatus("all");
  setSessionsSortBy("activity");
  setSessionsGroupBy("none");
  setSessionsRecents("8");
  localStorage.removeItem(FOLDED_GROUPS_KEY);
});

afterEach(() => endGroupDraft());

function actions(): GroupActions & { [K in keyof GroupActions]: ReturnType<typeof vi.fn> } {
  return {
    create: vi.fn(async (name: string) => ({ id: "g_new", name, position: 2 })),
    rename: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
    move: vi.fn(async () => undefined),
  };
}

function setup(sessions: SessionSummary[] = SESSIONS, groups: SessionGroup[] = [WORK, IDEAS], groupActions = actions()) {
  const view = render(
    <SessionsPanel
      sessions={sessions}
      selectedId={null}
      now={NOW}
      onNavigate={vi.fn()}
      actions={{ rename: vi.fn(async () => undefined), close: vi.fn(async () => undefined) }}
      groups={groups}
      groupActions={groupActions}
    />,
  );
  return { ...view, groupActions };
}

const headOf = (name: string) => document.querySelector(`[data-group-head="${name}"]`) as HTMLElement;
const linkNames = (list: HTMLElement) => within(list).getAllByRole("link").map((link) => link.textContent ?? "");

/** The rows of the list that a head names. */
function rowsUnder(headName: string): HTMLElement {
  const head = screen.getByRole("button", { name: new RegExp(`^${headName}`) });
  return document.querySelector(`ul[aria-labelledby="${head.id}"]`) as HTMLElement;
}

test("groups come above Recents, and a session in a group is not in Recents", () => {
  setup();
  const heads = screen.getAllByRole("button", { expanded: true }).map((button) => button.textContent);
  expect(heads.slice(0, 3)).toEqual(["Work", "Ideas", "Recents"]);
  expect(rowsUnder("Work").textContent).toContain("Fix the socket");
  expect(rowsUnder("Recents").textContent).not.toContain("Fix the socket");
  expect(linkNames(rowsUnder("Recents")).join(" ")).toMatch(/Weekday digest.*Older idea/);
});

test("a Claude Code session in a group shows there while Recents hides Claude Code", () => {
  setup();
  expect(rowsUnder("Work").textContent).toContain("Timeline bug");
  expect(screen.queryByText(/hidden/)).toBeNull();
});

test("a group head shows the count, folds, and the fold is kept", async () => {
  const user = userEvent.setup();
  setup();
  expect(headOf("g1").textContent).toContain("2");
  await user.click(screen.getByRole("button", { name: /^Work/ }));
  expect(screen.queryByText("Fix the socket")).toBeNull();
  expect(JSON.parse(localStorage.getItem(FOLDED_GROUPS_KEY) ?? "[]")).toEqual(["g1"]);
  await user.click(screen.getByRole("button", { name: /^Work/ }));
  expect(screen.getByText("Fix the socket")).toBeTruthy();
  expect(JSON.parse(localStorage.getItem(FOLDED_GROUPS_KEY) ?? "[]")).toEqual([]);
});

test("an empty group says so", () => {
  setup();
  expect(screen.getByText("Empty. Drag a session here.")).toBeTruthy();
});

test("the filter field narrows inside a group, and a group with no match hides", async () => {
  const user = userEvent.setup();
  setup();
  await user.type(screen.getByRole("textbox", { name: "Filter sessions" }), "socket");
  expect(screen.getByText("Fix the socket")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Ideas/ })).toBeNull();
  expect(screen.queryByText("Timeline bug")).toBeNull();
});

test("New group in the filter menu opens a name field; Enter makes the group", async () => {
  const user = userEvent.setup();
  const { groupActions } = setup();
  await user.click(screen.getByRole("button", { name: "Filter options" }));
  await user.click(screen.getByRole("menuitem", { name: "New group" }));
  const field = await screen.findByRole("textbox", { name: "New group name" });
  await waitFor(() => expect(document.activeElement).toBe(field));
  await user.type(field, "Reading{Enter}");
  await waitFor(() => expect(groupActions.create).toHaveBeenCalledWith("Reading"));
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "New group name" })).toBeNull());
});

test("Esc drops a new group, and so does an empty name", async () => {
  const user = userEvent.setup();
  const { groupActions } = setup();
  startGroupDraft();
  const field = await screen.findByRole("textbox", { name: "New group name" });
  await user.type(field, "Oops{Escape}");
  expect(screen.queryByRole("textbox", { name: "New group name" })).toBeNull();
  startGroupDraft();
  await user.type(await screen.findByRole("textbox", { name: "New group name" }), "{Enter}");
  expect(screen.queryByRole("textbox", { name: "New group name" })).toBeNull();
  expect(groupActions.create).not.toHaveBeenCalled();
});

test("a name the daemon refuses shows its reason in plain words, and the field stays", async () => {
  const user = userEvent.setup();
  const groupActions = actions();
  groupActions.create.mockRejectedValueOnce(rpcError(-32602, "name_taken", { reason: "name_taken" }));
  setup(SESSIONS, [WORK, IDEAS], groupActions);
  startGroupDraft();
  await user.type(await screen.findByRole("textbox", { name: "New group name" }), "work{Enter}");
  expect((await screen.findByRole("alert")).textContent).toBe("You already have a group with that name.");
  expect(screen.getByRole("textbox", { name: "New group name" })).toBeTruthy();
});

test("a group's menu renames it", async () => {
  const user = userEvent.setup();
  const { groupActions } = setup();
  await user.click(screen.getByRole("button", { name: "Actions for group Work" }));
  await user.click(screen.getByRole("menuitem", { name: "Rename" }));
  const field = await screen.findByRole("textbox", { name: "Rename group Work" });
  await user.clear(field);
  await user.type(field, "Job{Enter}");
  await waitFor(() => expect(groupActions.rename).toHaveBeenCalledWith("g1", "Job"));
});

test("a group's menu deletes it, and says the sessions go back to Recents", async () => {
  const user = userEvent.setup();
  const { groupActions } = setup();
  await user.click(screen.getByRole("button", { name: "Actions for group Work" }));
  const item = screen.getByRole("menuitem", { name: /Delete group/ });
  expect(item.textContent).toContain("sessions go back to Recents");
  await user.click(item);
  expect(groupActions.remove).toHaveBeenCalledWith("g1");
});

test("after the daemon deletes a group its sessions are in Recents", () => {
  const { rerender } = setup();
  rerender(
    <SessionsPanel
      sessions={SESSIONS.map((item) => ({ ...item, group_id: null }))}
      selectedId={null}
      now={NOW}
      onNavigate={vi.fn()}
      groups={[IDEAS]}
      groupActions={actions()}
    />,
  );
  expect(screen.queryByRole("button", { name: /^Work/ })).toBeNull();
  expect(rowsUnder("Recents").textContent).toContain("Fix the socket");
});

test("the row menu moves a session to a group, with a dot on the one it is in", async () => {
  const user = userEvent.setup();
  const { groupActions } = setup();
  await user.click(screen.getByRole("button", { name: "Actions for Weekday digest" }));
  screen.getByRole("menuitem", { name: "Move to group" }).focus();
  await user.keyboard("{ArrowRight}");
  const ideas = await screen.findByRole("menuitemradio", { name: "Ideas" });
  expect(screen.getByRole("menuitemradio", { name: "Work" }).getAttribute("aria-checked")).toBe("false");
  ideas.focus();
  await user.keyboard("{Enter}");
  expect(groupActions.move).toHaveBeenCalledWith("b", "g2");
});

test("a session in a group can be taken out from its menu, and the current group is checked", async () => {
  const user = userEvent.setup();
  const { groupActions } = setup();
  await user.click(screen.getByRole("button", { name: "Actions for Fix the socket" }));
  screen.getByRole("menuitem", { name: "Move to group" }).focus();
  await user.keyboard("{ArrowRight}");
  expect((await screen.findByRole("menuitemradio", { name: "Work" })).getAttribute("aria-checked")).toBe("true");
  await user.keyboard("{Escape}{Escape}");
  await user.click(screen.getByRole("button", { name: "Actions for Fix the socket" }));
  await user.click(screen.getByRole("menuitem", { name: "Remove from group" }));
  expect(groupActions.move).toHaveBeenCalledWith("a", null);
});

test("a Claude Code session can be moved too", async () => {
  const user = userEvent.setup();
  setup([claude("x", "Timeline bug", { group_id: "g1" })]);
  await user.click(screen.getByRole("button", { name: "Actions for Timeline bug" }));
  expect(screen.getByRole("menuitem", { name: "Move to group" })).toBeTruthy();
});

test("New group… in the row menu makes the group, then moves the session into it", async () => {
  const user = userEvent.setup();
  const { groupActions } = setup();
  await user.click(screen.getByRole("button", { name: "Actions for Weekday digest" }));
  screen.getByRole("menuitem", { name: "Move to group" }).focus();
  await user.keyboard("{ArrowRight}");
  await user.click(await screen.findByRole("menuitem", { name: "New group…" }));
  await user.type(await screen.findByRole("textbox", { name: "New group name" }), "Digests{Enter}");
  await waitFor(() => expect(groupActions.move).toHaveBeenCalledWith("b", "g_new"));
  expect(groupActions.create).toHaveBeenCalledWith("Digests");
});

/** A drag the way a browser makes it: the dataTransfer carries the type and the data. */
function dragData() {
  const store = new Map<string, string>();
  return {
    types: [] as string[],
    setData(type: string, value: string) {
      store.set(type, value);
      this.types = [...store.keys()];
    },
    getData: (type: string) => store.get(type) ?? "",
    effectAllowed: "",
    dropEffect: "",
  };
}

test("a row dropped on a group head moves there, and the head shows it will take it", () => {
  const { groupActions } = setup();
  const data = dragData();
  const row = screen.getByText("Weekday digest").closest("li") as HTMLElement;
  fireEvent.dragStart(row, { dataTransfer: data });
  const head = headOf("g2");
  fireEvent.dragOver(head, { dataTransfer: data });
  expect(head.hasAttribute("data-drop")).toBe(true);
  fireEvent.drop(head, { dataTransfer: data });
  expect(groupActions.move).toHaveBeenCalledWith("b", "g2");
  expect(head.hasAttribute("data-drop")).toBe(false);
});

test("a row dropped on the Recents head leaves its group", () => {
  const { groupActions } = setup();
  const data = dragData();
  fireEvent.dragStart(screen.getByText("Fix the socket").closest("li") as HTMLElement, { dataTransfer: data });
  fireEvent.drop(document.querySelector("[data-recents-head]") as HTMLElement, { dataTransfer: data });
  expect(groupActions.move).toHaveBeenCalledWith("a", null);
});

test("a drag that is not a session is left alone", () => {
  const { groupActions } = setup();
  const data = dragData();
  fireEvent.drop(headOf("g1"), { dataTransfer: data });
  expect(groupActions.move).not.toHaveBeenCalled();
});

test("an older daemon: no group controls and no groups on the page", async () => {
  const user = userEvent.setup();
  render(<SessionsPanel sessions={SESSIONS} selectedId={null} now={NOW} onNavigate={vi.fn()} actions={{ rename: vi.fn(async () => undefined), close: vi.fn(async () => undefined) }} />);
  await user.click(screen.getByRole("button", { name: "Filter options" }));
  expect(screen.queryByRole("menuitem", { name: "New group" })).toBeNull();
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "Actions for Weekday digest" }));
  expect(screen.queryByRole("menuitem", { name: "Move to group" })).toBeNull();
  const row = screen.getByText("Weekday digest").closest("li") as HTMLElement;
  expect(row.getAttribute("draggable")).toBeNull();
});

test("the panel with groups has no accessibility violations", async () => {
  const { container } = setup();
  const result = await axe.run(container);
  expect(result.violations).toEqual([]);
});
