import { render } from "@testing-library/react";
import { test } from "vitest";
import { TOOLS_CASES } from "../features/setup/tools-sample.ts";
import { WELCOME_CASES } from "../features/welcome/sample.ts";
import { Gallery } from "./gallery.tsx";
import { expectDrawn, resetThemeAfterEach, showTheme } from "./gallery-test-utils.ts";

resetThemeAfterEach();

// The words and the behaviour of each state are checked by the tests of features/welcome and features/setup, and
// axe by the section tests in gallery-axe.test.tsx. These check that every state is drawn.
test("the gallery's welcome page draws every case", () => {
  showTheme("slip");
  const { container } = render(<Gallery only="welcome-page" />);
  expectDrawn(container, WELCOME_CASES.map(({ label }) => `Welcome, ${label}`));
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
