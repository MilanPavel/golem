import { render, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { Gallery } from "./gallery.tsx";
import { expectDrawn, resetThemeAfterEach, showTheme } from "./gallery-test-utils.ts";

resetThemeAfterEach();

// The last run of a query, its Remove, and its routine chips are checked by features/data/queries.test.tsx and
// query-routine.test.tsx; axe by gallery-axe.test.tsx. These check that every state is drawn, and the things no other test checks.
test("the gallery's saved queries section draws Save query, both dialogs, the tab with a run open, a failed run, the empty tab, the routine dialog, chips and Inbox posts, in both themes", () => {
  for (const theme of ["slip", "kiln"] as const) {
    showTheme(theme);
    const { container, unmount } = render(<Gallery only="data-saved-queries" />);
    const region = (name: string) => within(screen.getByRole("region", { name: `${name}, ${theme}` }));
    expectDrawn(
      container,
      [
        "Save query, on a chat result",
        "Save dialog",
        "Save dialog, name taken",
        "Queries tab, a run open",
        "Queries tab, remove asked",
        "Queries tab, empty",
        "Edit dialog, after Try",
        "Edit dialog, Try failed",
        "New query dialog",
        "Queries tab, with routines",
        "Routine dialog",
        "Routine dialog, new file",
        "Routine dialog, failed",
        "Chips on a query row",
        `Inbox post, rows, ${theme}`,
        `Inbox post, failed, ${theme}`,
      ].map((name) => (name.endsWith(theme) ? name : `${name}, ${theme}`)),
    );
    expect(region("Save query, on a chat result").getByRole("button", { name: /Save query/ })).toBeTruthy();
    expect((region("Save dialog").getByLabelText("Name") as HTMLInputElement).value).toBe("Spending by month");
    expect(region("Save dialog").getByText(/~\/\.golem\/data\/bank\/queries\.toml/)).toBeTruthy();
    expect(region("Save dialog, name taken").getByRole("alert").textContent).toContain('Replace "Spending by month"?');
    expect(region("Queries tab, a run open").getByText("Ran now · 11 rows · 38 ms")).toBeTruthy();
    expect(region("Queries tab, remove asked").getByRole("alertdialog", { name: "Remove Subscriptions" })).toBeTruthy();
    expect(region("Queries tab, empty").getByText(/A saved query is a named question/)).toBeTruthy();
    expect(region("Edit dialog, after Try").getByText("2 rows · 31 ms")).toBeTruthy();
    expect(region("Edit dialog, Try failed").getByRole("alert").textContent).toContain('"amout" not found');
    expect(region("Routine dialog").getByText('New routine for "Big payments this week"')).toBeTruthy();
    expect(region("Routine dialog, new file").getByText("~/Documents/bank")).toBeTruthy();
    expect(region("Routine dialog, failed").getByRole("alert")).toBeTruthy();
    expect(region("Chips on a query row").getAllByRole("button")).toHaveLength(3);
    expect(within(screen.getByRole("list", { name: `Inbox post, rows, ${theme}` })).getByText("IKEA PRAHA")).toBeTruthy();
    unmount();
  }
});
