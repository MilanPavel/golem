import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createPage } from "../../store/page.ts";
import { PageProvider } from "../../store/page-context.tsx";
import { fakeClient, fakeFrame } from "../../store/test-support.ts";
import { SessionDock } from "./session-dock.tsx";

const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 5)));
const box = () => screen.getByRole("textbox", { name: "Message" });
const plus = () => screen.getByRole("button", { name: "Add to your message", hidden: true });
const rows = () => within(screen.getByRole("menu", { name: "Add to your message" }));

const SKILLS = {
  skills: ["review", "summarize", "commit-msg", "ship", "notes", "sixth"].map((name) => ({
    name,
    description: `About ${name}`,
    path: `/s/${name}`,
    source: "user",
    usable: true,
  })),
} as never;
const SOURCES = {
  sources: [
    { name: "books", kind: "files", scope: "user", location: "~/b.csv", privacy: "local", status: "ready" },
    { name: "notes-db", kind: "sqlite", scope: "user", location: "~/n.db", privacy: "local", status: "ready" },
  ],
} as never;

function setup(skills: unknown = SKILLS, sources: unknown = SOURCES) {
  const fake = fakeClient();
  fake.raw.listSkills.mockResolvedValue(skills as never);
  fake.raw.listData.mockResolvedValue(sources as never);
  const doc = new EventTarget() as unknown as Document;
  (doc as { visibilityState: string }).visibilityState = "visible";
  const page = createPage(fake.client, { frame: fakeFrame(), doc });
  page.start();
  fake.setState({ status: "connected" });
  const view = render(
    <PageProvider page={page}>
      <SessionDock sessionId="a" />
    </PageProvider>,
  );
  return { fake, view, user: userEvent.setup() };
}

beforeEach(() => {
  localStorage.clear();
  history.replaceState(null, "", "/s/a");
});
afterEach(() => {
  history.replaceState(null, "", "/");
  localStorage.clear();
});

test("the + opens a menu with four rows and tells screen readers it is one", async () => {
  const { user } = setup();
  expect(plus().getAttribute("aria-haspopup")).toBe("menu");
  expect(plus().getAttribute("aria-expanded")).toBe("false");
  await user.click(plus());
  expect(plus().getAttribute("aria-expanded")).toBe("true");
  const items = rows().getAllByRole("menuitem");
  expect(items.map((item) => item.textContent)).toEqual([expect.stringMatching(/^Add pictures or files/), "Skills", "Sources", "/Commands…/"]);
  expect(items[1]?.getAttribute("aria-haspopup")).toBe("menu");
  expect(items[2]?.getAttribute("aria-haspopup")).toBe("menu");
  expect(rows().getByText(/^(⌘|Ctrl )U$/)).toBeTruthy();
  expect(screen.queryByText(/attach/i)).toBeNull();
});

test("Add pictures or files opens the picker", async () => {
  const { user } = setup();
  const click = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
  await user.click(plus());
  await user.click(rows().getByRole("menuitem", { name: /Add pictures or files/ }));
  expect(click).toHaveBeenCalledTimes(1);
  expect((click.mock.contexts[0] as HTMLInputElement).type).toBe("file");
  expect(screen.queryByRole("menu")).toBeNull();
  click.mockRestore();
});

test("Ctrl+U in the box opens the picker without the menu", async () => {
  const { user } = setup();
  const click = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
  await user.click(box());
  await user.keyboard("{Meta>}u{/Meta}");
  await user.keyboard("{Control>}u{/Control}");
  // One of the two is the command key of this platform.
  expect(click).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("menu")).toBeNull();
  click.mockRestore();
});

test("Skills lists five skills with a few words each, and picking one writes the skill command", async () => {
  const { user } = setup();
  await user.click(plus());
  await user.click(rows().getByRole("menuitem", { name: "Skills" }));
  const sub = within(await screen.findByRole("menu", { name: "Skills" }));
  await waitFor(() => expect(sub.getAllByRole("menuitem").length).toBe(6));
  const items = sub.getAllByRole("menuitem").map((item) => item.textContent);
  expect(items).toEqual(["/reviewAbout review", "/summarizeAbout summarize", "/commit-msgAbout commit-msg", "/shipAbout ship", "/notesAbout notes", "All skills…"]);
  fireEvent.click(sub.getByRole("menuitem", { name: /^\/summarize/ }));
  await waitFor(() => expect(box().textContent).toBe("/skill run summarize "));
  expect(document.activeElement === box() || box().contains(document.activeElement)).toBe(true);
});

test("a skill picked into a draft with text puts the text after it as its arguments", async () => {
  const { user } = setup();
  await user.click(box());
  await user.keyboard("the diff");
  await user.click(plus());
  await user.click(rows().getByRole("menuitem", { name: "Skills" }));
  const sub = within(await screen.findByRole("menu", { name: "Skills" }));
  fireEvent.click(await sub.findByRole("menuitem", { name: /^\/review/ }));
  await waitFor(() => expect(box().textContent).toBe("/skill run review the diff"));
});

test("All skills… opens Settings › Skills", async () => {
  const { user } = setup();
  await user.click(plus());
  await user.click(rows().getByRole("menuitem", { name: "Skills" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "All skills…" }));
  await waitFor(() => expect(location.pathname).toBe("/settings/skills"));
});

test("Sources lists the sources, and picking one writes @name at the caret", async () => {
  const { user } = setup();
  await user.click(box());
  await user.keyboard("compare");
  await user.click(plus());
  await user.click(rows().getByRole("menuitem", { name: "Sources" }));
  const sub = within(await screen.findByRole("menu", { name: "Sources" }));
  await waitFor(() => expect(sub.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["@booksfiles", "@notes-dbsqlite", "Manage sources…"]));
  fireEvent.click(sub.getByRole("menuitem", { name: /^@books/ }));
  await waitFor(() => expect(box().textContent).toBe("compare @books "));
});

test("Manage sources… opens the Data page", async () => {
  const { user } = setup();
  await user.click(plus());
  await user.click(rows().getByRole("menuitem", { name: "Sources" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Manage sources…" }));
  await waitFor(() => expect(location.pathname).toBe("/data"));
});

test("an empty list shows one grey line and the link row", async () => {
  const { user } = setup({ skills: [] }, { sources: [] });
  await user.click(plus());
  await user.click(rows().getByRole("menuitem", { name: "Skills" }));
  const skills = within(await screen.findByRole("menu", { name: "Skills" }));
  await waitFor(() => expect(skills.getByText("No skills yet")).toBeTruthy());
  expect(skills.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["All skills…"]);
  await user.keyboard("{ArrowLeft}");
  await user.click(rows().getByRole("menuitem", { name: "Sources" }));
  const sources = within(await screen.findByRole("menu", { name: "Sources" }));
  await waitFor(() => expect(sources.getByText("No sources yet")).toBeTruthy());
  expect(sources.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Manage sources…"]);
});

test("Commands… on an empty box writes / and opens the slash list", async () => {
  const { user } = setup();
  await user.click(plus());
  await user.click(rows().getByRole("menuitem", { name: /^Commands…/ }));
  await waitFor(() => expect(box().textContent).toBe("/"));
  expect(await screen.findByRole("listbox", { name: "Commands" })).toBeTruthy();
});

test("Commands… over a draft with text keeps the draft, and a command is written in front of it", async () => {
  const { user } = setup();
  await user.click(box());
  await user.keyboard("hello");
  await user.click(plus());
  await user.click(rows().getByRole("menuitem", { name: /^Commands…/ }));
  const list = await screen.findByRole("listbox", { name: "Commands" });
  expect(box().textContent).toBe("hello");
  expect(within(list).getAllByRole("option").length).toBeGreaterThan(0);
  await user.keyboard("{Tab}");
  await waitFor(() => expect(box().textContent).toMatch(/^\/\S+ hello$/));
});

test("Escape closes the command list and leaves the draft as it was", async () => {
  const { user } = setup();
  await user.click(box());
  await user.keyboard("hello");
  await user.click(plus());
  await user.click(rows().getByRole("menuitem", { name: /^Commands…/ }));
  await screen.findByRole("listbox", { name: "Commands" });
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("listbox", { name: "Commands" })).toBeNull());
  expect(box().textContent).toBe("hello");
});

test("the arrows move, Home and End jump, Enter picks, and Escape gives the focus back to the box", async () => {
  const { user } = setup();
  plus().focus();
  await user.keyboard("{Enter}");
  const menu = await screen.findByRole("menu", { name: "Add to your message" });
  await waitFor(() => expect(menu.contains(document.activeElement)).toBe(true));
  const names = () => document.activeElement?.textContent ?? "";
  await user.keyboard("{ArrowDown}");
  expect(names()).toBe("Skills");
  await user.keyboard("{End}");
  expect(names()).toContain("Commands…");
  await user.keyboard("{ArrowUp}");
  expect(names()).toBe("Sources");
  await user.keyboard("{Home}");
  expect(names()).toMatch(/^Add pictures or files/);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  expect(box().contains(document.activeElement) || document.activeElement === box()).toBe(true);
});

test("ArrowRight opens a submenu and ArrowLeft closes it", async () => {
  const { user } = setup();
  plus().focus();
  await user.keyboard("{Enter}");
  await screen.findByRole("menu", { name: "Add to your message" });
  await user.keyboard("{ArrowDown}{ArrowRight}");
  const sub = await screen.findByRole("menu", { name: "Skills" });
  await waitFor(() => expect(sub.contains(document.activeElement)).toBe(true));
  await user.keyboard("{ArrowLeft}");
  await waitFor(() => expect(screen.queryByRole("menu", { name: "Skills" })).toBeNull());
  expect(screen.getByRole("menu", { name: "Add to your message" })).toBeTruthy();
});

test("a click outside closes the menu", async () => {
  const { user } = setup();
  await user.click(plus());
  await screen.findByRole("menu");
  // Radix makes the page behind the menu inert, so the click goes round user-event's pointer-events check.
  await userEvent.setup({ pointerEventsCheck: 0 }).click(document.body);
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
});

test("the menu has no accessibility violations", async () => {
  const { user } = setup();
  await user.click(plus());
  await screen.findByRole("menu");
  await settle();
  const result = await axe.run(document.body, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  expect(result.violations).toEqual([]);
});
