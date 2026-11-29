import { render } from "@testing-library/react";
import { test } from "vitest";
import { CONTEXT_CASES } from "../features/settings/context-sample.ts";
import { Gallery } from "./gallery.tsx";
import { expectDrawn, resetThemeAfterEach, showTheme } from "./gallery-test-utils.ts";

resetThemeAfterEach();

// The words and the behaviour live in features/settings/context-section.test.tsx; axe in gallery-axe.test.tsx.
test("the gallery's Context page draws every state", () => {
  showTheme("slip");
  const { container } = render(<Gallery only="settings-context" />);
  expectDrawn(container, CONTEXT_CASES.map(({ label }) => `Context, ${label}`));
});
