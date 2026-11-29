import { render } from "@testing-library/react";
import { test } from "vitest";
import { FORM_CASES } from "../features/setup/sample.ts";
import { Gallery } from "./gallery.tsx";
import { expectDrawn, resetThemeAfterEach, showTheme } from "./gallery-test-utils.ts";

resetThemeAfterEach();

// The words and the behaviour live in features/settings/setup-form.test.tsx; axe in gallery-axe.test.tsx.
test("the gallery's Setup page draws every state", () => {
  showTheme("slip");
  const { container } = render(<Gallery only="setup-form" />);
  expectDrawn(container, FORM_CASES.map(({ label }) => `Setup, ${label}`));
});
