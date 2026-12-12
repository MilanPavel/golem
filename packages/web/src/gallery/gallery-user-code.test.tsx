import { render, screen } from "@testing-library/react";
import axe from "axe-core";
import { expect, test } from "vitest";
import { Gallery } from "./gallery.tsx";

test("the gallery's code in your message shows blocks, a fold and inline code, and passes axe", async () => {
  const { container } = render(<Gallery only="code-in-your-message" />);
  const folded = screen.getAllByRole("group", { name: "Your message: a block of 20 lines, folded" });
  expect(folded.length).toBeGreaterThan(0);
  expect(screen.getAllByRole("button", { name: "Show more" }).length).toBeGreaterThan(0);
  expect(screen.getAllByRole("button", { name: "Copy code" }).length).toBeGreaterThan(0);
  expect(container.querySelectorAll("[data-code-block]").length).toBeGreaterThan(4);
  expect(screen.getAllByText("pnpm test").length).toBeGreaterThan(0);
  const result = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
  expect(result.violations).toEqual([]);
});
