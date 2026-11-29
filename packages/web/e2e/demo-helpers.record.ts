// Records the helpers demo: `just demo-web helpers`. The lead hands three changes to three
// workers, each in its own copy of the project; the Changes tab shows each worker's diff and
// checks, and you apply the ones that pass. The frame loop is in demo-capture.ts.

import { realpathSync } from "node:fs";
import path from "node:path";

import { ask, capture, openSession } from "./demo-capture.ts";
import { cargoEnv, demoConfig, startDemoDaemon } from "./demo-scenario.ts";
import { HELPERS_ASK, HELPERS_TITLE, startRoutedModel, writeTally } from "./demo-helpers-scenario.ts";
import { expect, test } from "./fixtures.ts";
import { startGateway, startSecondClient, writeConfig } from "./harness.ts";

test.use({ viewport: { width: 1200, height: 720 }, colorScheme: "light" });

test("record the helpers demo", async ({ page, rig }) => {
  const model = rig.own(await startRoutedModel());
  const home = rig.home();
  // The helpers ask for a model by wish, and golem would find the Ollama of this Mac: name the
  // scripted one for them, and point Ollama at a closed port.
  writeConfig(
    home,
    demoConfig(model, "qwen3-coder:30b", [
      "",
      "[ollama]",
      "start = false",
      "",
      "[providers.ollama]",
      'base_url = "http://127.0.0.1:9"',
      "",
      "[agents.worker]",
      'model = "openai_compat/qwen3-coder:30b"',
    ]),
  );
  rig.own(await startDemoDaemon(home, { env: cargoEnv() }));
  const gateway = rig.own(await startGateway(home));
  const second = rig.own(await startSecondClient(home));

  const project = writeTally(path.join(realpathSync(home), "tally"));
  const { session_id: id } = await second.client.createSession({ cwd: project });
  await second.client.renameSession(id, HELPERS_TITLE);
  await openSession(page, gateway.url, id, { details: true });
  await page.getByRole("tab", { name: /^Changes/ }).click();

  page.setDefaultTimeout(30_000);
  const stop = await capture(page, "helpers");
  try {
    await page.waitForTimeout(800);
    await ask(page, HELPERS_ASK);
    // Three helpers work at once, each in its own copy; the Changes tab gets a block for each.
    await expect(page.getByText("3 helpers").first()).toBeVisible();
    const green = page.getByRole("button", { name: /^Apply the 2 green/ });
    await expect(green).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole("article", { name: "golem" }).last()).toContainText("Two of the three");
    await page.waitForTimeout(2000);
    // One diff to read, then the two that pass are applied together.
    await page.getByRole("button", { name: "View" }).first().click();
    await page.waitForTimeout(2800);
    await green.click();
    await expect(page.getByText("Applied").first()).toBeVisible();
    await page.waitForTimeout(800);
    // Back to the top of the panel: the two applied workers, and the one left in its copy.
    await page.getByText("2 applied", { exact: false }).first().evaluate((el) => {
      for (let node: Element | null = el; node !== null; node = node.parentElement) node.scrollTop = 0;
    });
    await page.waitForTimeout(3500);
  } finally {
    await stop();
  }
});
