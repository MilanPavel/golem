import { afterEach, expect, test, vi } from "vitest";
import { applyStoredAppearance, readFontProse, readFontUi, readTextSize, setFontProse, setFontUi, setTextSize } from "./fonts.ts";

const root = document.documentElement;

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  setTextSize("s");
  setFontUi("geist");
  setFontProse("literata");
});

test("the defaults with empty storage", () => {
  expect([readTextSize(), readFontUi(), readFontProse()]).toEqual(["s", "geist", "literata"]);
  applyStoredAppearance();
  expect(root.hasAttribute("data-text-size")).toBe(false);
  expect(root.style.getPropertyValue("--font-ui")).toBe("");
  expect(root.style.getPropertyValue("--font-prose")).toBe("");
});

test("text size is set on the page and remembered; small is the default and clears it", () => {
  setTextSize("l");
  expect(root.getAttribute("data-text-size")).toBe("l");
  expect(localStorage.getItem("golem.text-size")).toBe("l");
  expect(readTextSize()).toBe("l");
  setTextSize("s");
  expect(root.hasAttribute("data-text-size")).toBe(false);
  expect(localStorage.getItem("golem.text-size")).toBeNull();
});

test("fonts set the variables the tokens read", () => {
  setFontUi("system");
  setFontProse("same");
  expect(root.style.getPropertyValue("--font-ui")).toContain("system-ui");
  expect(root.style.getPropertyValue("--font-prose")).toBe("var(--font-ui)");
  expect(localStorage.getItem("golem.font-ui")).toBe("system");
  expect(localStorage.getItem("golem.font-prose")).toBe("same");
  setFontProse("system-serif");
  expect(root.style.getPropertyValue("--font-prose")).toContain("serif");
});

test("stored choices are applied before the first paint", () => {
  localStorage.setItem("golem.text-size", "m");
  localStorage.setItem("golem.font-ui", "system");
  applyStoredAppearance();
  expect(root.getAttribute("data-text-size")).toBe("m");
  expect(root.style.getPropertyValue("--font-ui")).toContain("system-ui");
});

test("unknown values read as the defaults, and blocked storage does not throw", () => {
  localStorage.setItem("golem.text-size", "xl");
  localStorage.setItem("golem.font-ui", "comic");
  expect(readTextSize()).toBe("s");
  expect(readFontUi()).toBe("geist");
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  expect(readFontProse()).toBe("literata");
  expect(() => setTextSize("m")).not.toThrow();
  expect(root.getAttribute("data-text-size")).toBe("m");
});
