import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createPage } from "../../store/page.ts";
import { PageProvider } from "../../store/page-context.tsx";
import { ev, fakeClient, fakeFrame } from "../../store/test-support.ts";
import { Transcript } from "../chat/transcript.tsx";
import { diffModeStore } from "../diff/diff-mode.ts";
import { DockedApproval } from "./docked-approval.tsx";

const wait = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 5)));

function setup() {
  const fake = fakeClient();
  const doc = new EventTarget() as unknown as Document;
  (doc as { visibilityState: string }).visibilityState = "visible";
  const page = createPage(fake.client, { frame: fakeFrame(), doc });
  page.start();
  render(
    <PageProvider page={page}>
      <Transcript id="s1" />
      <div data-testid="dock">
        <DockedApproval sessionId="s1" />
      </div>
    </PageProvider>,
  );
  const send = (type: Parameters<typeof ev>[1], data: Record<string, unknown>) => {
    act(() => {
      fake.emitEvent(ev("s1", type, data));
    });
  };
  return { fake, page, send };
}

function ask(send: ReturnType<typeof setup>["send"]) {
  send("run.started", {});
  send("message.started", { message_id: "m1", role: "assistant" });
  send("message.completed", { message_id: "m1", role: "assistant", text: "Editing." });
  send("tool.requested", { call_id: "c1", message_id: "m1", name: "edit_file", args: { path: "src/a.ts" } });
  send("approval.needed", {
    call_id: "c1",
    name: "edit_file",
    args: { path: "src/a.ts" },
    source: "built-in default",
    subject: "src/a.ts",
    diff: "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-a\n+b\n",
  });
}

beforeEach(() => {
  diffModeStore.set("unified");
});
afterEach(() => {
  history.replaceState(null, "", "/");
});

test("an approval docks as a bar, not in the transcript, and Allow once answers the call", async () => {
  const { fake, send } = setup();
  await wait();
  ask(send);
  const bar = screen.getByRole("group", { name: "Approval" });
  expect(bar.id).toBe("approval-c1");
  expect(screen.getByTestId("dock").contains(bar)).toBe(true);
  expect(screen.getAllByRole("group", { name: "Approval" })).toHaveLength(1);
  expect(document.querySelector("article")?.contains(bar)).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: /^Allow once/ }));
  await wait();
  expect(fake.raw.respondApproval).toHaveBeenCalledWith("s1", "c1", "allow");
});

test("an answer from elsewhere takes the bar away, clears waiting, and leaves a chip", async () => {
  const { send } = setup();
  await wait();
  ask(send);
  expect(document.body.textContent).toContain("waiting for you");
  send("approval.resolved", { call_id: "c1", name: "edit_file", decision: "allow_session", subject: "src/a.ts" });
  expect(screen.queryByRole("group", { name: "Approval" })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Allow once/ })).toBeNull();
  expect(document.body.textContent).not.toContain("waiting for you");
  fireEvent.click(screen.getByRole("button", { name: /1 approval/ }));
  expect(document.querySelector("[data-approval-chip]")?.textContent).toBe("✓edit_file · this chat");
});

test("a question answered in the terminal reads so, muted, and never denied", async () => {
  const { send } = setup();
  await wait();
  ask(send);
  send("approval.resolved", { call_id: "c1", name: "edit_file", decision: "deny", answered_in: "terminal" });
  send("tool.failed", { call_id: "c1", message: "the user denied this tool call" });
  fireEvent.click(screen.getByRole("button", { name: /1 failed/ }));
  const line = document.querySelector("[data-tool-status=failed]");
  expect(line?.textContent).toContain("Answered in the terminal");
  expect(line?.textContent).not.toMatch(/denied/i);
  const chip = line?.querySelector("[data-approval-chip=elsewhere]");
  expect(chip?.textContent).toBe("–edit_file · answered in the terminal");
  expect(chip?.className).toContain("text-muted");
  expect(chip?.getAttribute("title")).toBe("Answered in the terminal");
});

test("a denied call reads denied on the tool line, with a denied chip", async () => {
  const { send } = setup();
  await wait();
  ask(send);
  send("approval.resolved", { call_id: "c1", name: "edit_file", decision: "deny" });
  send("tool.failed", { call_id: "c1", message: "the user denied this tool call" });
  // The line folds again once the approval is answered: a failed step does not hold it open.
  fireEvent.click(screen.getByRole("button", { name: /1 failed/ }));
  const line = document.querySelector("[data-tool-status=failed]");
  expect(line?.textContent).toContain("✗ denied");
  expect(line?.textContent).not.toContain("the user denied");
  expect(line?.querySelector("[data-approval-chip=deny]")?.textContent).toBe("✗edit_file · denied");
});

test("a key answers the call, and a failed send shows its error", async () => {
  const { fake, send } = setup();
  await wait();
  fake.raw.respondApproval.mockRejectedValueOnce(new Error("no such call"));
  ask(send);
  fireEvent.keyDown(document.body, { key: "d" });
  await wait();
  expect(fake.raw.respondApproval).toHaveBeenCalledWith("s1", "c1", "deny");
  expect(screen.getByRole("alert").textContent).toBe("no such call");
});

const edit = (text: string) => fireEvent.change(screen.getByRole("textbox"), { target: { value: text } });

test("E opens the editor; an edited allow goes out with the new arguments", async () => {
  const { fake, send } = setup();
  await wait();
  ask(send);
  fireEvent.keyDown(document.body, { key: "e" });
  expect(document.activeElement).toBe(screen.getByRole("textbox"));
  edit('{"path": "src/b.ts"}');
  fireEvent.click(screen.getByRole("button", { name: /^Allow once/ }));
  await wait();
  expect(fake.raw.respondApproval).toHaveBeenCalledWith("s1", "c1", "allow", { path: "src/b.ts" });
});

test("unchanged arguments send no args", async () => {
  const { fake, send } = setup();
  await wait();
  ask(send);
  fireEvent.click(screen.getByRole("button", { name: /^Edit args/ }));
  fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter", metaKey: true });
  await wait();
  expect(fake.raw.respondApproval).toHaveBeenCalledTimes(1);
  expect(fake.raw.respondApproval.mock.calls[0]).toEqual(["s1", "c1", "allow"]);
});

test("while editing, Enter, S, W, and D on the page answer nothing", async () => {
  const { fake, send } = setup();
  await wait();
  ask(send);
  fireEvent.keyDown(document.body, { key: "e" });
  for (const key of ["Enter", "s", "w", "d"]) fireEvent.keyDown(document.body, { key });
  await wait();
  expect(fake.raw.respondApproval).not.toHaveBeenCalled();
  fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
  fireEvent.keyDown(document.body, { key: "d" });
  await wait();
  expect(fake.raw.respondApproval).toHaveBeenCalledWith("s1", "c1", "deny");
});

test("an answer from elsewhere closes the editor", async () => {
  const { send } = setup();
  await wait();
  ask(send);
  fireEvent.keyDown(document.body, { key: "e" });
  send("approval.resolved", { call_id: "c1", name: "edit_file", decision: "allow", subject: "src/a.ts" });
  expect(screen.queryByRole("textbox")).toBeNull();
});

test("S answers for this chat", async () => {
  const { fake, send } = setup();
  await wait();
  ask(send);
  fireEvent.keyDown(document.body, { key: "s" });
  await wait();
  expect(fake.raw.respondApproval).toHaveBeenCalledWith("s1", "c1", "allow_session");
});

test("W answers always, and Enter answers once", async () => {
  const { fake, send } = setup();
  await wait();
  ask(send);
  fireEvent.keyDown(document.body, { key: "w" });
  await wait();
  expect(fake.raw.respondApproval).toHaveBeenCalledWith("s1", "c1", "allow_always");
});

test("Enter on the page allows once", async () => {
  const { fake, send } = setup();
  await wait();
  ask(send);
  fireEvent.keyDown(document.body, { key: "Enter" });
  await wait();
  expect(fake.raw.respondApproval).toHaveBeenCalledWith("s1", "c1", "allow");
});

test("the diff of an edit is open in the bar from the start", async () => {
  const { send } = setup();
  await wait();
  ask(send);
  expect(screen.getByRole("table", { name: "Change to src/a.ts" })).toBeTruthy();
});
