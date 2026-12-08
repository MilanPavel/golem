import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { release } from "node:os";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";

import { expect, test } from "./fixtures.ts";
import { answers, composer, railConnected, startStack } from "./stack.ts";

// The daemon asks oMLX for its models only when the default model is on it or oMLX is installed, so these tests make it the default.
// oMLX runs on a Mac with Apple silicon and macOS 15 or later (Darwin 24). The daemon hides it anywhere else.
const CAN_RUN = process.platform === "darwin" && process.arch === "arm64" && Number(release().split(".")[0]) >= 24;

const CHAT_MODEL = "fake-mlx-4bit";
/** One of golem's MLX picks. Its repo is `mlx-community/Qwen3.5-4B-MLX-4bit`. */
const PICK_LABEL = "Qwen3.5 4B (MLX)";
const PICK_REPO = "mlx-community/Qwen3.5-4B-MLX-4bit";

test.skip(!CAN_RUN, "oMLX is only offered on a Mac with Apple silicon and macOS 15 or later");

/** Opens the gateway link (it carries the login), then Settings › Models › oMLX. */
async function openOmlx(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await expect(railConnected(page)).toBeVisible();
  await page.getByRole("navigation", { name: "Sidebar rail" }).getByRole("button", { name: "Settings" }).click();
  await page.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Models", exact: true }).click();
  await page.getByRole("button", { name: /^oMLX, / }).click();
}

const table = (page: Page): Locator => page.getByRole("table", { name: "oMLX models" });

test("oMLX shows as running and lists its model", async ({ page, rig }) => {
  const stack = await startStack(rig, { omlx: { installed: [CHAT_MODEL], chatModel: CHAT_MODEL } });
  await openOmlx(page, stack.gateway.url);
  await expect(page.getByText(/^1 of \d+ starred$/)).toBeVisible();
  await expect(table(page).getByText(CHAT_MODEL, { exact: false }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Get models" }).first()).toBeVisible();
  // golem only looks: it asked /health and the model lists, and started nothing.
  expect(stack.omlx?.requests).toContain("GET /health");
  expect(stack.omlx?.requests).toContain("GET /v1/models/status");
});

test("a chat on an omlx/ model reads a file with a tool call and answers, in a local-only folder", async ({ page, rig }) => {
  const stack = await startStack(rig, { omlx: { installed: [CHAT_MODEL], chatModel: CHAT_MODEL, answer: "It says 42." } });
  const dir = realpathSync(rig.home());
  writeFileSync(path.join(dir, "notes.txt"), "the answer is 42\n");
  // The project file that makes every chat in this folder local only.
  mkdirSync(path.join(dir, ".golem"));
  writeFileSync(path.join(dir, ".golem", "config.toml"), "[routing]\nlocal_only = true\n");
  const { session_id: sessionId } = await stack.second.client.createSession({ cwd: dir });
  stack.omlx?.toolCall("read_file", { path: "notes.txt" });

  await page.goto(stack.gateway.url);
  await expect(railConnected(page)).toBeVisible();
  await page.goto(new URL(`/s/${sessionId}`, stack.gateway.url).href);
  await expect(railConnected(page)).toBeVisible();
  await composer(page).fill("what is in notes?");
  await composer(page).press("Enter");
  await expect(answers(page).last()).toContainText("It says 42.");

  // Two calls to oMLX: the one that asked for the tool, and the one that had its result.
  const chats = stack.omlx?.chats ?? [];
  expect(chats).toHaveLength(2);
  expect(chats[0]?.["model"]).toBe(CHAT_MODEL);
  expect(JSON.stringify(chats[0]?.["tools"])).toContain("read_file");
  expect(JSON.stringify(chats[1]?.["messages"])).toContain("the answer is 42");
  // The hosted-style fake model was never the one answering.
  expect(stack.model.requests).toHaveLength(0);
});

test("a download from Get models › oMLX shows its progress and ends installed", async ({ page, rig }) => {
  const stack = await startStack(rig, { omlx: { installed: [CHAT_MODEL], chatModel: CHAT_MODEL } });
  await openOmlx(page, stack.gateway.url);
  await page.getByRole("button", { name: "Get models" }).first().click();
  const get = page.getByRole("group", { name: "Get models", exact: true });
  await expect(get).toBeVisible();
  await expect(get.getByRole("group", { name: "Get models for" }).getByRole("button", { name: "oMLX" })).toHaveAttribute("aria-pressed", "true");

  stack.omlx?.holdDownloads();
  const picks = get.getByRole("list", { name: "MLX models for this Mac" });
  await picks.getByRole("button", { name: `Download ${PICK_LABEL}` }).click();
  await expect(picks.getByRole("progressbar", { name: `Downloading ${PICK_LABEL}` })).toBeVisible();
  await expect.poll(() => stack.omlx?.downloads).toEqual([PICK_REPO]);

  stack.omlx?.releaseDownloads();
  await expect(picks.getByRole("progressbar", { name: `Downloading ${PICK_LABEL}` })).toBeHidden();
  // The tray says it is ready, and the pick leaves the list of what can still be downloaded.
  await expect(get.getByRole("list", { name: "Downloads" }).getByText("Ready")).toBeVisible();
  await expect(picks.getByRole("button", { name: `Download ${PICK_LABEL}` })).toBeHidden();
  expect(stack.omlx?.installed).toContain("Qwen3.5-4B-MLX-4bit");
});
