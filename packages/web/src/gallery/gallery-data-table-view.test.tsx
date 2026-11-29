import { render, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { Gallery } from "./gallery.tsx";
import { expectDrawn, resetThemeAfterEach, showTheme } from "./gallery-test-utils.ts";

resetThemeAfterEach();

// The columns, the rows, the status line, the sort and the filters are checked by features/data/table-view.test.tsx;
// axe by gallery-axe.test.tsx. These check that every state is drawn, and the few things no other test checks.
test("the gallery's Data table view section draws the profile as a list and as cards, and the rows loading, sorted and filtered, and one row open, in both themes", () => {
  for (const theme of ["slip", "kiln"] as const) {
    showTheme(theme);
    const { container, unmount } = render(<Gallery only="data-table-view" />);
    expectDrawn(container, ["Profile, list", "Profile, cards", "Rows, loading", "Rows, first page", "Rows, sorted and filtered", "Rows, row detail"].map((name) => `${name}, ${theme}`));
    const list = within(screen.getByRole("region", { name: `Profile, list, ${theme}` }));
    // No other test checks the mini chart of a column or the count of its first value.
    expect(list.getByRole("img", { name: /^Age: .+ to .+/ })).toBeTruthy();
    expect(list.getByRole("button", { name: /^Survived 0 · no/ })).toBeTruthy();
    expect(within(screen.getByRole("region", { name: `Rows, first page, ${theme}` })).getByRole("status").textContent).toMatch(/^rows 1–\d+ of 891$/);
    unmount();
  }
});
