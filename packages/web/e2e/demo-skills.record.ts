// Records the skills demo (`record the skills demo`): the skill is listed in Settings, then a
// request for release notes loads it, its script runs after an approval, and the notes arrive in
// the project's format. See demo-skills-scenario.ts.

import { mkdirSync, realpathSync } from "node:fs";
import path from "node:path";

import { ask, capture, openSession } from "./demo-capture-b.ts";
import { demoConfig, startDemoDaemon } from "./demo-scenario.ts";
import { queueSkills, SKILLS_ASK, SKILLS_TITLE, writeTidepool } from "./demo-skills-scenario.ts";
import { startFakeModel } from "./fake-model.ts";
import { expect, test } from "./fixtures.ts";
import { startGateway, startSecondClient, writeConfig } from "./harness.ts";

test.use({ viewport: { width: 1200, height: 720 }, colorScheme: "light" });

test("record the skills demo", async ({ page, rig }) => {
  const model = rig.own(await startFakeModel());
  const home = rig.home();
  const fakeHome = realpathSync(home);
  const project = path.join(fakeHome, "tidepool");
  mkdirSync(project, { recursive: true });
  writeTidepool(project);
  writeConfig(home, demoConfig(model, "qwen3:30b", ["", `trusted_projects = ["${project}"]`]));
  rig.own(await startDemoDaemon(home, { env: { HOME: fakeHome } }));
  const gateway = rig.own(await startGateway(home));
  const second = rig.own(await startSecondClient(home));

  const { session_id: id } = await second.client.createSession({ cwd: project });
  await second.client.renameSession(id, SKILLS_TITLE);
  queueSkills(model);
  await openSession(page, gateway.url, id);

  const stop = await capture(page, "skills");
  await page.waitForTimeout(800);

  // Settings, Skills: the skill golem found in this project.
  await page.getByRole("navigation", { name: "Sidebar rail" }).getByRole("button", { name: "Settings" }).click();
  await page.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Skills" }).click();
  await expect(page.getByText("release-notes").first()).toBeVisible();
  await page.waitForTimeout(3200);

  // Back to the chat.
  await page.getByRole("button", { name: "Back" }).click();
  await page.waitForTimeout(600);
  await ask(page, SKILLS_ASK);

  const card = page.getByRole("group", { name: "Approval" });
  await expect(card).toBeVisible();
  await page.waitForTimeout(3200);
  await card.getByRole("button", { name: /Allow once/ }).click();

  const answer = page.getByRole("article", { name: "golem" }).last();
  await expect(answer).toContainText("### Fixed".replace("### ", ""));
  await page.waitForTimeout(5500);
  await stop();
});
