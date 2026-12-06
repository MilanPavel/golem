import { act, render, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { App } from "../../app.tsx";
import type { ModelListResult } from "../../store/models.ts";
import { createPage } from "../../store/page.ts";
import { PageProvider } from "../../store/page-context.tsx";
import type { SessionSummary } from "../../store/session-list.ts";
import { fakeClient, fakeFrame, summary } from "../../store/test-support.ts";

/** What the daemon lists while a Keychain read waits or fails: the hosted key is not seen, so its models are not listed. */
const KEY_UNREAD: ModelListResult = {
  default: "anthropic/claude-sonnet-4-5",
  models: [],
  providers: [{ provider: "anthropic", status: "needs_key" }],
  setup: { ollama_installed: false, ollama_running: false },
};

const NEW_USER: ModelListResult = { ...KEY_UNREAD, default: null };

const wait = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));

const CLAUDE_SESSION = {
  ...summary("c", "2026-11-01T11:00:00Z"),
  origin: "claude-code",
  external: { tool: "claude-code", source_id: "x", transcript_path: "/x.jsonl", live: false },
} as unknown as SessionSummary;

async function open(listing: ModelListResult, withSession = false, claudeSession = false, sessionsHeld?: Promise<undefined>) {
  history.replaceState(null, "", "/");
  const fake = fakeClient();
  fake.raw.listModels.mockResolvedValue(listing);
  if (sessionsHeld !== undefined) fake.raw.watchSessions.mockImplementation(() => sessionsHeld);
  const doc = new EventTarget() as unknown as Document;
  (doc as { visibilityState: string }).visibilityState = "visible";
  const page = createPage(fake.client, { frame: fakeFrame(), doc });
  page.start();
  fake.setState({ status: "connected" });
  render(
    <PageProvider page={page}>
      <App />
    </PageProvider>,
  );
  if (withSession) act(() => fake.emitSummary(summary("a", "2026-11-01T11:59:00Z")));
  if (claudeSession) act(() => fake.emitSummary(CLAUDE_SESSION));
  await wait();
  return fake;
}

afterEach(() => history.replaceState(null, "", "/"));

test("a set-up user whose key could not be read stays where they are", async () => {
  const fake = await open(KEY_UNREAD);
  await waitFor(() => expect(fake.raw.listModels).toHaveBeenCalled());
  await wait();
  expect(location.pathname).not.toBe("/welcome");
});

test("no default and no sessions is a new user: the welcome steps open", async () => {
  await open(NEW_USER);
  await waitFor(() => expect(location.pathname).toBe("/welcome"));
});

test("sessions without a default is not a new user", async () => {
  await open(NEW_USER, true);
  await wait();
  expect(location.pathname).not.toBe("/welcome");
});

test("a fresh home with only mirrored Claude Code sessions is still a new user", async () => {
  await open(NEW_USER, false, true);
  await waitFor(() => expect(location.pathname).toBe("/welcome"));
});

test("the start waits for the session list: a set-up user's sessions may be on their way", async () => {
  let arrive: () => void = () => undefined;
  const held = new Promise<undefined>((resolve) => {
    arrive = () => resolve(undefined);
  });
  const fake = await open(NEW_USER, false, false, held);
  await waitFor(() => expect(fake.raw.listModels).toHaveBeenCalled());
  await wait();
  expect(location.pathname).not.toBe("/welcome");
  act(() => fake.emitSummary(summary("a", "2026-11-01T11:59:00Z")));
  arrive();
  await wait();
  expect(location.pathname).not.toBe("/welcome");
});
