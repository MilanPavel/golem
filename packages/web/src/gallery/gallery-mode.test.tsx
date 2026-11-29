import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { test } from "vitest";
import { Gallery } from "./gallery.tsx";
import { DIALOG_RULES, expectAxeClean, resetThemeAfterEach, showTheme } from "./gallery-test-utils.ts";

resetThemeAfterEach();

// The menu is closed in the section, so it is opened here. The chips and the four modes are checked by the mode chip's own tests.
test(`the gallery's mode menu opens and passes axe`, async () => {
  showTheme("slip");
  const user = userEvent.setup();
  render(<Gallery only="dock" />);
  await user.click(screen.getByRole("button", { name: "Permission mode: careful. Change it." }));
  await expectAxeClean(await screen.findByRole("menu"), DIALOG_RULES);
});
