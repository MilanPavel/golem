import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, test } from "./fixtures.ts";
import { railConnected, startStack } from "./stack.ts";

// A workflow of 40 steps, run 60 times: the run's page and the Runs list are both long.
const WORKFLOW = `from golem.workflow import Run, workflow


def score(n: int) -> int:
    return n * 3 % 100


@workflow(inputs={}, title="Score many", description="Scores forty items.")
async def score_many(run: Run) -> str:
    for n in range(40):
        await run.step(f"Score item {n}", score, n)
    return "done"
`;

test.use({ viewport: { width: 1280, height: 710 } });

test("a long run scrolls in its own pane and the app frame stays put", async ({ page, rig }) => {
  const stack = await startStack(rig);
  const workflows = path.join(stack.home, "workflows");
  mkdirSync(workflows, { recursive: true });
  writeFileSync(path.join(workflows, "score_many.py"), WORKFLOW);
  const list = await stack.second.client.listWorkflows();
  const id = (list.workflows ?? []).find((w) => /score_many/.test(JSON.stringify(w)))?.id ?? "score_many";
  let last = "";
  for (let i = 0; i < 60; i++) last = (await stack.second.client.startWorkflow(id, {})).workflow_run_id;

  await page.goto(stack.gateway.url);
  await expect(railConnected(page)).toBeVisible();
  await page.goto(new URL(`/runs/${last}`, stack.gateway.url).href);
  await expect(page.locator('[data-screen="run"]')).toBeVisible();
  await page.getByRole("button", { name: "Runs", exact: true }).click();
  await expect(page.getByText("Score item 39").first()).toBeVisible({ timeout: 40_000 });
  await page.waitForTimeout(500);

  const shot = process.env.B106_SHOTS;
  const frame = async (name: string) => {
    await page.waitForTimeout(700);
    if (shot !== undefined) {
      mkdirSync(shot, { recursive: true });
      await page.screenshot({ path: path.join(shot, `${name}.png`) });
    }
    // The document never scrolls, and the rail reaches the window bottom.
    const m = await page.evaluate(() => ({
      docScroll: document.scrollingElement?.scrollTop ?? 0,
      docOver: (document.scrollingElement?.scrollHeight ?? 0) - window.innerHeight,
      rail: document.querySelector("nav")?.getBoundingClientRect().bottom ?? 0,
      inner: window.innerHeight,
    }));
    expect(m.docScroll, `${name}: document scrollTop`).toBe(0);
    expect(m.docOver, `${name}: document taller than window`).toBeLessThanOrEqual(0);
    expect(Math.round(m.rail), `${name}: rail bottom`).toBe(m.inner);
  };
  await frame("top");
  const pane = page.locator('[data-screen="run"]');
  await pane.hover();
  for (const [name, y] of [["middle", 0.5], ["end", 1]] as const) {
    await pane.evaluate((el, f) => el.scrollTo(0, (el.scrollHeight - el.clientHeight) * f), y);
    await page.mouse.wheel(0, name === "end" ? 5000 : 300);
    await page.waitForTimeout(300);
    await frame(name);
  }
});

test("the other full pages do not scroll the app frame either", async ({ page, rig }) => {
  const stack = await startStack(rig);
  const workflows = path.join(stack.home, "workflows");
  mkdirSync(workflows, { recursive: true });
  writeFileSync(path.join(workflows, "score_many.py"), WORKFLOW);
  await page.goto(stack.gateway.url);
  await expect(railConnected(page)).toBeVisible();
  for (const route of ["/workflows", "/data", "/routines", "/runs", "/settings"]) {
    await page.goto(new URL(route, stack.gateway.url).href);
    await expect(railConnected(page)).toBeVisible();
    await page.waitForTimeout(300);
    const over = await page.evaluate(() => (document.scrollingElement?.scrollHeight ?? 0) - window.innerHeight);
    expect(over, `${route}: document taller than window`).toBeLessThanOrEqual(0);
  }
});
