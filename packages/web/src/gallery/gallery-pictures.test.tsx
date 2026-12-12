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
});
