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
    expect(within(screen.getByRole("complementary", { name: `Data, downloading, ${theme}` })).getByRole("progressbar", { name: "Download of bike_trips" }).getAttribute("aria-valuetext")).toBe("92 of 184 MB");
    expect(within(screen.getByRole("complementary", { name: `Data, downloading, ${theme}` })).getByRole("button", { name: "Cancel the download of bike_trips" })).toBeTruthy();
    expect(region("Source, URL, downloaded").getByText(/^⤓ Downloaded today 06:00 · 184 MB · refreshes every day$/)).toBeTruthy();
    expect(region("Source, URL, downloaded").getByRole("button", { name: /Refresh now/ })).toBeTruthy();
    expect(region("Source, URL, refresh failed").getByText("Refresh failed at 06:00: 404 Not Found. Showing the copy from yesterday 06:00.").getAttribute("role")).toBe("status");
    expect(region("Source, URL, downloading").getByRole("progressbar", { name: "Download of bike_trips" })).toBeTruthy();
    expect(region("Source, URL, downloading").getByRole("button", { name: "Cancel the download of bike_trips" })).toBeTruthy();
    expect(region("Source, URL, refreshing").getByRole("progressbar", { name: "Download of bike_trips" })).toBeTruthy();
    expect(region("Source, URL, settings").getByRole("radio", { name: "Every day" }).getAttribute("aria-checked")).toBe("true");
    expect(region("Add dialog, URL, checked").getByText("Parquet · 184 MB · data.example.org")).toBeTruthy();
    expect(region("Add dialog, URL, refused").getByRole("alert").textContent).toContain("Only https");
    expect(region("Add dialog, privacy, URL").getByRole("button", { name: "Download and add" })).toBeTruthy();
    expect(region("Add dialog, privacy, URL").getByRole("radio", { name: "Every day" }).getAttribute("aria-checked")).toBe("true");
    expect(region("Add dialog, privacy, database, add failed").getByRole("alert").textContent).toContain("password authentication failed");
    // A database that reads a snapshot: the age line with Take again, the live mark, the checklist with a table that is too big, and the switch.
    expect(region("Source, snapshot, read").getByText(/^▣ Snapshot taken today 14:00 · 2 tables · 138 MB · taken again every day$/)).toBeTruthy();
    expect(region("Source, snapshot, read").getByRole("button", { name: /Take again/ })).toBeTruthy();
    expect(region("Source, snapshot, read").getAllByText("live").length).toBeGreaterThan(0);
    expect(region("Source, snapshot, taking again").getByRole("progressbar", { name: "Snapshot of shop_db" }).getAttribute("aria-valuetext")).toBe("orders · 0 of 2 tables");
    expect(region("Source, snapshot, taking again").getByRole("button", { name: "Cancel the snapshot of shop_db" })).toBeTruthy();
    expect(region("Source, snapshot, take failed").getByText(/^The snapshot failed at 06:00/).getAttribute("role")).toBe("status");
    expect(region("Source, snapshot, server unreachable").getByText(/only the tables in the snapshot work/)).toBeTruthy();
    const taken = region("Source, snapshot, after a take");
    expect((taken.getByRole("checkbox", { name: /orders/ }) as HTMLInputElement).checked).toBe(true);
    const big = taken.getByRole("checkbox", { name: /events/ }) as HTMLInputElement;
    expect(big.checked).toBe(false);
    expect(big.disabled).toBe(true);
    expect(taken.getByText(/too big for a snapshot at the 2 GB cap/)).toBeTruthy();
    expect(taken.getByText("about 138 MB")).toBeTruthy();
    expect(taken.getByRole("radio", { name: "Snapshot" }).getAttribute("aria-checked")).toBe("true");
    expect(taken.getByText("taken today 14:00 · 2 tables · 138 MB")).toBeTruthy();
    expect(taken.getByRole("button", { name: "Delete snapshot" })).toBeTruthy();
    expect(region("Source, snapshot, not read").getByRole("radio", { name: "Live" }).getAttribute("aria-checked")).toBe("true");
    expect(region("Source, snapshot, not taken yet").getByRole("button", { name: "Take snapshot" })).toBeTruthy();
    expect(region("Source, snapshot, not taken yet").queryByRole("radio", { name: "Snapshot" })).toBeNull();
    expect(region("Source, snapshot, taking").getByRole("progressbar", { name: "Snapshot of shop_db" })).toBeTruthy();
    expect(region("Source, snapshot, delete").getByRole("alertdialog", { name: "Delete the snapshot" })).toBeTruthy();
    expect(region("Source, snapshot, tables not read").getByRole("alert").textContent).toContain("cannot reach the server");
    expect(within(screen.getByRole("complementary", { name: `Data, taking a snapshot, ${theme}` })).getByRole("progressbar", { name: "Snapshot of shop_db" })).toBeTruthy();
    unmount();
  }
});
