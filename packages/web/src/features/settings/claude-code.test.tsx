import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, expect, test } from "vitest";
import { App } from "../../app.tsx";
import { createPage } from "../../store/page.ts";
import { PageProvider } from "../../store/page-context.tsx";
import { fakeClient, fakeFrame } from "../../store/test-support.ts";
import { settingsContextStore } from "./index.ts";
import { searchSettings } from "./settings-search.ts";

type Raw = ReturnType<typeof fakeClient>["raw"];

function mount(setup: (raw: Raw) => void = () => {}) {
  history.replaceState(null, "", "/settings/claude-code");
  const fake = fakeClient();
  fake.raw.status.mockResolvedValue({ version: "0.5.0" });
  setup(fake.raw);
  const page = createPage(fake.client, { frame: fakeFrame() });
  page.start();
  fake.setState({ status: "connected" });
  const view = render(
    <PageProvider page={page}>
      <App />
    </PageProvider>,
  );
  return { fake, view, user: userEvent.setup() };
}

afterEach(() => {
  settingsContextStore.set(null);
  history.replaceState(null, "", "/");
});

test("the page shows the folder, the session count and each row's state", async () => {
  mount();
  expect(await screen.findByText("Found")).toBeTruthy();
  expect(screen.getByText(/128 sessions/).textContent).toContain("~/.claude");
  expect(screen.getByRole("switch", { name: "Show in Sessions" }).getAttribute("aria-checked")).toBe("true");
  expect(screen.getByRole("switch", { name: "Answer its questions in golem" }).getAttribute("aria-checked")).toBe("false");
  expect(screen.getByRole("radiogroup", { name: "If nobody answers in golem" }).querySelector("[aria-checked=true]")?.textContent).toBe("30 s");
  expect(screen.getByRole("radiogroup", { name: "Continue in" }).querySelector("[aria-checked=true]")?.textContent).toBe("Claude Code");
  expect(screen.getByText(/Nothing from a transcript goes to your iPhone/)).toBeTruthy();
});

test("the switches write their key", async () => {
  const { fake, user } = mount();
  await user.click(await screen.findByRole("switch", { name: "Show in Sessions" }));
  await waitFor(() => expect(fake.raw.setClaudeSettings).toHaveBeenCalledWith({ show_sessions: false }));
  await user.click(screen.getByRole("switch", { name: "Answer its questions in golem" }));
  await waitFor(() => expect(fake.raw.setClaudeSettings).toHaveBeenCalledWith({ answer_questions: true }));
  await user.click(screen.getByRole("switch", { name: "Send its questions to the iPhone" }));
  await waitFor(() => expect(fake.raw.setClaudeSettings).toHaveBeenCalledWith({ send_to_phone: true }));
});

test("the wait and Continue in write wait_seconds and continue_in; Never is 0", async () => {
  const { fake, user } = mount();
  await user.click(await screen.findByRole("radio", { name: "2 min" }));
  await waitFor(() => expect(fake.raw.setClaudeSettings).toHaveBeenCalledWith({ wait_seconds: 120 }));
  await user.click(screen.getByRole("radio", { name: "Never" }));
  await waitFor(() => expect(fake.raw.setClaudeSettings).toHaveBeenCalledWith({ wait_seconds: 0 }));
  await user.click(screen.getByRole("radio", { name: "golem" }));
  await waitFor(() => expect(fake.raw.setClaudeSettings).toHaveBeenCalledWith({ continue_in: "golem" }));
});

test("Turn on installs the hooks, then On and Remove take them out", async () => {
  const { fake, user } = mount();
  await user.click(await screen.findByRole("button", { name: "Turn on hooks" }));
  await waitFor(() => expect(fake.raw.claudeHooksInstall).toHaveBeenCalledTimes(1));
  fake.raw.claudeHooksStatus.mockResolvedValue({ found: true, installed: true, session_count: 128 });
  await user.click(screen.getByRole("switch", { name: "Show in Sessions" }));
  await user.click(await screen.findByRole("button", { name: "Remove hooks" }));
  await waitFor(() => expect(fake.raw.claudeHooksRemove).toHaveBeenCalledTimes(1));
});

test("not found says where golem looks and a folder is saved as config_dir", async () => {
  const { fake, user } = mount((raw) => raw.claudeHooksStatus.mockResolvedValue({ found: false, installed: false }));
  expect(await screen.findByText("Not found")).toBeTruthy();
  expect(screen.getByText("CLAUDE_CONFIG_DIR")).toBeTruthy();
  await user.type(screen.getByRole("textbox", { name: "Claude Code folder" }), "/Users/me/.claude-work");
  await user.click(screen.getByRole("button", { name: "Use this folder" }));
  await waitFor(() => expect(fake.raw.setClaudeSettings).toHaveBeenCalledWith({ config_dir: "/Users/me/.claude-work" }));
});

test("the Found line shows the folder golem reads and says when it comes from CLAUDE_CONFIG_DIR", async () => {
  mount((raw) =>
    raw.claudeHooksStatus.mockResolvedValue({ found: true, installed: false, missing: [], session_count: 3, settings_path: "/Users/me/.claude-personal/settings.json", cli_found: true }),
  );
  expect(await screen.findByText("Found")).toBeTruthy();
  const line = screen.getByText(/3 sessions/).textContent ?? "";
  expect(line).toContain("~/.claude-personal");
  expect(line).toContain("from CLAUDE_CONFIG_DIR");
  expect(line).not.toContain("128");
});

test("Change… opens the field prefilled; Save sets config_dir, empty clears it, Cancel closes it", async () => {
  const { fake, user } = mount();
  await user.click(await screen.findByRole("button", { name: "Change…" }));
  const field = screen.getByRole("textbox", { name: "Claude Code folder" }) as HTMLInputElement;
  expect(field.value).toBe("~/.claude");
  await user.clear(field);
  await user.type(field, "/Users/me/.claude-work");
  await user.click(screen.getByRole("button", { name: "Use this folder" }));
  await waitFor(() => expect(fake.raw.setClaudeSettings).toHaveBeenCalledWith({ config_dir: "/Users/me/.claude-work" }));
  expect(screen.queryByRole("textbox", { name: "Claude Code folder" })).toBeNull();

  await user.click(await screen.findByRole("button", { name: "Change…" }));
  await user.clear(screen.getByRole("textbox", { name: "Claude Code folder" }));
  await user.click(screen.getByRole("button", { name: "Use this folder" }));
  await waitFor(() => expect(fake.raw.setClaudeSettings).toHaveBeenLastCalledWith({ config_dir: null }));

  await user.click(await screen.findByRole("button", { name: "Change…" }));
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("textbox", { name: "Claude Code folder" })).toBeNull();
  expect(screen.getByText(/Hooks are per folder/)).toBeTruthy();
});

test("a daemon that is not ready shows the defaults and a quiet note", async () => {
  const { RpcError } = await import("@golem/client");
  mount((raw) => {
    raw.getClaudeSettings.mockRejectedValue(new RpcError(-32030, "not ready"));
    raw.claudeHooksStatus.mockRejectedValue(new RpcError(-32030, "not ready"));
  });
  expect((await screen.findByRole("status")).textContent).toContain("defaults");
  expect(screen.getByRole("switch", { name: "Show in Sessions" }).getAttribute("aria-checked")).toBe("true");
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a failed save shows its message", async () => {
  const { user } = mount((raw) => raw.setClaudeSettings.mockRejectedValue(new Error("disk full")));
  await user.click(await screen.findByRole("switch", { name: "Show in Sessions" }));
  expect((await screen.findByRole("alert")).textContent).toContain("disk full");
});

test("settings search finds hooks", () => {
  expect(searchSettings("hooks").map((match) => match.section.id)).toEqual(["claude-code"]);
});

test("the page has no accessibility violations", async () => {
  const { view } = mount();
  await screen.findByText("Found");
  const result = await axe.run(view.container);
  expect(result.violations).toEqual([]);
});
