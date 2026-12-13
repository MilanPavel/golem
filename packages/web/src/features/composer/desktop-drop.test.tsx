import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createPage } from "../../store/page.ts";
import { PageProvider } from "../../store/page-context.tsx";
import { fakeClient, fakeFrame, rpcError } from "../../store/test-support.ts";
import { canDropPaths, DESKTOP_DROP_EVENT, handleDesktopDrop, readDesktopDrop, type DropTarget } from "./desktop-drop.ts";
import { SessionDock } from "./session-dock.tsx";

const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 5)));
const app = globalThis as { __GOLEM_APP__?: unknown };

function emit(detail: unknown): void {
  act(() => {
    window.dispatchEvent(new CustomEvent(DESKTOP_DROP_EVENT, { detail }));
  });
}

function setup() {
  const fake = fakeClient();
  const doc = new EventTarget() as unknown as Document;
  (doc as { visibilityState: string }).visibilityState = "visible";
  const page = createPage(fake.client, { frame: fakeFrame(), doc });
  page.start();
  fake.setState({ status: "connected" });
  render(
    <PageProvider page={page}>
      <SessionDock sessionId="a" />
    </PageProvider>,
  );
  return { fake, user: userEvent.setup() };
}

beforeEach(() => {
  localStorage.clear();
  app.__GOLEM_APP__ = Object.freeze({ version: "1.0.0", dropPaths: true });
});
afterEach(() => {
  delete app.__GOLEM_APP__;
});

test("dropped paths go to the daemon with file.add_path and become chips in the draft", async () => {
  const { fake, user } = setup();
  emit({ phase: "drop", paths: ["/Users/a/board.png", "/Users/a/notes.txt"] });
  await settle();
  expect(fake.raw.addFilePath.mock.calls.map(([path]) => path)).toEqual(["/Users/a/board.png", "/Users/a/notes.txt"]);
  expect(fake.raw.uploadFile).not.toHaveBeenCalled();
  expect(screen.getByText("board.png")).toBeTruthy();
  expect(screen.getByText("notes.txt")).toBeTruthy();
  await user.click(screen.getByRole("textbox", { name: "Message" }));
  await user.keyboard("see these{Enter}");
  await settle();
  expect(fake.raw.sendMessage).toHaveBeenCalledWith("a", "see these", { files: ["file_/Users/a/board.png", "file_/Users/a/notes.txt"] });
});

test("a refused path shows the daemon's reason, and the other files still go", async () => {
  const { fake } = setup();
  fake.raw.addFilePath.mockRejectedValueOnce(rpcError(-32602, "big.png is larger than 20 MB"));
  emit({ phase: "drop", paths: ["/Users/a/big.png", "/Users/a/small.png"] });
  await settle();
  expect(screen.getByText("big.png is larger than 20 MB")).toBeTruthy();
  expect(screen.getByText("small.png")).toBeTruthy();
  expect(fake.raw.addFilePath).toHaveBeenCalledTimes(2);
});

test("a daemon that is not on this Mac says so on the chip, and Retry asks again", async () => {
  const { fake, user } = setup();
  fake.raw.addFilePath.mockRejectedValueOnce(rpcError(-32022, "A file is added by its path only from this Mac."));
  emit({ phase: "drop", paths: ["/Users/a/a.png"] });
  await settle();
  expect(screen.getByText("A file is added by its path only from this Mac.")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Retry" }));
  await settle();
  expect(fake.raw.addFilePath).toHaveBeenCalledTimes(2);
  expect(screen.queryByText("A file is added by its path only from this Mac.")).toBeNull();
});

test("the composer is highlighted while a file is over the window, and not after it leaves", async () => {
  setup();
  const composer = document.querySelector("[data-composer]") as HTMLElement;
  emit({ phase: "enter" });
  const lit = /(^| )border-clay( |$)/;
  expect(composer.className).toMatch(lit);
  emit({ phase: "leave" });
  expect(composer.className).not.toMatch(lit);
  emit({ phase: "enter" });
  emit({ phase: "drop", paths: ["/Users/a/a.png"] });
  await settle();
  expect(composer.className).not.toMatch(lit);
});

test("outside the desktop app the event is ignored", async () => {
  delete app.__GOLEM_APP__;
  const { fake } = setup();
  emit({ phase: "drop", paths: ["/Users/a/a.png"] });
  await settle();
  expect(fake.raw.addFilePath).not.toHaveBeenCalled();
  expect(canDropPaths()).toBe(false);
  expect(canDropPaths({ version: "1", dropPaths: true })).toBe(true);
});

test("the event is read strictly: only absolute paths of a drop count", () => {
  expect(readDesktopDrop({ phase: "drop", paths: ["/a/b.png", "rel.png", 3, "C:\\x\\y.png"] })).toEqual({ phase: "drop", paths: ["/a/b.png", "C:\\x\\y.png"] });
  expect(readDesktopDrop({ phase: "drop", paths: ["rel.png"] })).toBeNull();
  expect(readDesktopDrop({ phase: "drop" })).toBeNull();
  expect(readDesktopDrop({ phase: "enter", count: 2 })).toEqual({ phase: "enter" });
  expect(readDesktopDrop("x")).toBeNull();
});

test("a composer that takes no files does not take a drop", () => {
  const target: DropTarget = { accepting: false, setDragging: vi.fn(), taken: vi.fn(), addPaths: vi.fn() };
  handleDesktopDrop({ phase: "enter" }, target);
  handleDesktopDrop({ phase: "drop", paths: ["/a.png"] }, target);
  expect(target.addPaths).not.toHaveBeenCalled();
  expect(target.setDragging).not.toHaveBeenCalledWith(true);
});
