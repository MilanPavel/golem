import { render } from "@testing-library/react";
import { test } from "vitest";
import { ROUTING_CASES } from "../features/settings/routing-sample.ts";
import { Gallery } from "./gallery.tsx";
import { expectDrawn, expectUniqueLandmarks, resetThemeAfterEach, showTheme } from "./gallery-test-utils.ts";

resetThemeAfterEach();

// The words and the behaviour live in features/settings/routing.test.tsx; axe in gallery-axe.test.tsx. That test cannot
// check that landmark names are unique, since every state draws the same ones, so each state is checked on its own here.
test("the gallery's Routing page draws every state, with its own landmarks unique", async () => {
  showTheme("slip");
  const { container } = render(<Gallery only="routing" />);
  const labels = ROUTING_CASES.map(({ label }) => `Routing, ${label}`);
  expectDrawn(container, labels);
  for (const label of labels) await expectUniqueLandmarks(container.querySelector(`[aria-label="${label}"]`) as Element);
});
