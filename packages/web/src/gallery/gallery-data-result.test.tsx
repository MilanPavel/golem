import { render, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { Gallery } from "./gallery.tsx";
import { expectDrawn, resetThemeAfterEach, showTheme } from "./gallery-test-utils.ts";

resetThemeAfterEach();

// The table, the pages, the sort, the charts, the export form and its approval are checked by features/data/result.test.tsx,
// table-view.test.tsx and features/approval/approval-bar.test.tsx; axe by gallery-axe.test.tsx.
// These check that every state is drawn, and the few things no other test checks.
test("the gallery's Data result section draws the table, a page, a sort, both charts, the withheld line, the export form and its approval, and the add-on, in both themes", () => {
  for (const theme of ["slip", "kiln"] as const) {
    showTheme(theme);
    const { container, unmount } = render(<Gallery only="data-result" />);
    const region = (name: string) => within(screen.getByRole("region", { name: `${name}, ${theme}` }));
    expectDrawn(
      container,
      [
        "Result, table",
        "Result, paged",
        "Result, sorted",
        "Result, chart bar",
        "Result, chart line",
        "Result, rows withheld",
        "Result, truncated",
        "Result, empty",
        "Result, page failed",
        "Add-on to download",
        "Export, start",
        "Export, Excel needs the add-on",
        "Export, file exists",
        "Export, written",
        "Export approval",
      ].map((name) => `${name}, ${theme}`),
    );
    expect(region("Result, rows withheld").getByText(/shown to the user\./)).toBeTruthy();
    expect(region("Result, page failed").getByRole("alert")).toBeTruthy();
    expect((region("Export, start").getByLabelText("Path") as HTMLInputElement).value).toBe("~/Downloads/bank-2026-11-26.csv");
    unmount();
  }
});
