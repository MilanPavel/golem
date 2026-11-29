import axe from "axe-core";
import { afterEach, expect } from "vitest";

/** The end of the latest axe run, whether it passed or failed. */
let lastRun: Promise<void> = Promise.resolve();

/** A dialog is not a page, so it has no landmarks to check. */
export const DIALOG_RULES = { region: { enabled: false } };

/**
 * Axe on one node. A dialog test runs it on the dialog, not on the whole gallery: axe reads computed
 * styles node by node, which is slow in jsdom, so the time grows with the size of the tree.
 */
export async function expectAxeClean(node: Element, extraRules: Record<string, { enabled: boolean }> = {}): Promise<void> {
  // jsdom does not compute colors, so contrast cannot be checked here.
  // tokens.test.ts checks every text and background pair in both themes.
  await expectNoViolations(node, { rules: { "color-contrast": { enabled: false }, ...extraRules } });
}

/**
 * Only the rule that wants each landmark name to be unique, on one node. A section's axe test turns it off where the
 * section draws the same landmark in several states, so the states are checked one by one with this, which is cheap.
 */
export async function expectUniqueLandmarks(node: Element): Promise<void> {
  await expectNoViolations(node, { runOnly: { type: "rule", values: ["landmark-unique"] } });
}

async function expectNoViolations(node: Element, options: axe.RunOptions): Promise<void> {
  // axe-core refuses to start while a run is active, and a test that timed out leaves its run going. Wait for
  // the previous run to end, so one slow section is one failure and not a chain of "Axe is already running".
  const previous = lastRun;
  const run = (async () => {
    await previous;
    return axe.run(node, { resultTypes: ["violations"], ...options });
  })();
  lastRun = run.then(
    () => undefined,
    () => undefined,
  );
  const results = await run;
  expect(results.violations).toEqual([]);
}

/** `initialView()` in gallery.tsx reads `?theme=`, so a test renders one theme and its buttons stay unique. */
export function showTheme(theme: "slip" | "kiln"): void {
  history.replaceState(null, "", `?theme=${theme}`);
}

/** Call once per test file: puts the URL back after each test. */
export function resetThemeAfterEach(): void {
  afterEach(() => {
    history.replaceState(null, "", location.pathname);
  });
}

/** Every label is the `aria-label` of a story the rendered section draws. A section's axe test checks the stories; this checks that none is missing. */
export function expectDrawn(container: Element, labels: readonly string[]): void {
  const drawn = new Set([...container.querySelectorAll("[aria-label]")].map((node) => node.getAttribute("aria-label")));
  expect(
    labels.filter((label) => !drawn.has(label)),
    "stories the section does not draw",
  ).toEqual([]);
}
