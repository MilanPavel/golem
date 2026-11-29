// Records the data demo (`record the data demo`): add a folder of CSV files as a source, see its
// tables, then ask a question and get the SQL, a table and one sentence. See demo-capture-b.ts.

import { mkdirSync, realpathSync } from "node:fs";
import path from "node:path";

import { ask, capture, openSession } from "./demo-capture-b.ts";
import { DATA_ASK, DATA_FOLDER, DATA_SOURCE, DATA_TITLE, queueData, writeShopData } from "./demo-data-scenario.ts";
import { demoConfig, startDemoDaemon } from "./demo-scenario.ts";
import { startFakeModel } from "./fake-model.ts";
import { expect, test } from "./fixtures.ts";
import { startGateway, startSecondClient, writeConfig } from "./harness.ts";

test.use({ viewport: { width: 1200, height: 720 }, colorScheme: "light" });

test("record the data demo", async ({ page, rig }) => {
  const model = rig.own(await startFakeModel());
  const home = rig.home();
  const fakeHome = realpathSync(home);
  writeConfig(home, demoConfig(model));
  writeShopData(fakeHome);
  // HOME is the clip's home, so ~/shop-data is the folder the files are in.
  rig.own(await startDemoDaemon(home, { env: { HOME: fakeHome } }));
  const gateway = rig.own(await startGateway(home));
  const second = rig.own(await startSecondClient(home));

  const folder = path.join(fakeHome, "shop");
  mkdirSync(folder, { recursive: true });
  const { session_id: id } = await second.client.createSession({ cwd: folder });
  await second.client.renameSession(id, DATA_TITLE);
  queueData(model);
  await openSession(page, gateway.url, id);

  const stop = await capture(page, "data");
  await page.waitForTimeout(900);

  // The Data rail: no sources yet. Add the folder.
  await page.getByRole("navigation", { name: "Sidebar rail" }).getByRole("button", { name: "Data" }).click();
  await page.waitForTimeout(900);
  await page.getByRole("button", { name: /Add$/ }).click();
  const dialog = page.getByRole("dialog", { name: "Add a source" });
  await expect(dialog).toBeVisible();
  await page.waitForTimeout(900);
  await dialog.getByRole("button", { name: "Next" }).click();
  const where = dialog.getByRole("textbox").first();
  await where.click();
  await where.pressSequentially(DATA_FOLDER, { delay: 45 });
  await dialog.getByRole("button", { name: "Check" }).click();
  await expect(dialog.getByText(/orders/).first()).toBeVisible();
  await page.waitForTimeout(1800);
  await dialog.getByRole("button", { name: "Next" }).click();
  await page.waitForTimeout(900);
  const name = dialog.getByRole("textbox", { name: /Name/ });
  await name.fill(DATA_SOURCE);
  await page.waitForTimeout(500);
  // The rows are the shop's own and the model is local: open, so the model reads the result.
  await dialog.getByRole("radio", { name: /rows open/ }).click();
  await page.waitForTimeout(900);
  await dialog.getByRole("button", { name: "Add source" }).click();

  // The source page: its tables and columns.
  await expect(page.getByRole("heading", { name: DATA_SOURCE })).toBeVisible();
  await page.getByRole("tab", { name: "Columns" }).click();
  await page.waitForTimeout(3000);

  // Back to the chat, and the question.
  await page.getByRole("navigation", { name: "Sidebar rail" }).getByRole("button", { name: "Sessions" }).click();
  await page.getByRole("link", { name: new RegExp(DATA_TITLE) }).first().click();
  await page.waitForTimeout(600);
  await ask(page, DATA_ASK);

  const answer = page.getByRole("article", { name: "golem" }).last();
  await expect(answer).toContainText("Mila Horak");
  await page.waitForTimeout(2200);
  await answer.getByRole("button", { name: /2 tools/ }).click();
  await page.waitForTimeout(1000);
  await answer.getByRole("button", { name: /data_query/ }).click();
  await page.waitForTimeout(4000);
  await stop();
});
