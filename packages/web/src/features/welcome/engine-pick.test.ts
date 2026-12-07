import { expect, test } from "vitest";
import { availableOmlx, foundWord, preselectEngine } from "./engine-pick.ts";
import { OMLX_LISTING } from "./sample.ts";

const NONE = { installed: false, running: false };
const HAS = { installed: true, running: false };
const RUNS = { installed: true, running: true };

test("preselect: oMLX when both are alike and there, Ollama when neither is", () => {
  expect(preselectEngine(NONE, NONE)).toBe("ollama");
  expect(preselectEngine(HAS, HAS)).toBe("omlx");
  expect(preselectEngine(RUNS, RUNS)).toBe("omlx");
});

test("preselect: what runs beats what is only installed, and what is there beats what is not", () => {
  expect(preselectEngine(RUNS, HAS)).toBe("ollama");
  expect(preselectEngine(HAS, RUNS)).toBe("omlx");
  expect(preselectEngine(HAS, NONE)).toBe("ollama");
  expect(preselectEngine(NONE, HAS)).toBe("omlx");
  expect(preselectEngine(NONE, RUNS)).toBe("omlx");
});

test("an engine's row says what golem found", () => {
  expect((["missing", "stopped", "installing", "starting", "running", "app", "no_brew"] as const).map(foundWord)).toEqual([
    "not installed",
    "installed",
    "installing…",
    "starting…",
    "running",
    "running",
    "not installed",
  ]);
});

test("oMLX is offered only when the daemon lists it as available", () => {
  const engine = (available: boolean) => ({ ...OMLX_LISTING, setup: { ...OMLX_LISTING.setup, engines: [{ id: "omlx" as const, available, installed: false, running: false }] } });
  expect(availableOmlx(null)).toBeNull();
  expect(availableOmlx(OMLX_LISTING)).toBeNull();
  expect(availableOmlx(engine(false))).toBeNull();
  expect(availableOmlx(engine(true))?.id).toBe("omlx");
});
