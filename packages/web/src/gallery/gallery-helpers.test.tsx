import { render, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { Gallery } from "./gallery.tsx";
import { expectDrawn, resetThemeAfterEach, showTheme } from "./gallery-test-utils.ts";

resetThemeAfterEach();

const panelOf = (label: string) => within(screen.getByRole("complementary", { name: `Sessions, ${label}, slip` }));

// The squares, the nested helper rows, the fork tag and the helper card are checked by features/sessions/sessions-panel.test.tsx
// and the helper row card's test; these check that every state is drawn, and which rows each one lists.
test("the gallery's helper section: the open lead has its helpers nested, working and finished", () => {
  showTheme("slip");
  const { container } = render(<Gallery only="helpers-in-the-list" />);
  expectDrawn(container, ["lead open, helpers working", "lead open, helpers finished"].map((label) => `Sessions, ${label}, slip`));
  // Three leads and the two helpers of the open one.
  expect(panelOf("lead open, helpers working").getAllByRole("link")).toHaveLength(5);
  const finished = panelOf("lead open, helpers finished");
  expect(finished.getAllByRole("link")).toHaveLength(5);
  expect(finished.getAllByRole("link", { name: /explorer · ADR/ })).toHaveLength(2);
});

test("the gallery's helper section: another chat open keeps the squares, and a fork sits next to helpers", () => {
  showTheme("slip");
  const { container } = render(<Gallery only="helpers-in-the-list" />);
  expectDrawn(container, ["another chat open: squares only", "a fork next to helpers"].map((label) => `Sessions, ${label}, slip`));
  const other = panelOf("another chat open: squares only");
  expect(other.getAllByRole("link")).toHaveLength(3);
  expect(other.getByRole("link", { name: /Map the daemon modules/ }).querySelectorAll("[data-square=working]")).toHaveLength(2);
  expect(other.getByRole("link", { name: /Check the retry code/ }).querySelectorAll("[data-square=asking]")).toHaveLength(1);
  expect(panelOf("a fork next to helpers").getAllByRole("link")).toHaveLength(3);
});

test("the gallery's helper card draws", () => {
  showTheme("slip");
  render(<Gallery only="helper-card" />);
  const group = within(screen.getByRole("group", { name: "Helpers of Map the daemon modules, slip" }));
  expect(group.getByRole("button", { name: "Stop explorer routing" })).toBeTruthy();
});
