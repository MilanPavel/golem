import { RpcError, SESSION_NOT_FOUND } from "@golem/client";
import { expect, test } from "vitest";
import { createSessions, RECENT_SESSIONS } from "./sessions.ts";
import { ev, fakeClient, fakeFrame } from "./test-support.ts";

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

test("events go to the store of their session, and unopened sessions are ignored", async () => {
  const fake = fakeClient();
  const sessions = createSessions(fake.client, fakeFrame());
  const a = sessions.open("a");
  const b = sessions.open("b");
  fake.emitEvent(ev("a", "session.updated", { title: "A" }));
  fake.emitEvent(ev("zzz", "session.updated", { title: "Z" }));
  expect(a.getSnapshot().title).toBe("A");
  expect(b.getSnapshot().title).toBeNull();
  expect(sessions.get("zzz")).toBeUndefined();
});

test("open attaches from the start, becomes ready, and is idempotent", async () => {
  const fake = fakeClient();
  const sessions = createSessions(fake.client, fakeFrame());
  const store = sessions.open("a");
  expect(store.getSnapshot().status).toBe("attaching");
  expect(sessions.open("a")).toBe(store);
  await tick();
  expect(fake.raw.attachSession).toHaveBeenCalledTimes(1);
  expect(fake.raw.attachSession).toHaveBeenCalledWith("a");
  expect(store.getSnapshot().status).toBe("ready");
});

test("SESSION_NOT_FOUND makes the session gone", async () => {
  const fake = fakeClient();
  fake.raw.attachSession.mockRejectedValueOnce(new RpcError(SESSION_NOT_FOUND, "no such session"));
  const sessions = createSessions(fake.client, fakeFrame());
  const store = sessions.open("a");
  await tick();
  expect(store.getSnapshot().status).toBe("gone");
});

test("another attach failure leaves the session attaching", async () => {
  const fake = fakeClient();
  fake.raw.attachSession.mockRejectedValueOnce(new Error("not connected"));
  const sessions = createSessions(fake.client, fakeFrame());
  const store = sessions.open("a");
  await tick();
  expect(store.getSnapshot().status).toBe("attaching");
});

test("close keeps the store attached, and open reuses it without a new attach", async () => {
  const fake = fakeClient();
  const sessions = createSessions(fake.client, fakeFrame());
  const store = sessions.open("a");
  await tick();
  sessions.close("a");
  await tick();
  expect(fake.raw.detachSession).not.toHaveBeenCalled();
  fake.emitEvent(ev("a", "session.updated", { title: "while closed" }));
  expect(sessions.open("a")).toBe(store);
  await tick();
  expect(fake.raw.attachSession).toHaveBeenCalledTimes(1);
  expect(store.getSnapshot().status).toBe("ready");
  expect(store.getSnapshot().title).toBe("while closed");
});

test("the 9th chat drops the least recently opened one, which is detached and disposed", async () => {
  const fake = fakeClient();
  fake.raw.detachSession.mockRejectedValue(new Error("gone"));
  const frame = fakeFrame();
  const sessions = createSessions(fake.client, frame);
  const first = sessions.open("c0");
  fake.emitEvent(ev("c0", "message.started", { message_id: "m", role: "assistant" }));
  fake.emitEvent(ev("c0", "message.delta", { message_id: "m", text: "x" }));
  expect(frame.pending()).toBe(1);
  sessions.close("c0");
  for (let i = 1; i < RECENT_SESSIONS; i++) {
    sessions.open(`c${i}`);
    sessions.close(`c${i}`);
  }
  expect(fake.raw.detachSession).not.toHaveBeenCalled();
  sessions.open("c0"); // c1 is now the least recently opened
  sessions.close("c0");
  sessions.open("new");
  await tick();
  expect(fake.raw.detachSession).toHaveBeenCalledTimes(1);
  expect(fake.raw.detachSession).toHaveBeenCalledWith("c1");
  expect(sessions.get("c1")).toBeUndefined();
  expect(sessions.get("c0")).toBe(first);
  expect(frame.pending()).toBe(1);
  sessions.stop();
  expect(frame.pending()).toBe(0);
});

test("a chat still open is not evicted", async () => {
  const fake = fakeClient();
  const sessions = createSessions(fake.client, fakeFrame());
  for (let i = 0; i < RECENT_SESSIONS + 1; i++) {
    sessions.open(`c${i}`);
  }
  expect(fake.raw.detachSession).not.toHaveBeenCalled();
  sessions.close("c0");
  expect(sessions.get("c0")).toBeUndefined();
  expect(fake.raw.detachSession).toHaveBeenCalledWith("c0");
});

test("a session deleted on the Mac drops its store when closed", async () => {
  const fake = fakeClient();
  fake.raw.attachSession.mockRejectedValueOnce(new RpcError(SESSION_NOT_FOUND, "no such session"));
  const sessions = createSessions(fake.client, fakeFrame());
  const store = sessions.open("a");
  await tick();
  expect(store.getSnapshot().status).toBe("gone");
  sessions.close("a");
  expect(sessions.get("a")).toBeUndefined();
  expect(sessions.open("a")).not.toBe(store);
});

test("a closed chat found gone is dropped at once", async () => {
  const fake = fakeClient();
  let reject: (e: unknown) => void = () => undefined;
  fake.raw.attachSession.mockReturnValueOnce(new Promise((_, r) => (reject = r)));
  const sessions = createSessions(fake.client, fakeFrame());
  sessions.open("a");
  sessions.close("a");
  reject(new RpcError(SESSION_NOT_FOUND, "no such session"));
  await tick();
  expect(sessions.get("a")).toBeUndefined();
});

test("stop disposes every kept store", () => {
  const fake = fakeClient();
  const frame = fakeFrame();
  const sessions = createSessions(fake.client, frame);
  sessions.open("a");
  sessions.close("a");
  fake.emitEvent(ev("a", "message.started", { message_id: "m", role: "assistant" }));
  fake.emitEvent(ev("a", "message.delta", { message_id: "m", text: "x" }));
  sessions.stop();
  expect(frame.pending()).toBe(0);
  expect(sessions.get("a")).toBeUndefined();
});

test("stop drops the client listener", () => {
  const fake = fakeClient();
  const sessions = createSessions(fake.client, fakeFrame());
  expect(fake.eventListeners()).toBe(1);
  sessions.stop();
  expect(fake.eventListeners()).toBe(0);
});
