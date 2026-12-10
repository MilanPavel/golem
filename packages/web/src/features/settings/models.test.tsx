import { focusManager } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../app.tsx";
import type { AuthListResult } from "../../store/keys.ts";
import { createPage } from "../../store/page.ts";
import { PageProvider } from "../../store/page-context.tsx";
import { fakeClient, fakeFrame } from "../../store/test-support.ts";
import { closePalette } from "../palette/index.ts";
import { HF_FILES, HF_RESULTS, LIBRARY_RESULTS, OLLAMA_VALUES, OMLX_MODELS, SAMPLE_LISTING, TWO_KEYS, omlxEngines } from "./models/models-sample.ts";
import { closeModelDialog } from "../models/index.ts";
import { settingsContextStore } from "./index.ts";

const KEYS: AuthListResult = { providers: TWO_KEYS };
const WITH_GOOGLE: AuthListResult = { providers: [...TWO_KEYS, { provider: "google", takes_key: true, needs_key: true, source: "keychain", env_var: "GOOGLE_API_KEY" }] };

function mount(path = "/settings/models", keys: AuthListResult = KEYS, ollama = OLLAMA_VALUES, listing = SAMPLE_LISTING) {
  history.replaceState(null, "", path);
  const fake = fakeClient();
  fake.raw.listKeys.mockResolvedValue(keys);
  fake.raw.listModels.mockResolvedValue(listing);
  fake.raw.getOllamaSettings.mockResolvedValue(ollama);
  fake.raw.status.mockResolvedValue({ version: "0.5.0" });
  const page = createPage(fake.client, { frame: fakeFrame() });
  page.start();
  fake.setState({ status: "connected" });
  render(
    <PageProvider page={page}>
      <App />
    </PageProvider>,
  );
  return { fake, page, user: userEvent.setup() };
}

const providers = async () => within(await screen.findByRole("group", { name: "Providers" }));

beforeEach(() => {
  localStorage.clear();
  settingsContextStore.set(null);
});
afterEach(() => {
  closePalette();
  settingsContextStore.set(null);
  history.replaceState(null, "", "/");
  localStorage.clear();
  vi.restoreAllMocks();
});

test("the list has All starred models, then On this Mac, Hosted and Not set up", async () => {
  mount();
  const list = await providers();
  const headings = list.getAllByRole("heading").map((heading) => heading.textContent);
  expect(headings).toEqual(["On this Mac", "Hosted", "Not set up · 4"]);
  const names = list.getAllByRole("button").map((button) => button.getAttribute("aria-label"));
  expect(names).toEqual([
    "All starred models, 5",
    "Ollama, 2 of 4 starred",
    "OpenAI, 1 of 3 starred",
    "Anthropic, 2 of 3 starred",
    "DeepSeek, set up",
    "Google, set up",
    "Moonshot, set up",
    "xAI, set up",
  ]);
});

test("a key that shows up when the tab is seen again moves its provider from Not set up to Hosted", async () => {
  const { fake } = mount();
  const list = await providers();
  expect(within(list.getByRole("heading", { name: "Not set up · 4" }).nextElementSibling as HTMLElement).getByRole("button", { name: "Google, set up" })).toBeTruthy();
  fake.raw.listKeys.mockResolvedValue(WITH_GOOGLE);
  act(() => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  await waitFor(() => expect(list.getByRole("heading", { name: "Not set up · 3" })).toBeTruthy());
  const hosted = list.getByRole("heading", { name: "Hosted" }).nextElementSibling as HTMLElement;
  expect(within(hosted).getByRole("button", { name: /^Google/ })).toBeTruthy();
});

test("the model list is read again when the tab is seen again", async () => {
  const { fake } = mount();
  await providers();
  const before = fake.raw.listModels.mock.calls.length;
  act(() => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  await waitFor(() => expect(fake.raw.listModels.mock.calls.length).toBeGreaterThan(before));
});

test("All starred models lists only the starred ones, with the count of the model menu", async () => {
  mount();
  expect(await screen.findByText("What the composer's model menu lists: 5 of 10 models.")).toBeTruthy();
  const table = screen.getByRole("table", { name: "All starred models" });
  const rows = within(table).getAllByRole("row").slice(1);
  expect(rows).toHaveLength(5);
  expect(within(table).queryByText("claude-opus")).toBeNull();
  const first = rows[0] as HTMLElement;
  expect(within(first).getByText("DEFAULT")).toBeTruthy();
  expect(within(first).getByText("free")).toBeTruthy();
  const sonnet = rows.find((row) => within(row).queryByText("claude-sonnet") !== null) as HTMLElement;
  expect(within(sonnet).getByText("$3 / $15")).toBeTruthy();
  expect(within(sonnet).getByText("Anthropic")).toBeTruthy();
});

test("the star sends model.star, and a starred model asks to be unstarred", async () => {
  const { fake, user } = mount();
  await user.click(await screen.findByRole("button", { name: "Anthropic, 2 of 3 starred" }));
  const table = await screen.findByRole("table", { name: "Anthropic models" });
  await user.click(screen.getByRole("button", { name: "Show all 3" }));
  const opus = within(table).getByRole("button", { name: "Show Claude Opus in the model menu" });
  expect(opus.getAttribute("aria-pressed")).toBe("false");
  await user.click(opus);
  await waitFor(() => expect(fake.raw.starModel).toHaveBeenCalledWith("anthropic/claude-opus", true));
  await user.click(within(table).getByRole("button", { name: "Show Claude Haiku in the model menu" }));
  await waitFor(() => expect(fake.raw.starModel).toHaveBeenCalledWith("anthropic/claude-haiku", false));
});

test("a hosted provider lists its starred models, and Show all lists the rest", async () => {
  const { fake, user } = mount();
  await user.click(await screen.findByRole("button", { name: "Anthropic, 2 of 3 starred" }));
  const table = await screen.findByRole("table", { name: "Anthropic models" });
  expect(screen.getByText("2 of 3 starred")).toBeTruthy();
  expect(within(table).getAllByRole("row").slice(1)).toHaveLength(2);
  expect(within(table).queryByText("claude-opus")).toBeNull();
  const toggle = screen.getByRole("button", { name: "Show all 3" });
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  await user.click(toggle);
  expect(within(table).getAllByRole("row").slice(1)).toHaveLength(3);
  await user.click(screen.getByRole("button", { name: "Show starred only" }));
  expect(within(table).getAllByRole("row").slice(1)).toHaveLength(2);
  // An unstarred row stays until another provider is picked.
  await user.click(within(table).getByRole("button", { name: "Show Claude Haiku in the model menu" }));
  await waitFor(() => expect(fake.raw.starModel).toHaveBeenCalledWith("anthropic/claude-haiku", false));
  expect(within(table).getByText("claude-haiku")).toBeTruthy();
});

test("a provider says where its key is, and its menu opens the sheet with the two commands", async () => {
  const { user } = mount();
  await user.click(await screen.findByRole("button", { name: "Anthropic, 2 of 3 starred" }));
  expect(await screen.findByText("Key in the Keychain")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "More for Anthropic" }));
  await user.click(await screen.findByRole("menuitem", { name: "Replace or remove the key" }));
  const sheet = await screen.findByRole("dialog", { name: "Anthropic key" });
  expect(within(sheet).getByText("golem auth set anthropic")).toBeTruthy();
  expect(within(sheet).getByText("golem auth remove anthropic")).toBeTruthy();
  expect(within(sheet).queryByRole("textbox")).toBeNull();
});

test("a key from the environment says which variable, and the sheet says to unset it", async () => {
  const { user } = mount();
  await user.click(await screen.findByRole("button", { name: "OpenAI, 1 of 3 starred" }));
  expect(await screen.findByText("OPENAI_API_KEY")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "More for OpenAI" }));
  await user.click(await screen.findByRole("menuitem", { name: "Replace or remove the key" }));
  const sheet = await screen.findByRole("dialog", { name: "OpenAI key" });
  expect(within(sheet).getByText(/To remove it, unset/)).toBeTruthy();
});

test("a provider without a key shows the steps, with its command and variable, and copy puts the command on the clipboard", async () => {
  const writeText = vi.fn(async () => undefined);
  const { user } = mount();
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  await user.click(await screen.findByRole("button", { name: "DeepSeek, set up" }));
  const steps = await screen.findByRole("region", { name: "Set up DeepSeek" });
  expect(within(steps).getByText("golem auth set deepseek")).toBeTruthy();
  expect(within(steps).getByText("DEEPSEEK_API_KEY")).toBeTruthy();
  expect(within(steps).getByText("golem checks the key, then keeps it in the macOS Keychain. This page never sees it.")).toBeTruthy();
  expect(within(steps).getByText("Come back here. The page notices the key by itself.")).toBeTruthy();
  expect(within(steps).getByRole("link", { name: /Where/ }).getAttribute("href")).toBe("https://platform.deepseek.com/api_keys");
  await user.click(within(steps).getByRole("button", { name: "Copy golem auth set deepseek" }));
  expect(writeText).toHaveBeenCalledWith("golem auth set deepseek");
  await user.click(screen.getByRole("button", { name: "xAI, set up" }));
  const xai = await screen.findByRole("region", { name: "Set up xAI" });
  expect(within(xai).getByText("XAI_API_KEY")).toBeTruthy();
  expect(within(xai).getByText("golem auth set xai")).toBeTruthy();
});

const withOmlx = (state: Parameters<typeof omlxEngines>[0], models = OMLX_MODELS) => ({
  ...SAMPLE_LISTING,
  models: [...SAMPLE_LISTING.models, ...models],
  setup: { ...SAMPLE_LISTING.setup, engines: omlxEngines(state) },
});

test("a Mac that cannot run oMLX has no oMLX row", async () => {
  mount("/settings/models", KEYS, OLLAMA_VALUES, withOmlx("unavailable"));
  const list = await providers();
  expect(list.queryByRole("button", { name: /^oMLX/ })).toBeNull();
});

test("oMLX not installed offers Install oMLX, which asks the daemon for omlx, and a link to omlx.ai", async () => {
  const { fake, user } = mount("/settings/models", KEYS, OLLAMA_VALUES, withOmlx("not_installed", []));
  await user.click(await screen.findByRole("button", { name: "oMLX, not installed" }));
  expect(await screen.findByText("Not installed")).toBeTruthy();
  expect(screen.getByRole("link", { name: "or get the app at omlx.ai" }).getAttribute("href")).toBe("https://omlx.ai");
  await user.click(screen.getByRole("button", { name: "Install oMLX" }));
  expect(fake.raw.installEngine).toHaveBeenCalledWith("omlx");
});

test("a failed oMLX install keeps brew's output open as a log, with the daemon's reason above it", async () => {
  const { fake, user } = mount("/settings/models", KEYS, OLLAMA_VALUES, withOmlx("not_installed", []));
  await user.click(await screen.findByRole("button", { name: "oMLX, not installed" }));
  await user.click(await screen.findByRole("button", { name: "Install oMLX" }));
  act(() => fake.emitInstall({ kind: "output", text: "==> Installing omlx from jundot/omlx\nERROR: HTTP error 403 while getting setuptools\n" }));
  expect(await screen.findByText("Installing oMLX with Homebrew…")).toBeTruthy();
  act(() => fake.emitInstall({ kind: "done", done: { outcome: "failed", reason: "brew install jundot/omlx/omlx exited with code 1: ERROR: Failed to build omlx" } }));
  expect((await screen.findByRole("alert")).textContent).toContain("ERROR: Failed to build omlx");
  const log = screen.getByText("Output").closest("details");
  expect(log?.open).toBe(true);
  expect(log?.textContent).toContain("ERROR: HTTP error 403 while getting setuptools");
  expect(log?.textContent).toContain("==> Installing omlx from jundot/omlx");
});

test("after a failed brew install the panel offers the oMLX app, which installs it with method app", async () => {
  const { fake, user } = mount("/settings/models", KEYS, OLLAMA_VALUES, withOmlx("not_installed", []));
  await user.click(await screen.findByRole("button", { name: "oMLX, not installed" }));
  expect(screen.queryByRole("button", { name: "Install the oMLX app instead" })).toBeNull();
  await user.click(await screen.findByRole("button", { name: "Install oMLX" }));
  act(() => fake.emitInstall({ kind: "done", done: { outcome: "failed", reason: "brew install jundot/omlx/omlx exited with code 1" } }));
  await user.click(await screen.findByRole("button", { name: "Install the oMLX app instead" }));
  expect(fake.raw.installEngine).toHaveBeenLastCalledWith("omlx", "app");
  expect(await screen.findByText("Installing the oMLX app…")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Install the oMLX app instead" })).toBeNull();
  expect(screen.getByRole("link", { name: "or get the app at omlx.ai" })).toBeTruthy();
});

test("with no Homebrew the panel offers the oMLX app and keeps the omlx.ai link", async () => {
  const { fake, user } = mount("/settings/models", KEYS, OLLAMA_VALUES, withOmlx("not_installed", []));
  const { RpcError, OLLAMA_FAILED } = await import("@golem/client");
  fake.raw.installEngine.mockRejectedValueOnce(new RpcError(OLLAMA_FAILED, "no Homebrew", { no_brew: true }));
  await user.click(await screen.findByRole("button", { name: "oMLX, not installed" }));
  await user.click(await screen.findByRole("button", { name: "Install oMLX" }));
  await user.click(await screen.findByRole("button", { name: "Install the oMLX app instead" }));
  expect(fake.raw.installEngine).toHaveBeenLastCalledWith("omlx", "app");
  expect(screen.getByRole("link", { name: "or get the app at omlx.ai" })).toBeTruthy();
});

test("an oMLX app that runs from a disk image says to move it to Applications", async () => {
  const listing = withOmlx("running_app");
  const engines = listing.setup.engines.map((engine) => (engine.id === "omlx" ? { ...engine, app_on_disk_image: true } : engine));
  const { user } = mount("/settings/models", KEYS, OLLAMA_VALUES, { ...listing, setup: { ...listing.setup, engines } });
  await user.click(await screen.findByRole("button", { name: "oMLX, 2 of 4 starred" }));
  expect(await screen.findByText(/Move it to Applications: it stops working when the disk image is ejected/)).toBeTruthy();
});

test("oMLX models have Remove, which asks first, warns of a model in memory, and deletes the ref", async () => {
  const { fake, user } = mount("/settings/models", KEYS, OLLAMA_VALUES, withOmlx("running"));
  await user.click(await screen.findByRole("button", { name: "oMLX, 2 of 4 starred" }));
  const table = await screen.findByRole("table", { name: "oMLX models" });
  await user.click(within(table).getByRole("button", { name: "Remove Qwen3 · 8B · 4-bit" }));
  const ask = await screen.findByRole("group", { name: "Remove Qwen3 · 8B · 4-bit" });
  expect(within(ask).getByText(/It is loaded in memory, so oMLX unloads it first\./)).toBeTruthy();
  expect(fake.raw.deleteModel).not.toHaveBeenCalled();
  await user.click(within(ask).getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(fake.raw.deleteModel).toHaveBeenCalledWith("omlx/Qwen3-8B-4bit"));
});

test("oMLX stopped starts with Start oMLX, and shows the daemon's refusal in the page", async () => {
  const { fake, user } = mount("/settings/models", KEYS, OLLAMA_VALUES, withOmlx("stopped", []));
  fake.raw.startEngine.mockRejectedValue(new Error("oMLX is not set up from golem yet."));
  await user.click(await screen.findByRole("button", { name: "oMLX, stopped" }));
  await user.click(await screen.findByRole("button", { name: "Start oMLX" }));
  expect(fake.raw.startEngine).toHaveBeenCalledWith("omlx");
  expect((await screen.findByRole("alert")).textContent).toContain("not set up from golem yet");
});

test("oMLX running lists its models, and the app says who runs it", async () => {
  const { user } = mount("/settings/models", KEYS, OLLAMA_VALUES, withOmlx("running_app"));
  await user.click(await screen.findByRole("button", { name: "oMLX, 2 of 4 starred" }));
  expect(await screen.findByText("On this Mac · already running · the oMLX app")).toBeTruthy();
  const table = await screen.findByRole("table", { name: "oMLX models" });
  expect(within(table).getAllByRole("row")).toHaveLength(5);
  await user.click(screen.getByRole("button", { name: "oMLX settings" }));
  const sheet = await screen.findByRole("dialog", { name: "oMLX settings" });
  expect(within(sheet).getByDisplayValue("~/.omlx/models")).toBeTruthy();
});

test("Ollama lists its models on this Mac with speed, and Remove names what the default falls back to", async () => {
  const { fake, user } = mount();
  await user.click(await screen.findByRole("button", { name: /^Ollama/ }));
  const table = await screen.findByRole("table", { name: "Models on this Mac" });
  expect(within(table).getAllByRole("row")).toHaveLength(5);
  expect(within(table).queryByText("qwen3.8:32b")).toBeNull();
  expect(within(table).getByText("24 tok/s")).toBeTruthy();
  await user.click(within(table).getByRole("button", { name: "Remove Qwen 3.8 · 27B" }));
  const ask = await screen.findByRole("group", { name: "Remove Qwen 3.8 · 27B" });
  expect(within(ask).getByText(/Remove qwen3\.8:27b from Ollama\? It frees 16\.8 GB\./)).toBeTruthy();
  expect(within(ask).getByText(/It is the default for new chats\. They will start on Qwen 3\.8 · 8B instead\./)).toBeTruthy();
  expect(fake.raw.deleteModel).not.toHaveBeenCalled();
  await user.click(within(ask).getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(fake.raw.deleteModel).toHaveBeenCalledWith("ollama/qwen3.8:27b"));
});

test("Ollama's state comes from the model list: stopped offers Start, not installed offers Install", async () => {
  const { user } = mount("/settings/models", KEYS, OLLAMA_VALUES, { ...SAMPLE_LISTING, setup: { ollama_installed: true, ollama_running: false } });
  await user.click(await screen.findByRole("button", { name: /^Ollama/ }));
  expect(await screen.findByText("Stopped")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Start Ollama" })).toBeTruthy();
});

async function openGetModels(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: /^Ollama/ }));
  await user.click(await screen.findByRole("button", { name: "Get models" }));
  return await screen.findByRole("group", { name: "Get models" });
}

test("Get models opens as a page with the three tabs, and Back returns to Ollama's models", async () => {
  const { user } = mount();
  const page = await openGetModels(user);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("group", { name: "Providers" })).toBeNull();
  expect(within(page).getByText("64 GB memory")).toBeTruthy();
  const tabs = within(page).getAllByRole("tab");
  expect(tabs).toHaveLength(3);
  expect(tabs[0]?.textContent).toContain("Picked for this Mac");
  expect(tabs[1]?.textContent).toContain("Ollama library");
  expect(tabs[2]?.textContent).toContain("Hugging Face");
  expect(within(page).getByText("Downloads show up here. They keep going when you leave.")).toBeTruthy();
  await user.click(within(page).getByRole("button", { name: "Back to Ollama" }));
  expect(await screen.findByRole("button", { name: "Get models" })).toBeTruthy();
  expect(screen.getByRole("group", { name: "Providers" })).toBeTruthy();
});

test("Esc leaves Get models, and / goes to the search", async () => {
  const { user } = mount();
  const page = await openGetModels(user);
  await user.keyboard("/");
  expect(document.activeElement).toBe(within(page).getByRole("searchbox", { name: "Search" }));
  await user.keyboard("qw");
  expect((document.activeElement as HTMLInputElement).value).toBe("qw");
  await user.keyboard("{Escape}");
  expect(await screen.findByRole("group", { name: "Providers" })).toBeTruthy();
});

test("Get models › Picked for this Mac: a line a model, with its categories, size and fit", async () => {
  const { user } = mount();
  const page = await openGetModels(user);
  const card = within(page).getByRole("group", { name: "Recommended for this Mac" });
  expect(card.textContent).toContain("Qwen 3.8 · 32B");
  expect(card.textContent).toContain("20 GB. The pick for this Mac's 64 GB of memory. Good for general and reasoning.");
  const list = within(page).getByRole("list", { name: "Models for this Mac" });
  const rows = within(list).getAllByRole("listitem");
  expect(rows).toHaveLength(7);
  const big = rows.find((row) => row.textContent?.includes("qwen3.8:72b"));
  expect(big?.textContent).toContain("Reasoning");
  expect(big?.textContent).toContain("47 GB");
  expect(big?.textContent).toContain("Too big");
  expect(rows.find((row) => row.textContent?.includes("llama4-scout"))?.textContent).toContain("Tight · slower");
  expect(rows.find((row) => row.textContent?.includes("qwen3.8:8b"))?.textContent).toContain("Installed");
});

test("Get models › the search, the chips and Hide the ones too big filter the list, and an empty result offers the other tabs", async () => {
  const { user } = mount();
  const page = await openGetModels(user);
  const names = () => within(within(page).getByRole("list", { name: "Models for this Mac" })).getAllByRole("listitem").map((row) => row.textContent ?? "");
  await user.click(within(page).getByRole("button", { name: "Vision" }));
  expect(names()).toHaveLength(1);
  expect(names()[0]).toContain("llama4-scout");
  expect(within(page).queryByRole("group", { name: "Recommended for this Mac" })).toBeNull();
  await user.click(within(page).getByRole("button", { name: "All" }));
  expect(within(page).getByRole("group", { name: "Recommended for this Mac" })).toBeTruthy();
  await user.click(within(page).getByRole("switch", { name: "Hide the ones too big" }));
  expect(names().some((name) => name.includes("qwen3.8:72b"))).toBe(false);
  await user.type(within(page).getByRole("searchbox", { name: "Search" }), "gemma");
  expect(names()).toHaveLength(1);
  expect(names()[0]).toContain("gemma4:12b");
  await user.clear(within(page).getByRole("searchbox", { name: "Search" }));
  await user.type(within(page).getByRole("searchbox", { name: "Search" }), "nothing like this");
  expect(within(page).getByText("Not in golem's list")).toBeTruthy();
  await user.click(within(page).getByRole("button", { name: "Search Hugging Face" }));
  expect(within(page).getByRole("tab", { name: /Hugging Face/ }).getAttribute("aria-selected")).toBe("true");
  expect((within(page).getByRole("searchbox", { name: "Search" }) as HTMLInputElement).value).toBe("nothing like this");
  expect(within(page).getByRole("searchbox", { name: "Search" }).getAttribute("placeholder")).toBe("Search Hugging Face, or paste a repo link");
});

test("Get models › Download starts the pull and the page stays: progress, a cancel, then Installed", async () => {
  const { fake, user } = mount();
  const page = await openGetModels(user);
  const list = within(page).getByRole("list", { name: "Models for this Mac" });
  await user.click(within(list).getByRole("button", { name: "Download qwen3.8:32b" }));
  await waitFor(() => expect(fake.raw.pullModel).toHaveBeenCalledWith("ollama/qwen3.8:32b"));
  expect(screen.getByRole("group", { name: "Get models" })).toBeTruthy();
  expect(within(list).getByRole("progressbar", { name: "Downloading qwen3.8:32b" })).toBeTruthy();
  act(() => {
    fake.emitPull({ kind: "progress", progress: { ref: "ollama/qwen3.8:32b", status: "pulling", completed: 5e9, total: 20e9, progress: 0.25 } });
  });
  expect(within(list).getByText("25%")).toBeTruthy();
  await user.click(within(list).getByRole("button", { name: "Stop downloading qwen3.8:32b" }));
  await waitFor(() => expect(fake.raw.cancelPull).toHaveBeenCalledWith("ollama/qwen3.8:32b"));
});

test("Get models › a model that is too big still downloads", async () => {
  const { fake, user } = mount();
  const page = await openGetModels(user);
  await user.click(within(page).getByRole("button", { name: "Download qwen3.8:72b" }));
  await waitFor(() => expect(fake.raw.pullModel).toHaveBeenCalledWith("ollama/qwen3.8:72b"));
  expect(screen.getByRole("group", { name: "Get models" })).toBeTruthy();
});

test("Get models › Ollama library lists the names, filters as you type, and downloads a size with the ollama/ name", async () => {
  const { fake, user } = mount();
  fake.raw.ollamaLibrary.mockResolvedValue(LIBRARY_RESULTS);
  await openGetModels(user);
  await user.click(await screen.findByRole("tab", { name: /Ollama library/ }));
  const list = await screen.findByRole("list", { name: "Ollama library names" });
  expect(within(list).getAllByRole("listitem")).toHaveLength(LIBRARY_RESULTS.models.length);
  await user.type(screen.getByRole("searchbox", { name: "Search" }), "mistral-n");
  expect(within(list).getAllByRole("listitem")).toHaveLength(1);
  expect(fake.raw.ollamaLibrary).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "Download mistral-nemo:12b" }));
  await waitFor(() => expect(fake.raw.pullModel).toHaveBeenCalledWith("ollama/mistral-nemo:12b"));
  expect(screen.getByRole("group", { name: "Get models" })).toBeTruthy();
});

async function openHf(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: /^Ollama/ }));
  await user.click(await screen.findByRole("button", { name: "Get models" }));
  await user.click(await screen.findByRole("tab", { name: /Hugging Face/ }));
}

test("Get models › Hugging Face opens on the popular repos with the first one chosen, and a click shows another one's sizes", async () => {
  const { fake, user } = mount();
  fake.raw.searchHf.mockResolvedValue(HF_RESULTS);
  fake.raw.hfFiles.mockResolvedValue(HF_FILES);
  await openHf(user);
  const list = await screen.findByRole("list", { name: "Hugging Face repos" });
  expect(fake.raw.searchHf).toHaveBeenCalledWith("");
  expect(within(list).getAllByRole("listitem")).toHaveLength(3);
  expect(within(list).getByText("↓ 412K")).toBeTruthy();
  expect(within(list).getByText(/needs a token/)).toBeTruthy();
  expect(within(list).getAllByRole("button")[0]?.getAttribute("aria-current")).toBe("true");
  await waitFor(() => expect(fake.raw.hfFiles).toHaveBeenCalledWith(HF_FILES.repo));
  await user.click(within(list).getByRole("button", { name: /bartowski/ }));
  await waitFor(() => expect(fake.raw.hfFiles).toHaveBeenCalledWith("bartowski/Qwen3.8-27B-Instruct-GGUF"));
});

test("Get models › a Hugging Face repo shows its sizes in words, and a too big size still downloads", async () => {
  const { fake, user } = mount();
  fake.raw.searchHf.mockResolvedValue(HF_RESULTS);
  fake.raw.hfFiles.mockResolvedValue(HF_FILES);
  await openHf(user);
  const sizes = await screen.findByRole("group", { name: `Sizes of ${HF_FILES.repo}` });
  const rows = within(sizes).getAllByRole("listitem");
  expect(rows[1]?.textContent).toContain("Balanced");
  expect(rows[1]?.textContent).toContain("RECOMMENDED");
  expect(rows[4]?.textContent).toContain("F16");
  expect(rows[4]?.textContent).toContain("Too big");
  expect(screen.getByRole("link", { name: "Open on Hugging Face ↗" }).getAttribute("href")).toBe(`https://huggingface.co/${HF_FILES.repo}`);
  await user.click(within(sizes).getByRole("button", { name: "Download F16" }));
  await waitFor(() => expect(fake.raw.pullModel).toHaveBeenCalledWith(`ollama/hf.co/${HF_FILES.repo}:F16`));
  expect(screen.getByRole("group", { name: "Get models" })).toBeTruthy();
});

test("Get models › typing in the search asks Hugging Face after a pause, and nothing is asked on another tab", async () => {
  const { fake, user } = mount();
  fake.raw.searchHf.mockResolvedValue(HF_RESULTS);
  fake.raw.hfFiles.mockResolvedValue(HF_FILES);
  await user.click(await screen.findByRole("button", { name: /^Ollama/ }));
  await user.click(await screen.findByRole("button", { name: "Get models" }));
  await user.type(await screen.findByRole("searchbox", { name: "Search" }), "qwen");
  expect(fake.raw.searchHf).not.toHaveBeenCalled();
  await user.click(await screen.findByRole("tab", { name: /Hugging Face/ }));
  await waitFor(() => expect(fake.raw.searchHf).toHaveBeenCalledWith("qwen"));
});

test("a Hugging Face download shows as a row in Ollama's table with where it comes from", async () => {
  const { fake, user } = mount();
  fake.raw.searchHf.mockResolvedValue(HF_RESULTS);
  fake.raw.hfFiles.mockResolvedValue(HF_FILES);
  await openHf(user);
  await user.click(await screen.findByRole("button", { name: "Download Q4_K_M" }));
  await user.click(screen.getByRole("button", { name: "Back to Ollama" }));
  await waitFor(() => expect(screen.getByRole("progressbar", { name: `Downloading hf.co/${HF_FILES.repo}:Q4_K_M` })).toBeTruthy());
  expect(screen.getByText("from Hugging Face · Q4_K_M")).toBeTruthy();
  expect(screen.getByRole("button", { name: `Stop downloading hf.co/${HF_FILES.repo}:Q4_K_M` })).toBeTruthy();
});

test("Ollama Settings sends ollama.settings.set with the three values", async () => {
  const { fake, user } = mount();
  await user.click(await screen.findByRole("button", { name: /^Ollama/ }));
  await user.click(await screen.findByRole("button", { name: "Ollama settings" }));
  const sheet = await screen.findByRole("dialog", { name: "Ollama settings" });
  expect(within(sheet).queryByText(/started outside golem/)).toBeNull();
  const idle = within(sheet).getByRole("textbox", { name: /Stop it after this many minutes unused/ });
  await user.clear(idle);
  await user.type(idle, "0");
  const parallel = within(sheet).getByRole("textbox", { name: /Parallel/ });
  await user.clear(parallel);
  await user.type(parallel, "3");
  await user.click(within(sheet).getByRole("checkbox", { name: /Start Ollama when a model needs it/ }));
  await user.click(within(sheet).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(fake.raw.setOllamaSettings).toHaveBeenCalledWith({ start: false, idle_stop_minutes: 0, parallel: 3 }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Ollama settings" })).toBeNull());
});

test("Ollama Settings refuses a parallel outside 1 to 8 before it sends anything", async () => {
  const { fake, user } = mount();
  await user.click(await screen.findByRole("button", { name: /^Ollama/ }));
  await user.click(await screen.findByRole("button", { name: "Ollama settings" }));
  const parallel = await screen.findByRole("textbox", { name: /Parallel/ });
  await user.clear(parallel);
  await user.type(parallel, "12");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect((await screen.findByRole("alert")).textContent).toContain("1 to 8");
  expect(fake.raw.setOllamaSettings).not.toHaveBeenCalled();
});

test("the outside-golem note shows when golem did not start Ollama", async () => {
  const { user } = mount("/settings/models", KEYS, { ...OLLAMA_VALUES, started_by_golem: false });
  await user.click(await screen.findByRole("button", { name: /^Ollama/ }));
  await user.click(await screen.findByRole("button", { name: "Ollama settings" }));
  expect(await screen.findByText("This Ollama was started outside golem, so it keeps its own parallel setting.")).toBeTruthy();
});

test("/settings/keys goes to Models, and the nav has no API keys", async () => {
  mount("/settings/keys");
  await providers();
  expect(location.pathname).toBe("/settings/models");
  expect(screen.getByRole("heading", { level: 2, name: "Models" })).toBeTruthy();
  expect(screen.getByText("Where golem's models come from, which one new chats start on, and which ones show in the model menu.")).toBeTruthy();
  const nav = screen.getByRole("navigation", { name: "Settings sections" });
  expect(within(nav).queryByRole("link", { name: "API keys" })).toBeNull();
  expect(within(nav).getByRole("link", { name: "Models" }).getAttribute("aria-current")).toBe("page");
});

test("the Default model strip names the default and Change… opens the dialog in default mode", async () => {
  const { user } = mount();
  const strip = within(await screen.findByRole("group", { name: "Default model" }));
  expect(strip.getByText("qwen3.8:27b")).toBeTruthy();
  expect(strip.getByText("Ollama · on this Mac, free")).toBeTruthy();
  await user.click(strip.getByRole("button", { name: "Change…" }));
  expect(await screen.findByRole("dialog")).toBeTruthy();
  closeModelDialog();
});

test("a default that is not on this Mac is amber with the reason", async () => {
  mount("/settings/models", KEYS, OLLAMA_VALUES, { ...SAMPLE_LISTING, default: "ollama/qwen3.8:72b" });
  const gone = within(await screen.findByRole("group", { name: "Default model" }));
  expect(gone.getByText("Not on this Mac any more. New chats can't start on it.")).toBeTruthy();
  expect(gone.getByRole("button", { name: "Change…" })).toBeTruthy();
});

test("no default shows None yet and Pick a model…", async () => {
  mount("/settings/models", KEYS, OLLAMA_VALUES, { ...SAMPLE_LISTING, default: null });
  const none = within(await screen.findByRole("group", { name: "Default model" }));
  expect(none.getByText("None yet. A new chat asks you to pick one.")).toBeTruthy();
  expect(none.getByRole("button", { name: "Pick a model…" })).toBeTruthy();
});

test("a row's menu has Make default, and the default's row has it checked and disabled", async () => {
  const { fake, user } = mount();
  await user.click(await screen.findByRole("button", { name: "Anthropic, 2 of 3 starred" }));
  const table = await screen.findByRole("table", { name: "Anthropic models" });
  await user.click(within(table).getByRole("button", { name: "More for Claude Sonnet" }));
  await user.click(await screen.findByRole("menuitem", { name: "Make default" }));
  await waitFor(() => expect(fake.raw.setDefaultModel).toHaveBeenCalledWith("anthropic/claude-sonnet"));
  await user.click(await screen.findByRole("button", { name: "Ollama, 2 of 4 starred" }));
  const local = await screen.findByRole("table", { name: "Models on this Mac" });
  expect(within(local).getByText("DEFAULT")).toBeTruthy();
  await user.click(within(local).getByRole("button", { name: "More for Qwen 3.8 · 27B" }));
  expect((await screen.findByRole("menuitem", { name: "✓ Default model" })).getAttribute("aria-disabled")).toBe("true");
});

test("Settings › Chat has the Default model row above the stages, with the help line", async () => {
  mount("/settings/chat");
  const row = within(await screen.findByRole("group", { name: "Default model" }));
  expect(row.getByText("Every new chat starts on it. Picking another model in a chat changes only that chat; the default stays.")).toBeTruthy();
  expect(row.getByRole("button", { name: "Change…" })).toBeTruthy();
});
