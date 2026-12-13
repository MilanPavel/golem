import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { App } from "../../app.tsx";
import { createPage } from "../../store/page.ts";
import { PageProvider } from "../../store/page-context.tsx";
import { ev, fakeClient, fakeFrame, rpcError, summary } from "../../store/test-support.ts";

vi.mock("../../store/picture.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../store/picture.ts")>()),
  preparePicture: vi.fn(async (file: File) => ({ bytes: new Uint8Array([1, 2, 3]), name: file.name, width: 1568, height: 1176, preview: null })),
}));

const wait = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 5)));

async function open(options: { live?: "ended" | "idle"; lastVia?: "claude-code" | "golem" | null; continueIn?: "claude-code" | "golem" } = {}) {
  history.replaceState(null, "", "/s/a");
  const fake = fakeClient();
  if (options.continueIn !== undefined) {
    fake.raw.getClaudeSettings.mockResolvedValue({ show_sessions: true, config_dir: null, answer_questions: false, send_to_phone: false, continue_in: options.continueIn, wait_seconds: 30 });
  }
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
  act(() => {
    fake.emitSummary({
      ...summary("a", "2026-11-01T11:59:00Z", "/Users/you/repos/golem"),
      title: "Fix it",
      origin: "claude-code",
      external: {
        tool: "claude-code",
        source_id: "s1",
        transcript_path: "/x.jsonl",
        cwd: "/Users/you/repos/golem",
        live: options.live ?? "ended",
        read_only: true,
        last_via: options.lastVia ?? null,
      },
    });
  });
  await wait();
  act(() => {
    fake.emitEvent(ev("a", "session.created", { cwd: "/Users/you/repos/golem", model_profile: "claude-code", model_name: "claude-sonnet-5-5" }));
  });
  await wait();
  return fake;
}

const via = (name: "Claude Code" | "golem") => screen.getByRole("radio", { name });

beforeEach(() => localStorage.clear());

test("the switch starts on Settings › Continue in when the session has no last choice", async () => {
  await open({ continueIn: "golem" });
  await waitFor(() => expect(via("golem").getAttribute("aria-checked")).toBe("true"));
  expect(screen.getByRole("textbox", { name: "Message golem" })).toBeTruthy();
});

test("the switch starts on the session's last choice, over the setting", async () => {
  await open({ continueIn: "golem", lastVia: "claude-code" });
  await wait();
  expect(via("Claude Code").getAttribute("aria-checked")).toBe("true");
  const box = screen.getByRole("textbox", { name: "Message Claude Code" });
  expect(box.getAttribute("aria-placeholder")).toBe("Message Claude Code");
  expect(screen.getByText("claude -p --resume")).toBeTruthy();
  expect(screen.getByText("claude-sonnet-5-5")).toBeTruthy();
});

test("a Claude Code send continues the same session", async () => {
  const user = userEvent.setup();
  const fake = await open();
  await user.type(screen.getByRole("textbox", { name: "Message Claude Code" }), "run the tests{Enter}");
  await waitFor(() => expect(fake.raw.continueClaude).toHaveBeenCalledWith("a", "run the tests", "claude-code", undefined));
});

test("a golem send copies the session into a new chat and opens it", async () => {
  const user = userEvent.setup();
  const fake = await open();
  fake.raw.continueClaude.mockResolvedValueOnce({ session_id: "g1" } as never);
  await user.click(via("golem"));
  expect(screen.getByRole("textbox", { name: "Message golem" })).toBeTruthy();
  await user.type(screen.getByRole("textbox", { name: "Message golem" }), "go on{Enter}");
  await waitFor(() => expect(fake.raw.continueClaude).toHaveBeenCalledWith("a", "go on", "golem", null));
  await waitFor(() => expect(location.pathname).toBe("/s/g1"));
});

test("a golem send takes a picture and sends it with the text", async () => {
  const user = userEvent.setup();
  const fake = await open();
  fake.raw.continueClaude.mockResolvedValueOnce({ session_id: "g1" } as never);
  await user.click(via("golem"));
  await user.upload(screen.getByLabelText("Choose pictures"), new File(["x"], "board.png", { type: "image/png" }));
  await wait();
  expect(screen.getByText("board.png")).toBeTruthy();
  await user.type(screen.getByRole("textbox", { name: "Message golem" }), "what is this?{Enter}");
  await waitFor(() => expect(fake.raw.continueClaude).toHaveBeenCalledWith("a", "what is this?", "golem", null, ["file_board.png"]));
  await waitFor(() => expect(location.pathname).toBe("/s/g1"));
});

test("the Claude Code side takes text only, so it has no picture button", async () => {
  const user = userEvent.setup();
  await open();
  expect(screen.queryByRole("button", { name: "Add to your message" })).toBeNull();
  await user.click(via("golem"));
  expect(screen.getByRole("button", { name: "Add to your message" })).toBeTruthy();
});

test("a refusal shows the daemon's message", async () => {
  const user = userEvent.setup();
  const fake = await open();
  fake.raw.continueClaude.mockRejectedValueOnce(
    rpcError(-32001, "This session is open in a terminal. Continue there, or copy it to a golem chat.", { reason: "open_in_terminal" }),
  );
  await user.type(screen.getByRole("textbox", { name: "Message Claude Code" }), "hi{Enter}");
  expect((await screen.findByRole("alert")).textContent).toBe("This session is open in a terminal. Continue there, or copy it to a golem chat.");
});

test("a session open in a terminal keeps the read-only box, with no switch", async () => {
  await open({ live: "idle" });
  expect(screen.getByRole("region", { name: "Open in a terminal" })).toBeTruthy();
  expect(screen.queryByRole("radiogroup", { name: "Continue in" })).toBeNull();
  expect(within(screen.getByRole("region", { name: "Open in a terminal" })).getByRole("button", { name: "Copy to a golem chat" })).toBeTruthy();
});

test("Copy to a golem chat sends an empty golem continue and opens the new chat", async () => {
  const user = userEvent.setup();
  const fake = await open({ live: "idle" });
  fake.raw.continueClaude.mockResolvedValueOnce({ session_id: "g2" } as never);
  await user.click(screen.getByRole("button", { name: "Copy to a golem chat" }));
  await waitFor(() => expect(fake.raw.continueClaude).toHaveBeenCalledWith("a", "", "golem", undefined));
  await waitFor(() => expect(location.pathname).toBe("/s/g2"));
});
