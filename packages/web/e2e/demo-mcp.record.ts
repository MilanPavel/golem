// Records the MCP demo (`record the mcp demo`): add a tool server in Settings and see its tools,
// then use them in a chat: a read that runs by itself, and a comment that asks first.
// See demo-mcp-scenario.ts.

import { mkdirSync, realpathSync } from "node:fs";
import path from "node:path";

import { ask, capture, openSession } from "./demo-capture-b.ts";
import { MCP_ASK_COMMENT, MCP_ASK_LIST, MCP_SERVER, MCP_TITLE, mcpRules, queueMcp, startDemoMcp } from "./demo-mcp-scenario.ts";
import { demoConfig, startDemoDaemon } from "./demo-scenario.ts";
import { startFakeModel } from "./fake-model.ts";
import { expect, test } from "./fixtures.ts";
import { startGateway, startSecondClient, writeConfig } from "./harness.ts";

test.use({ viewport: { width: 1200, height: 720 }, colorScheme: "light" });

test("record the mcp demo", async ({ page, rig }) => {
  const model = rig.own(await startFakeModel());
  const mcp = rig.own(await startDemoMcp());
  const home = rig.home();
  const fakeHome = realpathSync(home);
  writeConfig(home, demoConfig(model, "qwen3:30b", mcpRules()));
  rig.own(await startDemoDaemon(home, { env: { HOME: fakeHome } }));
  const gateway = rig.own(await startGateway(home));
  const second = rig.own(await startSecondClient(home));

  const folder = path.join(fakeHome, "billing-app");
  mkdirSync(folder, { recursive: true });
  const { session_id: id } = await second.client.createSession({ cwd: folder });
  await second.client.renameSession(id, MCP_TITLE);
  queueMcp(model);
  await openSession(page, gateway.url, id);

  const stop = await capture(page, "mcp");
  await page.waitForTimeout(500);

  // Settings, MCP servers, Catalog: add a server by its address, test it, add it.
  await page.getByRole("navigation", { name: "Sidebar rail" }).getByRole("button", { name: "Settings" }).click();
  await page.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "MCP servers" }).click();
  await page.waitForTimeout(500);
  await page.getByRole("tab", { name: "Catalog" }).click();
  await page.waitForTimeout(500);
  await page.getByRole("tabpanel", { name: "Catalog" }).getByRole("button", { name: "Add another server" }).click();
  const dialog = page.getByRole("dialog", { name: "Add another server" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Name").fill(MCP_SERVER);
  const line = dialog.getByLabel("Command or URL");
  await line.click();
  await line.pressSequentially(mcp.url, { delay: 18 });
  await page.waitForTimeout(500);
  await dialog.getByRole("button", { name: "Test" }).click();
  await expect(dialog.getByRole("list", { name: "Test steps" })).toBeVisible();
  await page.waitForTimeout(1800);
  await dialog.getByRole("button", { name: "Add", exact: true }).click();

  // The server is running: its page, and its tools.
  await expect(page.getByRole("tab", { name: /^Tools/ })).toBeVisible();
  await page.getByRole("tab", { name: /^Tools/ }).click();
  await expect(page.getByText("list_pull_requests").first()).toBeVisible();
  await page.waitForTimeout(2600);

  // Back to the chat: a read, then a comment that asks.
  await page.getByRole("button", { name: "Back" }).click();
  await page.waitForTimeout(500);
  await ask(page, MCP_ASK_LIST);
  const last = page.getByRole("article", { name: "golem" }).last();
  await expect(last).toContainText("#205");
  await page.waitForTimeout(1800);
  await ask(page, MCP_ASK_COMMENT);
  const card = page.getByRole("group", { name: "Approval" });
  await expect(card).toBeVisible();
  await page.waitForTimeout(1800);
  await card.getByRole("button", { name: /Allow once/ }).click();
  await expect(page.getByRole("article", { name: "golem" }).last()).toContainText("Done.");
  await page.waitForTimeout(3000);
  await stop();
});
