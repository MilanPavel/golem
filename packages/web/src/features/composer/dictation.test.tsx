import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createPage } from "../../store/page.ts";
import { PageProvider } from "../../store/page-context.tsx";
import { fakeClient, fakeFrame } from "../../store/test-support.ts";
import { appShell, canDictate, DICTATION_EVENT, dictationHint, follow, readDictationEvent, speak } from "./dictation.ts";
import { SessionDock } from "./session-dock.tsx";

const app = globalThis as { __GOLEM_APP__?: unknown };
const box = () => screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
const mic = () => screen.getByRole("button", { name: "Dictate" });

function say(detail: unknown): void {
  act(() => {
    window.dispatchEvent(new CustomEvent(DICTATION_EVENT, { detail }));
  });
}

let go: ReturnType<typeof vi.fn<(address: string) => void>>;

function setup() {
  const fake = fakeClient();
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
  app.__GOLEM_APP__ = Object.freeze({ version: "1.0.0", dictation: true });
  go = vi.spyOn(appShell, "go").mockImplementation(() => undefined) as unknown as typeof go;
});
afterEach(() => {
  cleanup();
  delete app.__GOLEM_APP__;
  vi.restoreAllMocks();
});

test("a browser, or an app without the flag, has no microphone button", () => {
  delete app.__GOLEM_APP__;
  const { view } = setup();
  expect(screen.queryByRole("button", { name: "Dictate" })).toBeNull();
  view.unmount();
  app.__GOLEM_APP__ = Object.freeze({ version: "1.0.0", dictation: false });
  setup();
  expect(screen.queryByRole("button", { name: "Dictate" })).toBeNull();
  expect(canDictate({ dictation: true })).toBe(true);
  expect(canDictate(undefined)).toBe(false);
});

test("press starts and press again stops, and the button says which", async () => {
  const { user } = setup();
  expect(mic().getAttribute("aria-pressed")).toBe("false");
  await user.click(mic());
  expect(go).toHaveBeenLastCalledWith("golem-app://dictation?action=start");
  expect(mic().getAttribute("aria-pressed")).toBe("true");
  say({ kind: "listening" });
  expect(screen.getByText(/Listening/)).toBeTruthy();
  await user.click(mic());
  expect(go).toHaveBeenLastCalledWith("golem-app://dictation?action=stop");
  say({ kind: "final", text: "hello there" });
  expect(mic().getAttribute("aria-pressed")).toBe("false");
  expect(box().value).toBe("hello there");
  expect(screen.queryByText(/Listening/)).toBeNull();
});

test("partial words appear at the caret and the final words replace them", async () => {
  const { user } = setup();
  await user.click(box());
  await user.keyboard("Note:");
  await user.click(mic());
  say({ kind: "listening" });
  say({ kind: "partial", text: "buy" });
  expect(box().value).toBe("Note: buy");
  say({ kind: "partial", text: "buy milk" });
  expect(box().value).toBe("Note: buy milk");
  await user.click(mic());
  say({ kind: "final", text: "buy milk today" });
  expect(box().value).toBe("Note: buy milk today");
});

test("words typed after the dictated ones are kept, and the next words still land in place", async () => {
  const { user } = setup();
  await user.click(mic());
  say({ kind: "listening" });
  say({ kind: "partial", text: "one" });
  await user.click(box());
  await user.keyboard("{End} typed");
  expect(box().value).toBe("one typed");
  say({ kind: "partial", text: "one two" });
  expect(box().value).toBe("one two typed");
  say({ kind: "final", text: "one two" });
  expect(box().value).toBe("one two typed");
});

test("typing over the dictated words keeps the text and ends listening", async () => {
  const { user } = setup();
  await user.click(mic());
  say({ kind: "listening" });
  say({ kind: "partial", text: "hello" });
  await user.click(box());
  await user.keyboard("{Backspace}");
  expect(box().value).toBe("hell");
  say({ kind: "partial", text: "hello world" });
  expect(box().value).toBe("hell");
  expect(go).toHaveBeenLastCalledWith("golem-app://dictation?action=stop");
  expect(mic().getAttribute("aria-pressed")).toBe("false");
});

test("a refusal shows one calm line, the box stays usable, and the next press tries again", async () => {
  const { user } = setup();
  await user.click(mic());
  say({ kind: "error", reason: "denied" });
  const line = screen.getByRole("status");
  expect(line.textContent).toBe(dictationHint("denied"));
  expect(line.textContent).toContain("System Settings");
  expect(mic().getAttribute("aria-pressed")).toBe("false");
  expect((mic() as HTMLButtonElement).disabled).toBe(false);
  await user.click(box());
  await user.keyboard("still typing");
  expect(box().value).toBe("still typing");
  await user.click(mic());
  expect(go).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(dictationHint("denied"))).toBeNull();
  say({ kind: "error", reason: "unsupported" });
  expect(screen.getByRole("status").textContent).toBe(dictationHint("unsupported"));
});

test("the button has no axe violations, idle or listening", async () => {
  const { user, view } = setup();
  const noContrast = { rules: { "color-contrast": { enabled: false } } };
  expect((await axe.run(view.container, noContrast)).violations).toEqual([]);
  await user.click(mic());
  say({ kind: "listening" });
  expect((await axe.run(view.container, noContrast)).violations).toEqual([]);
});

test("events that are not words are ignored", () => {
  expect(readDictationEvent(null)).toBeNull();
  expect(readDictationEvent({ kind: "partial" })).toBeNull();
  expect(readDictationEvent({ kind: "error", reason: "odd" })).toEqual({ kind: "error", reason: "failed" });
  setup();
  say({ kind: "partial", text: "nobody asked" });
  expect(box().value).toBe("");
});

test("follow moves the words with an edit before them and lets go on an edit inside them", () => {
  const spoken = { start: 3, len: 4, draft: "ab hear!" };
  expect(follow(spoken, "xab hear!")).toEqual({ start: 4, len: 4, draft: "xab hear!" });
  expect(follow(spoken, "ab hear! more")).toEqual({ start: 3, len: 4, draft: "ab hear! more" });
  expect(follow(spoken, "ab hxar!")).toBeNull();
});

test("speak puts a space between a word and the words after it", () => {
  expect(speak("Note:", { start: 5, len: 0, draft: "Note:" }, "milk")).toMatchObject({ draft: "Note: milk", caret: 10 });
  expect(speak("Note: ", { start: 6, len: 0, draft: "Note: " }, "milk").draft).toBe("Note: milk");
  expect(speak("", { start: 0, len: 0, draft: "" }, "milk").draft).toBe("milk");
});
