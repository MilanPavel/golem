import { render, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { Gallery } from "./gallery.tsx";
import { expectDrawn, resetThemeAfterEach, showTheme } from "./gallery-test-utils.ts";

resetThemeAfterEach();

test("the gallery's Dictation section draws the button idle, listening and refused", () => {
  showTheme("slip");
  const { container } = render(<Gallery only="dictation" />);
  expectDrawn(container, ["Dictation idle, slip", "Dictation listening, slip", "Dictation not allowed, slip", "Dictation without a model, slip"]);
  expect(within(screen.getByRole("region", { name: "Dictation idle, slip" })).getByRole("button", { name: "Dictate" }).getAttribute("aria-pressed")).toBe("false");
  const listening = within(screen.getByRole("region", { name: "Dictation listening, slip" }));
  expect(listening.getByRole("button", { name: "Dictate" }).getAttribute("aria-pressed")).toBe("true");
  expect(listening.getByRole("status").textContent).toContain("Listening");
  expect(within(screen.getByRole("region", { name: "Dictation not allowed, slip" })).getByRole("status").textContent).toContain("System Settings");
});
