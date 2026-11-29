import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { test } from "vitest";
import { Gallery } from "./gallery.tsx";
import { DIALOG_RULES, expectAxeClean, resetThemeAfterEach, showTheme } from "./gallery-test-utils.ts";

resetThemeAfterEach();

const palettes = [
  ["Palette, all commands", "Commands"],
  ["Palette, filtered", "Commands"],
  ["Palette, Send row", "Commands"],
  ["Palette, no composer", "Commands"],
  ["Key list", "Keys"],
] as const;

// The palette opens in a dialog, which the section does not draw. What each shows is checked by features/palette/palette.test.tsx.
for (const [label, name] of palettes) {
  test(`the gallery's ${label} opens and passes axe`, async () => {
    showTheme("slip");
    const user = userEvent.setup();
    render(<Gallery only="command-palette-and-keys" />);
    await user.click(screen.getByRole("button", { name: `${label}, slip` }));
    const dialog = await screen.findByRole("dialog", { name });
    await expectAxeClean(dialog, DIALOG_RULES);
  });
}
