import { render, screen } from "@testing-library/react";
import { test } from "vitest";
import { GET_CASES, IDLE_SETUP, MODELS_CASES, NO_ACTIONS, NO_PULLS, SHEET_CASES } from "../features/settings/models/models-sample.ts";
import { ModelsView } from "../features/settings/models/models-view.tsx";
import { Gallery } from "./gallery.tsx";
import { DIALOG_RULES, expectAxeClean, expectDrawn, resetThemeAfterEach, showTheme } from "./gallery-test-utils.ts";

resetThemeAfterEach();

// The words and the behaviour live in features/settings/models.test.tsx and features/settings/models/*.test.tsx;
// axe on the pages in gallery-axe.test.tsx.
test("the gallery's Models and Get models pages draw every state", () => {
  showTheme("slip");
  const { container } = render(<Gallery only="settings-models" />);
  expectDrawn(container, [...MODELS_CASES.map(({ label }) => `Models, ${label}`), ...GET_CASES.map(({ label }) => `Get models, ${label}`)]);
});

// A sheet opens in a dialog, which the section does not draw: one test per sheet, since axe is slow in jsdom.
for (const { label, props } of SHEET_CASES) {
  test(`the "${label}" sheet of Models passes axe`, async () => {
    showTheme("slip");
    render(<ModelsView {...props} pulls={NO_PULLS} setup={IDLE_SETUP} actions={NO_ACTIONS} />);
    const sheet = await screen.findByRole("dialog");
    await expectAxeClean(sheet, DIALOG_RULES);
  });
}
