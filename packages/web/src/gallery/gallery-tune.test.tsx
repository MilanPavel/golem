import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import { Gallery } from "./gallery.tsx";
import { DIALOG_RULES, expectAxeClean, resetThemeAfterEach, showTheme } from "./gallery-test-utils.ts";

resetThemeAfterEach();

/** The button that opens a story, found by its text: a page-wide role query over the whole gallery is too slow for CI. */
function storyButton(container: HTMLElement, name: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find((button) => button.textContent === name);
  if (found === undefined) throw new Error(`no story button ${name}`);
  return found;
}

// A Tune view opens in a dialog, which the section does not draw, so each one is opened here and checked with
// axe. What each shows is checked by features/models/model-dialog.test.tsx.
for (const label of [
  "Tune view",
  "Tune view, a model that is not the session's",
  "Tune view, try again",
  "Tune view, no question to try",
  "Tune view, chat running",
  "Tune view, a try streaming",
  "Tune view, a try done",
  "Tune view, a try failed",
  "Tune view, a thinking model",
  "Tune view, thinking levels",
]) {
  test(`the gallery's "${label}" opens and passes axe`, async () => {
    showTheme("slip");
    const user = userEvent.setup();
    const { container } = render(<Gallery only="model-dialog" />);
    await user.click(storyButton(container, `${label}, slip`));
    const dialog = await screen.findByRole("dialog", { name: "Choose a model" });
    expect(await screen.findAllByRole("slider")).not.toHaveLength(0);
    // No component test drives the fork of a try to a failed run, so this one stays.
    if (label === "Tune view, a try failed") expect(dialog.textContent).toContain("The model did not answer.");
    await expectAxeClean(dialog, DIALOG_RULES);
  });
}
