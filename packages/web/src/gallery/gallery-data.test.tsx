import { render, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { Gallery } from "./gallery.tsx";
import { expectDrawn, resetThemeAfterEach, showTheme } from "./gallery-test-utils.ts";

resetThemeAfterEach();

// What the panel, the tabs and the add dialog say is checked by features/data/data.test.tsx and queries.test.tsx;
// axe by gallery-axe.test.tsx. These check that every state is drawn, and the few things no other test checks.
test("the gallery's Data section draws the panel, each tab of a source, and the steps of the add dialog, in both themes", () => {
  for (const theme of ["slip", "kiln"] as const) {
    showTheme(theme);
    const { container, unmount } = render(<Gallery only="data" />);
    const region = (name: string) => within(screen.getByRole("region", { name: `${name}, ${theme}` }));
    expectDrawn(container, [
      `Data, ${theme}`,
      `Data, empty, ${theme}`,
      `Data, loading, ${theme}`,
      `Data, not available yet, ${theme}`,
      ...["Source, rows open", "Source, rows local", "Source, schema only", "Source, not trusted", "Source, notes", "Source, notes, not available yet", "Source, queries", "Source, queries, none", "Source, settings", "Source, settings, built in", "Source, settings, database"].map((name) => `${name}, ${theme}`),
      ...["Add dialog, kind", "Add dialog, files, checked", "Add dialog, files, not found", "Add dialog, database, tested", "Add dialog, database, not tested", "Add dialog, database, login can write", "Add dialog, database, could not connect", "Add dialog, privacy, files", "Add dialog, privacy, database, add failed"].map((name) => `${name}, ${theme}`),
    ]);
    // No other test checks the tabs of a source, the not trusted line, the Remove button of a source, the first step of the add dialog or its privacy and failure lines.
    expect(region("Source, rows local").getByRole("tab", { name: "Rows" })).toBeTruthy();
    expect(region("Source, schema only").getByRole("tab", { name: "Columns" }).getAttribute("aria-selected")).toBe("true");
    expect(region("Source, not trusted").getAllByText(/trust this folder to use it/).length).toBeGreaterThan(0);
    expect(region("Source, settings").getByRole("button", { name: "Remove source" })).toBeTruthy();
    expect(region("Add dialog, kind").getByRole("radio", { name: /Files or a folder/ })).toBeTruthy();
    expect(region("Add dialog, database, could not connect").getByRole("alert").textContent).toContain("password authentication failed");
    expect(region("Add dialog, privacy, files").getByText("suggested")).toBeTruthy();
    expect(region("Add dialog, privacy, database, add failed").getByRole("alert").textContent).toContain("password authentication failed");
    unmount();
  }
});
