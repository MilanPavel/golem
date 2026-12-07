import { expect, test } from "vitest";
import type { ModelListResult } from "../../../store/models.ts";
import { groupProviders, omlxState, omlxStatusText } from "./derive.ts";
import { NO_KEYS, SAMPLE_LISTING, omlxEngines } from "./models-sample.ts";

const listing = (state: Parameters<typeof omlxEngines>[0]) => ({ ...SAMPLE_LISTING, setup: { ...SAMPLE_LISTING.setup, engines: omlxEngines(state) } });

test("oMLX's state follows the engine the daemon lists", () => {
  expect(omlxState(null)).toBeNull();
  expect(omlxState(SAMPLE_LISTING)).toBeNull();
  expect(omlxState(listing("unavailable"))).toBe("unavailable");
  expect(omlxState(listing("not_installed"))).toBe("not_installed");
  expect(omlxState(listing("stopped"))).toBe("stopped");
  expect(omlxState(listing("running"))).toBe("running");
  expect(omlxState(listing("running_app"))).toBe("running_app");
});

test("a running oMLX that nothing manages counts as running", () => {
  const base = listing("running");
  const engines = (base.setup.engines ?? []).map((engine) => (engine.id === "omlx" ? { ...engine, managed_by: "none" as const } : engine));
  expect(omlxState({ ...base, setup: { ...base.setup, engines } })).toBe("running");
});

test("the status line says what the mock says", () => {
  expect(omlxStatusText("not_installed")).toBe("Not installed");
  expect(omlxStatusText("stopped")).toBe("On this Mac · not running");
  expect(omlxStatusText("running")).toBe("On this Mac · started by golem");
  expect(omlxStatusText("running_app")).toBe("On this Mac · already running · the oMLX app");
});

test("the oMLX row is listed unless the Mac cannot run it or the daemon does not know it", () => {
  const ids = (value: ModelListResult | null) => groupProviders(NO_KEYS, value).local.map((provider) => provider.id);
  expect(ids(null)).toEqual(["ollama"]);
  expect(ids(SAMPLE_LISTING)).toEqual(["ollama"]);
  expect(ids(listing("unavailable"))).toEqual(["ollama"]);
  expect(ids(listing("not_installed"))).toEqual(["ollama", "omlx"]);
  expect(ids(listing("running"))).toEqual(["ollama", "omlx"]);
});
