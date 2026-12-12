import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test } from "vitest";
import { App } from "../../app.tsx";
import type { RoutingGetResult } from "../../store/routing.ts";
import { createPage } from "../../store/page.ts";
import { PageProvider } from "../../store/page-context.tsx";
import { fakeClient, fakeFrame } from "../../store/test-support.ts";
import { settingsContextStore } from "./index.ts";
import { spaceText } from "./pictures-and-files.tsx";
import { DEFAULT_ROUTING, ROUTING_LISTING } from "./routing-sample.ts";

type Fake = ReturnType<typeof fakeClient>;

function mount(path: string, values: RoutingGetResult, usage: { bytes: number; files: number } | "fail" = { bytes: 212_000_000, files: 340 }): { fake: Fake; user: ReturnType<typeof userEvent.setup> } {
  history.replaceState(null, "", path);
  const fake = fakeClient();
  fake.raw.getRouting.mockResolvedValue(values);
  fake.raw.listModels.mockResolvedValue(ROUTING_LISTING);
  fake.raw.status.mockResolvedValue({ version: "0.5.0" });
  if (usage === "fail") fake.raw.fileUsage.mockRejectedValue(new Error("this golem is in serve mode: it takes no files yet"));
  else fake.raw.fileUsage.mockResolvedValue(usage);
  const page = createPage(fake.client, { frame: fakeFrame() });
  page.start();
  fake.setState({ status: "connected" });
  render(
    <PageProvider page={page}>
      <App />
    </PageProvider>,
  );
  return { fake, user: userEvent.setup() };
}

afterEach(() => {
  settingsContextStore.set(null);
  history.replaceState(null, "", "/");
});

const block = () => screen.findByRole("region", { name: /^Pictures and files/ });

test("a size reads like 212 MB in 340 files", () => {
  expect(spaceText(212_000_000, 340)).toBe("212 MB in 340 files");
  expect(spaceText(4_000, 1)).toBe("4 kB in 1 file");
  expect(spaceText(0, 0)).toBe("nothing kept yet");
});

test("Settings › Chat has two rows: the reader on Auto says which model it gives, and the space used", async () => {
  mount("/settings/chat", { ...DEFAULT_ROUTING, picked: { ...DEFAULT_ROUTING.picked, reader: "ollama/gemma4:e4b" } });
  const rows = within(await block());
  expect(await rows.findByRole("button", { name: "Reader model: Auto · gemma4:e4b" })).toBeTruthy();
  expect(rows.getByText("Describes pictures for models that can't see.")).toBeTruthy();
  expect(await rows.findByText("212 MB in 340 files")).toBeTruthy();
  expect(rows.queryByText(/original/i)).toBeNull();
  expect(rows.queryByText(/attach/i)).toBeNull();
});

test("with no vision model ready the reader row says none", async () => {
  mount("/settings/chat", { ...DEFAULT_ROUTING, picked: { ...DEFAULT_ROUTING.picked, reader: null } });
  expect(await within(await block()).findByRole("button", { name: "Reader model: Auto · none ready" })).toBeTruthy();
});

test("the reader picker offers Auto and the ready vision models only, and saves the choice", async () => {
  const { fake, user } = mount("/settings/chat", DEFAULT_ROUTING);
  await user.click(await within(await block()).findByRole("button", { name: /^Reader model:/ }));
  const options = await screen.findAllByRole("option");
  expect(options.length).toBeGreaterThan(0);
  expect(options.map((option) => option.textContent).join(" ")).toContain("Gemma 4 E4B");
  expect(options.map((option) => option.textContent).join(" ")).not.toContain("Qwen3 8B");
  await user.click(options.find((option) => option.textContent?.includes("Gemma 4 E4B")) as HTMLElement);
  await user.click(screen.getByRole("button", { name: "Use this model" }));
  await waitFor(() => expect(fake.raw.setRouting).toHaveBeenCalledWith({ roles: { reader: "ollama/gemma4:e4b" } }));
});

test("a named reader shows its name, and Auto puts it back", async () => {
  const { fake, user } = mount("/settings/chat", { ...DEFAULT_ROUTING, roles: { ...DEFAULT_ROUTING.roles, reader: "ollama/gemma4:e4b" } });
  await user.click(await within(await block()).findByRole("button", { name: "Reader model: Gemma 4 E4B" }));
  await user.click(await screen.findByRole("button", { name: "Auto · none ready" }));
  await waitFor(() => expect(fake.raw.setRouting).toHaveBeenCalledWith({ roles: { reader: "auto" } }));
});

test("a golem that keeps no files says the space is not known, and the reader row still works", async () => {
  mount("/settings/chat", DEFAULT_ROUTING, "fail");
  const rows = within(await block());
  expect(await rows.findByText("not known")).toBeTruthy();
  expect(rows.getByRole("button", { name: /^Reader model:/ })).toBeTruthy();
});

test("Settings › Routing lists the reader with the other small jobs, on Auto by default", async () => {
  const { fake, user } = mount("/settings/routing", { ...DEFAULT_ROUTING, picked: { ...DEFAULT_ROUTING.picked, reader: "ollama/gemma4:e4b" } });
  await screen.findByRole("heading", { name: "How a new chat picks its model" });
  await user.click(screen.getByRole("button", { name: "Reader: Auto · gemma4:e4b" }));
  await user.click(await screen.findByRole("button", { name: "Auto · gemma4:e4b" }));
  await waitFor(() => expect(fake.raw.setRouting).toHaveBeenCalledWith({ roles: { reader: "auto" } }));
});
