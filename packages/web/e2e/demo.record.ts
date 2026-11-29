// Records the three web UI demos: search, code and inbox. Run them with `just demo-web`, which
// encodes the frames of each one for the docs.
//
// The frame loop and the shared steps are in demo-capture.ts.

import { mkdirSync, realpathSync } from "node:fs";
import path from "node:path";

import {
  BRIEF_ROUTINE,
  RECEIPTS_ROUTINE,
  RUST_ASK_WEB,
  RUST_COMMAND,
  RUST_TITLE,
  SEARCH_TITLE,
  SEARCH_ASK,
  cargoEnv,
  demoConfig,
  dropReceipt,
  queueReceipts,
  queueRust,
  queueSearch,
  routineConfig,
  titleRun,
  runMorningBrief,
  startDemoDaemon,
  writeRustProject,
} from "./demo-scenario.ts";
import { ask, capture, openSession, projectIn } from "./demo-capture.ts";
import { startFakeModel } from "./fake-model.ts";
import { expect, test } from "./fixtures.ts";
import { startGateway, startSecondClient, writeConfig } from "./harness.ts";

test.use({ viewport: { width: 1200, height: 720 }, colorScheme: "light" });

test("record the search demo", async ({ page, rig }) => {
  const model = rig.own(await startFakeModel());
  const home = rig.home();
  writeConfig(home, demoConfig(model));
  rig.own(await startDemoDaemon(home, { cannedWeb: true }));
  const gateway = rig.own(await startGateway(home));
  const second = rig.own(await startSecondClient(home));

  const folder = path.join(projectIn(rig, "notes"));
  mkdirSync(folder, { recursive: true });
  const { session_id: id } = await second.client.createSession({ cwd: folder });
  await second.client.renameSession(id, SEARCH_TITLE);
  queueSearch(model);
  await openSession(page, gateway.url, id, { details: false });

  const stop = await capture(page, "search");
  await page.waitForTimeout(800);
  await ask(page, SEARCH_ASK);

  const answer = page.getByRole("article", { name: "golem" }).last();
  await expect(answer).toContainText("Naive Set Theory");
  await page.waitForTimeout(1500);

  // A chip: the card opens with the title, the snippet, and that golem read the page.
  const chip = answer.getByRole("link", { name: /Source: plato\.stanford\.edu/ }).first();
  await chip.scrollIntoViewIfNeeded();
  await chip.hover();
  await expect(page.getByRole("dialog", { name: "Source" })).toBeVisible();
  await page.waitForTimeout(2200);
  await page.mouse.move(600, 40);
  await expect(page.getByRole("dialog", { name: "Source" })).toBeHidden();
  await page.waitForTimeout(400);

  // The Sources button: what was read, and what the answer cites.
  await page.getByRole("button", { name: /\d sources?$/ }).click();
  await expect(page.getByRole("region", { name: "Sources" })).toBeVisible();
  await page.waitForTimeout(2500);
  await stop();
});

test("record the inbox demo", async ({ page, rig }) => {
  const model = rig.own(await startFakeModel());
  const home = rig.home();
  const fakeHome = realpathSync(rig.home());
  const watched = path.join(fakeHome, "Receipts");
  const notes = path.join(fakeHome, "notes");
  const work = path.join(fakeHome, "work");
  mkdirSync(watched, { recursive: true });
  mkdirSync(notes, { recursive: true });
  mkdirSync(work, { recursive: true });
  writeConfig(home, demoConfig(model, "qwen3:30b", routineConfig(watched, work)));
  rig.own(await startDemoDaemon(home, { cannedWeb: true }));
  const gateway = rig.own(await startGateway(home));
  const second = rig.own(await startSecondClient(home));

  // A past run, so Runs has two rows: the scheduled routine ran once, from the real routine.run.
  await runMorningBrief(model, second);
  // The chat you are in when the receipt arrives: a finished search, asked off camera.
  const { session_id: id } = await second.client.createSession({ cwd: notes });
  await second.client.renameSession(id, SEARCH_TITLE);
  queueSearch(model);
  await openSession(page, gateway.url, id, { details: false });
  await ask(page, SEARCH_ASK);
  await expect(page.getByRole("article", { name: "golem" }).last()).toContainText("Naive Set Theory");
  await expect(page.getByRole("button", { name: /\d sources?$/ })).toBeVisible();
  await page.waitForTimeout(500);
  queueReceipts(model);
  // The folder watch has taken its first listing, so a file dropped now is new.
  await page.waitForTimeout(2500);

  const stop = await capture(page, "inbox");
  await page.waitForTimeout(1200);

  // A receipt lands in the watched folder. The routine fires by itself and stops at an approval.
  dropReceipt(watched);
  await titleRun(second, RECEIPTS_ROUTINE, "Receipts to CSV");
  const inbox = page.getByRole("button", { name: /^Inbox, 1 waiting/ });
  await expect(inbox).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(2200);

  await inbox.click();
  const waiting = page.getByRole("list", { name: "Inbox" });
  await expect(waiting).toBeVisible();
  await page.waitForTimeout(3000);
  await waiting.getByRole("button", { name: /^Allow once/ }).click();
  await expect(page.getByText("Nothing is waiting for you.")).toBeVisible();
  await page.waitForTimeout(1200);

  await page.getByRole("button", { name: "Runs" }).click();
  await page.waitForTimeout(1200);
  await page.getByRole("link", { name: /Open Runs/ }).click();
  await expect(page.getByText(RECEIPTS_ROUTINE).first()).toBeVisible();
  await expect(page.getByText(BRIEF_ROUTINE).first()).toBeVisible();
  await page.waitForTimeout(2000);
  // The finished run opens as its session: the answer, and what it did.
  await page.getByRole("main").getByText(/Added 1 row to receipts\.csv/).first().click();
  await expect(page.getByRole("article", { name: "golem" }).last()).toContainText("receipts.csv");
  await page.waitForTimeout(3500);
  await stop();
});

test("record the code demo", async ({ page, rig }) => {
  const model = rig.own(await startFakeModel());
  const home = rig.home();
  writeConfig(home, demoConfig(model, "qwen3-coder:30b"));
  rig.own(await startDemoDaemon(home, { env: cargoEnv() }));
  const gateway = rig.own(await startGateway(home));
  const second = rig.own(await startSecondClient(home));

  const project = writeRustProject(projectIn(rig, "rust-hello"));
  const { session_id: id } = await second.client.createSession({ cwd: project });
  await second.client.renameSession(id, RUST_TITLE);
  queueRust(model);
  await openSession(page, gateway.url, id, { details: true });
  await page.getByRole("tab", { name: /^Changes/ }).click();

  const stop = await capture(page, "code");
  await page.waitForTimeout(800);
  await ask(page, RUST_ASK_WEB);

  const card = page.getByRole("group", { name: "Approval" });
  // Each write: the diff stays up long enough to read, then it is allowed once.
  await expect(card).toBeVisible();
  await page.waitForTimeout(1800);
  await card.getByRole("button", { name: /Allow once/ }).click();
  await expect(card.getByText("src/main.rs", { exact: true })).toBeVisible();
  await page.waitForTimeout(2200);
  await card.getByRole("button", { name: /Allow once/ }).click();
  // The run: the command, then allowed.
  await expect(card.getByText(RUST_COMMAND)).toBeVisible();
  await page.waitForTimeout(2000);
  await card.getByRole("button", { name: /Allow once/ }).click();

  await expect(page.getByRole("article", { name: "golem" }).last()).toContainText("Hello, world!");
  await page.waitForTimeout(1500);
  // The panel ends on the change that matters: the greet function and its test.
  const row = (file: string) => page.locator(`li[data-path="${file}"] button[aria-expanded]`).first();
  await row("Cargo.toml").click();
  await row("src/main.rs").click();
  await page.waitForTimeout(3500);
  await stop();
});
