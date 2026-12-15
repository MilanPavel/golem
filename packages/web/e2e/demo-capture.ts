// What every web demo clip shares (`just demo-web`): the frame loop and the small steps of a
// recording. Playwright's own video is soft at small text sizes, and Chrome's headless screencast
// stays at CSS pixels. So a clip takes screenshots in a loop instead: sharp PNGs at twice the
// pixel density, each with its time. The frames and an ffmpeg concat list of a clip land in
// DEMO_FRAMES/<clip>. The pauses are for the viewer.

import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { hideTempHome } from "./demo-scenario.ts";
import { expect } from "./fixtures.ts";
import type { Rig } from "./harness.ts";
import { railConnected } from "./stack.ts";

const FRAMES = process.env.DEMO_FRAMES ?? path.resolve("test-results/demo/frames");

/** Starts taking frames. The returned function stops, and writes the frames and the concat list. */
export async function capture(page: Page, name: string): Promise<() => Promise<void>> {
  await hideTempHome(page);
  const dir = path.join(FRAMES, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const frames: { data: string; at: number }[] = [];
  // Without a clip, Chrome returns CSS pixels; scale 2 renders at twice the density.
  const { width, height } = page.viewportSize() ?? { width: 1200, height: 720 };
  const clip = { x: 0, y: 0, width, height, scale: 2 };
  let running = true;
  const loop = (async () => {
    while (running) {
      const at = performance.now() / 1000;
      const { data } = await cdp.send("Page.captureScreenshot", { format: "png", clip });
      frames.push({ data, at });
    }
  })();
  return async () => {
    running = false;
    await loop;
    const end = performance.now() / 1000;
    const lines = ["ffconcat version 1.0"];
    frames.forEach((frame, i) => {
      const file = `f${String(i).padStart(5, "0")}.png`;
      writeFileSync(path.join(dir, file), Buffer.from(frame.data, "base64"));
      const next = frames[i + 1]?.at ?? end;
      lines.push(`file ${file}`, `duration ${Math.max(next - frame.at, 0.001).toFixed(3)}`);
    });
    // The concat demuxer needs the last file twice for its duration to count.
    lines.push(`file f${String(frames.length - 1).padStart(5, "0")}.png`);
    writeFileSync(path.join(dir, "frames.txt"), `${lines.join("\n")}\n`);
  };
}

/** The folder a clip's sessions live in, named as it shows in the header. */
export function projectIn(rig: Rig, name: string): string {
  return path.join(realpathSync(rig.home()), name);
}

/** Opens the session's page with the details drawer closed, unless the clip wants it. */
export async function openSession(page: Page, url: string, id: string, options: { details: boolean }): Promise<void> {
  await page.goto(url);
  await expect(railConnected(page)).toBeVisible();
  await page.goto(new URL(`/s/${id}`, url).href);
  await expect(railConnected(page)).toBeVisible();
  const hide = page.locator("header").getByRole("button", { name: "Hide details" });
  if (!options.details && (await hide.isVisible())) await hide.click();
  await page.waitForTimeout(300);
}

/** Types the message the way a person would, then sends it. */
export async function ask(page: Page, text: string): Promise<void> {
  const composer = page.getByRole("textbox", { name: "Message" });
  await composer.click();
  await composer.pressSequentially(text, { delay: 38 });
  await page.waitForTimeout(500);
  await composer.press("Enter");
}
