// Records the workflows demo: `just demo-web workflows`. A monthly invoice summary: open the
// workflow, run it, watch the steps finish on the path, approve the note in the run, come back to the workflow.
// The frame loop is in demo-capture.ts.

import { realpathSync } from "node:fs";

import { capture } from "./demo-capture.ts";
import { demoConfig, startDemoDaemon } from "./demo-scenario.ts";
import { INVOICES_MONTH, INVOICES_REVIEW_ASK, INVOICES_TITLE, queueNote, writeInvoices } from "./demo-workflows-scenario.ts";
import { startFakeModel } from "./fake-model.ts";
import { expect, test } from "./fixtures.ts";
import { startGateway, startSecondClient, writeConfig } from "./harness.ts";
import { railConnected } from "./stack.ts";

test.use({ viewport: { width: 1200, height: 720 }, colorScheme: "light" });

test("record the workflows demo", async ({ page, rig }) => {
  const model = rig.own(await startFakeModel());
  const home = rig.home();
  const fakeHome = realpathSync(home);
  writeInvoices(home, fakeHome);
  writeConfig(home, demoConfig(model, "qwen3:30b"));
  // The workflow reads `~/invoices`: the daemon's home is the demo's own.
  rig.own(await startDemoDaemon(home, { env: { HOME: fakeHome } }));
  const gateway = rig.own(await startGateway(home));
  rig.own(await startSecondClient(home));
  queueNote(model);

  await page.goto(gateway.url);
  await expect(railConnected(page)).toBeVisible();

  page.setDefaultTimeout(20_000);
  const stop = await capture(page, "workflows");
  try {
    await page.waitForTimeout(800);

    await page.getByRole("button", { name: "Workflows" }).click();
    await page.waitForTimeout(1200);
    await page.getByRole("link", { name: INVOICES_TITLE }).first().click();
    await page.waitForTimeout(2600);

    await page.getByRole("button", { name: /^Run…/ }).first().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await page.waitForTimeout(600);
    const folder = dialog.getByRole("textbox", { name: /^folder/ });
    await folder.pressSequentially("~/invoices", { delay: 45 });
    const month = dialog.getByRole("textbox", { name: /^month/ });
    await month.pressSequentially(INVOICES_MONTH, { delay: 45 });
    await page.waitForTimeout(800);
    await dialog.getByRole("button", { name: "Run", exact: true }).click();

    // The steps tick off on the path, then the run waits for you with its draft.
    const waits = page.getByText("Waits for you").first();
    await expect(waits).toBeVisible({ timeout: 40_000 });
    await waits.scrollIntoViewIfNeeded();
    await page.waitForTimeout(2400);
    await page.getByRole("button", { name: /^Open the run/ }).click();
    await expect(page.getByText(INVOICES_REVIEW_ASK).first()).toBeVisible();
    await page.waitForTimeout(3000);
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(page.getByText("done", { exact: true }).first()).toBeVisible();
    await page.waitForTimeout(2200);
    // Back on the workflow: every step on the path is done, next to the code it came from.
    await page.goBack();
    await expect(page.getByRole("button", { name: /^Run…/ }).first()).toBeVisible();
    await page.waitForTimeout(3800);
  } finally {
    await stop();
  }
});
