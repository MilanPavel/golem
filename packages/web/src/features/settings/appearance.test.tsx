import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test } from "vitest";
import { setFontProse, setFontUi, setTextSize } from "../../styles/fonts.ts";
import { setSessionRows } from "../sessions/sessions-prefs.ts";
import { AppearanceSection } from "./appearance-section.tsx";
import { SECTIONS } from "./sections.ts";

afterEach(() => {
  cleanup();
  localStorage.clear();
  setTextSize("s");
  setFontUi("geist");
  setFontProse("literata");
  setSessionRows("one");
});

const root = document.documentElement;

test("the defaults with empty storage", () => {
  render(<AppearanceSection app={<p>app block</p>} />);
  expect(screen.getByRole("radio", { name: "Geist (default)" }).getAttribute("aria-checked")).toBe("true");
  expect(screen.getByRole("radio", { name: "Literata (default)" }).getAttribute("aria-checked")).toBe("true");
  expect(screen.getByRole("radio", { name: "Small 15" }).getAttribute("aria-checked")).toBe("true");
  expect(screen.getByRole("radio", { name: "One line" }).getAttribute("aria-checked")).toBe("true");
  expect(screen.getByText("app block")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Here is the plan" })).toBeTruthy();
});

test("each row stores and applies its choice", async () => {
  const user = userEvent.setup();
  render(<AppearanceSection app={null} />);
  await user.click(screen.getByRole("radio", { name: "System" }));
  expect(localStorage.getItem("golem.font-ui")).toBe("system");
  expect(root.style.getPropertyValue("--font-ui")).toContain("system-ui");
  await user.click(screen.getByRole("radio", { name: "Same as interface" }));
  expect(localStorage.getItem("golem.font-prose")).toBe("same");
  await user.click(screen.getByRole("radio", { name: "Large 17" }));
  expect(root.getAttribute("data-text-size")).toBe("l");
  expect(localStorage.getItem("golem.text-size")).toBe("l");
  await user.click(screen.getByRole("radio", { name: "Two lines" }));
  expect(localStorage.getItem("golem.session-rows")).toBe("two");
  expect(screen.getByRole("radio", { name: "Two lines" }).getAttribute("aria-checked")).toBe("true");
});

test("a font menu can be used with the arrow keys", async () => {
  const user = userEvent.setup();
  render(<AppearanceSection app={null} />);
  screen.getByRole("radio", { name: "Small 15" }).focus();
  await user.keyboard("{ArrowRight}");
  expect(screen.getByRole("radio", { name: "Medium 16" }).getAttribute("aria-checked")).toBe("true");
  expect(root.getAttribute("data-text-size")).toBe("m");
});

test("the section names fonts, text size and session rows", () => {
  const section = SECTIONS.find((item) => item.id === "appearance");
  const words = `${section?.description ?? ""} ${section?.keywords.join(" ") ?? ""}`;
  for (const word of ["fonts", "text size", "session rows"]) expect(words).toContain(word);
});
