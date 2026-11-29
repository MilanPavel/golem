import { render } from "@testing-library/react";
import { test } from "vitest";
import { Gallery } from "./gallery.tsx";
import { expectDrawn, resetThemeAfterEach, showTheme } from "./gallery-test-utils.ts";

resetThemeAfterEach();

// The panel, the detail with its History and the empty state are checked by features/routines/routines.test.tsx; axe by gallery-axe.test.tsx.
test("the gallery's Routines section draws the panel, a detail, and the empty states", () => {
  showTheme("slip");
  const { container } = render(<Gallery only="routines" />);
  expectDrawn(container, ["Routines, slip", "Routines, empty, slip", "Routine detail, slip", "Routines, nothing set up, slip"]);
});
