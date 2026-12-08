import assert from "node:assert/strict";
import { test } from "node:test";

import type { EngineInfo, ListedModel, ModelListResult } from "@golem/client";

import { OMLX_GROUP, omlxMemoryLabel, omlxStatusLine, pickerGroupsWithOmlx, pickerModelsWithOmlx } from "./model-list.ts";
import {
  asksWhichEngine,
  omlxAtOpen,
  omlxInstallEnded,
  omlxLines,
  preselectEngine,
  pressOmlx,
  pressWhich,
  whichChoices,
  whichLines,
  whichSelected,
} from "./setup-omlx.ts";
import { advance, engineChoices, guided, type SetupFacts, type SetupNext } from "./setup-window.ts";
import { modelChoices } from "./setup-local.ts";

function engine(extra: Partial<EngineInfo> = {}): EngineInfo {
  return { id: "omlx", available: true, installed: false, running: false, ...extra };
}

function model(ref: string, extra: Partial<ListedModel> = {}): ListedModel {
  return { ref, label: ref.slice(ref.indexOf("/") + 1), provider: ref.slice(0, ref.indexOf("/")), source: "installed", status: "ready", tier: "local", ...extra };
}

function listing(omlx: Partial<EngineInfo> | null, models: ListedModel[] = [], ollama = { installed: true, running: true }): ModelListResult {
  return {
    default: null,
    models,
    providers: [],
    setup: {
      ollama_installed: ollama.installed,
      ollama_running: ollama.running,
      keys: [],
      default_status: null,
      engines: omlx === null ? [] : [engine(omlx)],
    },
  };
}

function panelOf(next: SetupNext): string | null {
  return next.kind === "window" && next.window.view === "panel" ? next.window.panel : null;
}

test("preselect: what runs, else what is installed, oMLX on a tie, Ollama when neither", () => {
  const none = { installed: false, running: false };
  const installed = { installed: true, running: false };
  const running = { installed: true, running: true };
  assert.equal(preselectEngine(none, none), "ollama");
  assert.equal(preselectEngine(running, installed), "ollama");
  assert.equal(preselectEngine(installed, running), "omlx");
  assert.equal(preselectEngine(running, running), "omlx");
  assert.equal(preselectEngine(installed, installed), "omlx");
  assert.equal(preselectEngine(installed, none), "ollama");
});

test("the question is asked only where oMLX can run, and opens on the preselected row", () => {
  assert.equal(asksWhichEngine(listing(null)), false);
  assert.equal(asksWhichEngine(listing({ available: false })), false);
  assert.equal(asksWhichEngine(listing({})), true);
  assert.equal(whichSelected(listing({ installed: true, running: true })), 1);
  assert.equal(whichSelected(listing({}, [], { installed: true, running: true })), 0);
  const choices = whichChoices(listing({ installed: true }, [], { installed: true, running: true }));
  assert.match(choices[0]?.detail ?? "", /running$/);
  assert.match(choices[1]?.detail ?? "", /installed$/);
  assert.equal(whichLines(listing({}), 1)[0]?.kind, "title");
});

test("the question moves, picks and goes back", () => {
  const l = listing({});
  assert.deepEqual(pressWhich(l, 0, "down"), { selected: 1, engine: null, back: false });
  assert.deepEqual(pressWhich(l, 1, "enter"), { selected: 1, engine: "omlx", back: false });
  assert.equal(pressWhich(l, 0, "enter").engine, "ollama");
  assert.equal(pressWhich(l, 0, "back").back, true);
});

test("the oMLX panel opens on missing, starts an installed one, and skips a running one", () => {
  assert.deepEqual(omlxAtOpen(listing({}), 0), { phase: "missing", selected: 0, note: null });
  assert.deepEqual(omlxAtOpen(listing({ installed: true }), 5), { phase: "starting", since: 5, installed: false });
  assert.equal(omlxAtOpen(listing({ installed: true, running: true }), 0), "running");
});

test("the oMLX panel installs, can be stopped, and goes on to start", () => {
  const missing = { phase: "missing", selected: 0, note: null } as const;
  assert.ok(omlxLines(missing, 0).some((line) => line.kind === "status" && line.text === "oMLX isn't installed"));
  const installing = pressOmlx(missing, "enter", 10);
  assert.deepEqual(installing.effect, { kind: "install", method: "brew" });
  assert.equal(installing.state.phase, "installing");
  assert.ok(omlxLines(installing.state, 12_000).some((line) => line.kind === "status" && line.text.startsWith("brew install jundot/omlx/omlx")));
  assert.deepEqual(pressOmlx(installing.state, "enter", 11).effect, { kind: "none" });
  assert.deepEqual(pressOmlx(installing.state, "back", 11).effect, { kind: "cancel" });
  assert.deepEqual(omlxInstallEnded(installing.state, "installed", "", 20), { phase: "starting", since: 20, installed: true });
  assert.equal(omlxInstallEnded(installing.state, "stopped", "", 20).phase, "missing");
  const noBrew = omlxInstallEnded(installing.state, "no_brew", "", 20);
  assert.equal(noBrew.phase, "failed");
  assert.ok(omlxLines(noBrew, 0).some((line) => line.kind === "option" && line.label === "Install the oMLX app instead"));
  const failed = omlxInstallEnded(installing.state, "failed", "no space", 20);
  assert.equal(failed.phase, "failed");
  assert.ok(omlxLines(failed, 0).some((line) => line.kind === "option" && line.label === "Retry"));
  assert.equal(pressOmlx(failed, "enter", 30).state.phase, "installing");
});

test("after a failed install the panel offers the oMLX app, whose install says so and can be tried again", () => {
  const failed = omlxInstallEnded({ phase: "installing", since: 0, last: "", method: "brew" }, "failed", "pip 403", 20);
  const labels = omlxLines(failed, 0).flatMap((line) => (line.kind === "option" ? [line.label] : []));
  assert.deepEqual(labels, ["Retry", "Install the oMLX app instead", "Open omlx.ai"]);
  const app = pressOmlx(failed, "down", 1);
  const started = pressOmlx(app.state, "enter", 2);
  assert.deepEqual(started.effect, { kind: "install", method: "app" });
  assert.ok(omlxLines(started.state, 3_000).some((line) => line.kind === "status" && line.text === "installing the oMLX app"));
  const again = omlxInstallEnded(started.state, "failed", "ditto broke", 9);
  assert.deepEqual(
    omlxLines(again, 0).flatMap((line) => (line.kind === "option" ? [line.label] : [])),
    ["Try the oMLX app install again", "Install with Homebrew", "Open omlx.ai"],
  );
});

test("the oMLX panel opens omlx.ai and waits, and Esc goes back", () => {
  const missing = { phase: "missing", selected: 0, note: null } as const;
  const down = pressOmlx(missing, "down", 0);
  const site = pressOmlx(down.state, "enter", 7);
  assert.deepEqual(site.effect, { kind: "website" });
  assert.deepEqual(site.state, { phase: "waiting", since: 7 });
  assert.deepEqual(pressOmlx(missing, "back", 0).effect, { kind: "back" });
  assert.deepEqual(pressOmlx({ phase: "starting", since: 0, installed: true }, "enter", 1).effect, { kind: "none" });
});

test("the navigation asks which engine on a Mac with oMLX, and goes on from the engine picked", () => {
  const facts: SetupFacts = { ollamaRunning: false, omlxAvailable: true, omlxRunning: false };
  const toWhich = advance(guided("engine", "start"), { kind: "local" }, facts);
  assert.equal(panelOf(toWhich), "which");
  if (toWhich.kind !== "window") return;
  const toOmlx = advance(toWhich.window, { kind: "engine", engine: "omlx" }, facts);
  assert.equal(panelOf(toOmlx), "omlx");
  assert.equal(panelOf(advance(toWhich.window, { kind: "engine", engine: "omlx" }, { ...facts, omlxRunning: true })), "model");
  assert.equal(panelOf(advance(toWhich.window, { kind: "engine", engine: "ollama" }, facts)), "ollama");
  if (toOmlx.kind !== "window") return;
  assert.equal(panelOf(advance(toOmlx.window, { kind: "done" }, facts)), "model");
  assert.equal(panelOf(advance(toOmlx.window, { kind: "cancelled" }, facts)), "which");
});

test("without oMLX the navigation is as it was", () => {
  assert.equal(panelOf(advance(guided("engine", "start"), { kind: "local" }, { ollamaRunning: false })), "ollama");
});

test("the Engine panel names oMLX only where it can run", () => {
  assert.equal(engineChoices("start", listing(null))[0]?.detail, "private, free · uses Ollama");
  assert.equal(engineChoices("start", listing({}))[0]?.detail, "private, free · Ollama or oMLX");
});

test("the Model panel offers the picked engine's models", () => {
  const l = listing({ running: true }, [model("ollama/llama3.2:3b"), model("omlx/Qwen3-8B-4bit", { size_gb: 4.6 })]);
  const refs = (scope: Parameters<typeof modelChoices>[1]): (string | null)[] =>
    modelChoices(l, scope, false).map((choice) => (choice.kind === "model" ? choice.model.ref : null));
  assert.deepEqual(refs({ kind: "local", engine: "omlx" }), ["omlx/Qwen3-8B-4bit"]);
  assert.deepEqual(refs({ kind: "local" }), ["ollama/llama3.2:3b"]);
});

test("the picker has an oMLX group, with its server line, only where oMLX can run", () => {
  const models = [
    model("ollama/llama3.2:3b"),
    model("omlx/Qwen3-8B-4bit", { in_memory: true }),
    model("omlx/gemma-3-12b", { pinned: true, in_memory: true }),
    model("anthropic/claude", { source: "remote" }),
  ];
  const l = listing({ running: true, installed: true }, models);
  const withOmlx = pickerGroupsWithOmlx(l, "", null);
  assert.deepEqual(withOmlx.map((group) => group.title), ["Installed", OMLX_GROUP, "anthropic"]);
  assert.deepEqual(withOmlx[1]?.models.map((item) => item.ref), ["omlx/Qwen3-8B-4bit", "omlx/gemma-3-12b"]);
  assert.deepEqual(pickerModelsWithOmlx(l, "", null).map((item) => item.ref), [
    "ollama/llama3.2:3b",
    "omlx/Qwen3-8B-4bit",
    "omlx/gemma-3-12b",
    "anthropic/claude",
  ]);
  const without = pickerGroupsWithOmlx(listing(null, models), "", null);
  assert.deepEqual(without.map((group) => group.title), ["Installed", "anthropic"]);
  assert.ok(without[0]?.models.some((item) => item.provider === "omlx"));
});

test("the oMLX group stays empty for its server line, and goes while a filter matches nothing in it", () => {
  const l = listing({ installed: true }, [model("ollama/llama3.2:3b")]);
  assert.deepEqual(pickerGroupsWithOmlx(l, "", null).map((group) => group.title), ["Installed", OMLX_GROUP]);
  assert.deepEqual(pickerGroupsWithOmlx(l, "llama", null).map((group) => group.title), ["Installed"]);
});

test("the server line and the memory facts", () => {
  assert.equal(omlxStatusLine(engine({ running: true, installed: true })), "oMLX · running");
  assert.equal(omlxStatusLine(engine({ running: true, installed: true, managed_by: "app" })), "oMLX · running (the oMLX app)");
  assert.match(omlxStatusLine(engine({ installed: true })), /^oMLX · not running/);
  assert.match(omlxStatusLine(engine()), /^oMLX · not installed/);
  assert.equal(omlxMemoryLabel(model("omlx/a", { pinned: true, in_memory: true })), "pinned");
  assert.equal(omlxMemoryLabel(model("omlx/a", { in_memory: true })), "in memory");
  assert.equal(omlxMemoryLabel(model("omlx/a")), "");
});
