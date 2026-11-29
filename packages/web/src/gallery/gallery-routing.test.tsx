import { render } from "@testing-library/react";
import { test } from "vitest";
import { ROUTING_CASES } from "../features/settings/routing-sample.ts";
import { Gallery } from "./gallery.tsx";
import { expectDrawn, resetThemeAfterEach, showTheme } from "./gallery-test-utils.ts";

resetThemeAfterEach();

// The words and the behaviour live in features/settings/routing.test.tsx; axe in gallery-axe.test.tsx.
test("the gallery's Routing page draws every state", () => {
  showTheme("slip");
  const { container } = render(<Gallery only="routing" />);
  expectDrawn(container, ROUTING_CASES.map(({ label }) => `Routing, ${label}`));
});
