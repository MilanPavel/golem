import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import { Gallery } from "./gallery.tsx";
import { expectDrawn, resetThemeAfterEach, showTheme } from "./gallery-test-utils.ts";

resetThemeAfterEach();

test("the gallery's Pasted text section draws the tiles, the sent tile and the dialog", async () => {
  showTheme("slip");
  const user = userEvent.setup();
  const { container } = render(<Gallery only="pasted-text" />);
  expectDrawn(container, ["A pasted text, slip", "A pasted code, an uploading one and a refused one, slip", "Pasted text in the transcript, slip"]);
  const many = within(screen.getByRole("region", { name: "A pasted code, an uploading one and a refused one, slip" }));
  expect(many.getAllByRole("listitem")).toHaveLength(3);
  expect(many.getByText("larger than 20 MB")).toBeTruthy();
  await user.click(within(screen.getByRole("region", { name: "Pasted text in the transcript, slip" })).getByRole("button", { name: /^Open pasted\.txt/ }));
  const dialog = await screen.findByRole("dialog", { name: "Pasted text" });
  expect(await within(dialog).findByText("84.4 kB · 2,023 lines")).toBeTruthy();
});
