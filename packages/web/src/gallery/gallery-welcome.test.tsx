import { render } from "@testing-library/react";
import { test } from "vitest";
import { TOOLS_CASES } from "../features/setup/tools-sample.ts";
import { WELCOME_CASES } from "../features/welcome/sample.ts";
import { Gallery } from "./gallery.tsx";
import { expectDrawn, expectUniqueLandmarks, resetThemeAfterEach, showTheme } from "./gallery-test-utils.ts";

resetThemeAfterEach();

// The words and the behaviour of each state are checked by the tests of features/welcome and features/setup, and
// axe by the section tests in gallery-axe.test.tsx. These check that every state is drawn.
// The section's axe test cannot check that landmark names are unique, since every case draws the same ones, so each case is checked on its own.
test("the gallery's welcome page draws every case, with its own landmarks unique", async () => {
  showTheme("slip");
  const { container } = render(<Gallery only="welcome-page" />);
  const labels = WELCOME_CASES.map(({ label }) => `Welcome, ${label}`);
  expectDrawn(container, labels);
  for (const label of labels) await expectUniqueLandmarks(container.querySelector(`[aria-label="${label}"]`) as Element);
});

test("the gallery's Tools panel draws every case", () => {
  showTheme("slip");
  const { container } = render(<Gallery only="tools-panel" />);
  expectDrawn(container, TOOLS_CASES.map(({ label }) => label));
});

test("the gallery's empty screen draws the setup strip", () => {
  showTheme("slip");
  const { container } = render(<Gallery only="empty-screen" />);
  expectDrawn(container, ["Empty screen, setup left"]);
});
