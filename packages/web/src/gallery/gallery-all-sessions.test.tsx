import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { Gallery } from "./gallery.tsx";
import { expectAxeClean, expectDrawn, resetThemeAfterEach, showTheme } from "./gallery-test-utils.ts";

resetThemeAfterEach();

test("the gallery's All sessions section draws the full list, a filtered one, and the empty state", async () => {
  showTheme("slip");
  const { container } = render(<Gallery only="all-sessions" />);
  expectDrawn(container, ["All sessions, every session, slip", "All sessions, by folder, last 7 days, slip", "All sessions, nothing matches, slip"]);
  expect(screen.getAllByTestId("all-sessions-empty")).toHaveLength(1);
  // Axe reads the page by region, as the sections of the gallery do.
  await expectAxeClean(screen.getByRole("region", { name: "All sessions, every session, slip" }), { "landmark-unique": { enabled: false }, region: { enabled: false } });
});
