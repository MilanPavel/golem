import { render, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { Gallery } from "./gallery.tsx";
import { expectDrawn, resetThemeAfterEach, showTheme } from "./gallery-test-utils.ts";

resetThemeAfterEach();

test("the gallery's Pictures section draws the tile rows and the picture of the transcript", () => {
  showTheme("slip");
  const { container } = render(<Gallery only="pictures" />);
  expectDrawn(container, ["One tile, slip", "A ready, an uploading and a failed tile, slip", "Many tiles, the row scrolls, slip", "Picture in the transcript, slip"]);
  const three = within(screen.getByRole("region", { name: "A ready, an uploading and a failed tile, slip" }));
  expect(three.getAllByRole("listitem")).toHaveLength(3);
  expect(three.getByText("larger than 20 MB")).toBeTruthy();
  expect(within(screen.getByRole("region", { name: "Many tiles, the row scrolls, slip" })).getAllByRole("listitem")).toHaveLength(9);
  expect(screen.getByRole("region", { name: "Picture in the transcript, slip" })).toBeTruthy();
  const kinds = within(screen.getByRole("region", { name: "Code, log and table files, slip" }));
  expect(kinds.getByRole("listitem", { name: "server.log, log · 48 KB · 1,204 lines" })).toBeTruthy();
  expect(kinds.getAllByRole("button", { name: "Add as a data source" })).toHaveLength(1);
  const table = within(screen.getByRole("region", { name: "A table, with Add as a data source, slip" }));
  expect(table.getByRole("button", { name: "Add as a data source" })).toBeTruthy();
  const states = within(screen.getByRole("region", { name: "A file uploading, one failed, one with a long name, slip" }));
  expect(states.getByRole("progressbar", { name: "Uploading analysis.py" })).toBeTruthy();
  expect(states.getByRole("button", { name: "Retry" })).toBeTruthy();
  expect(within(screen.getByRole("region", { name: "Pictures and files in one row, it scrolls, slip" })).getAllByRole("listitem")).toHaveLength(5);
  const rows = within(screen.getByRole("region", { name: "Files in the transcript, slip" }));
  expect(rows.getAllByRole("group")).toHaveLength(5);
  expect(rows.getByText("no longer available")).toBeTruthy();
  expect(rows.getByText("the model got the columns and the first 20 rows; it reads the rest in pages")).toBeTruthy();
  expect(within(rows.getByRole("group", { name: /^rows\.csv/ })).getByRole("button", { name: "Add as a data source" })).toBeTruthy();
  expect(rows.getAllByRole("button", { name: "Add as a data source" })).toHaveLength(1);
  expect(within(screen.getByRole("region", { name: "Pictures and files together in the transcript, slip" })).getAllByRole("listitem")).toHaveLength(3);
  const aged = within(screen.getByRole("region", { name: "Older picture sent as words, slip" }));
  expect(aged.getByText("sent as words now")).toBeTruthy();
  expect(aged.getByRole("button", { name: "Look again" })).toBeTruthy();
  const asked = within(screen.getByRole("region", { name: "Older picture asked to look again, slip" }));
  expect(asked.getByText("will be sent in full with your next message")).toBeTruthy();
  expect(asked.queryByRole("button", { name: "Look again" })).toBeNull();
});
