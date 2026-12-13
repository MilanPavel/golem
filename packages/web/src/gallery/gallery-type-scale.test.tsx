import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { Gallery } from "./gallery.tsx";
import { expectDrawn, resetThemeAfterEach, showTheme } from "./gallery-test-utils.ts";

resetThemeAfterEach();

test("the gallery's Text sizes section draws one reply at Small, Medium and Large", () => {
  showTheme("slip");
  const { container } = render(<Gallery only="type-scale" />);
  expectDrawn(container, ["Small (default), slip", "Medium, slip", "Large, slip"]);
  expect(screen.getByRole("region", { name: "Medium, slip" }).getAttribute("data-text-size")).toBe("m");
  expect(screen.getByRole("region", { name: "Small (default), slip" }).hasAttribute("data-text-size")).toBe(false);
});
