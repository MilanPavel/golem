import type { ModelListResult } from "@golem/client";

import { formatElapsed } from "./duration.ts";
import { omlxEngine } from "./model-list.ts";
import { move, type Choice, type LocalEngine, type PanelKey, type SetupLine } from "./setup-window.ts";

/**
 * On this Mac with oMLX: the "which engine?" question and the oMLX panel, as screen 5 of the oMLX
 * mock draws them. Pure, like the Ollama panel, so the browser can read the same states.
 */

export const OMLX_SITE = "https://omlx.ai";
export const OMLX_BREW = "brew install jundot/omlx/omlx";

// Which engine?

/** What golem found of an engine: whether it is on this Mac, and whether its server answers. */
export type EngineFound = { installed: boolean; running: boolean };

const rank = (found: EngineFound): number => (found.running ? 2 : found.installed ? 1 : 0);

/** The engine the question opens on: what runs, else what is installed; oMLX when both are alike and it is there; Ollama when neither is. */
export function preselectEngine(ollama: EngineFound, omlx: EngineFound): LocalEngine {
  const o = rank(omlx);
  return o > 0 && o >= rank(ollama) ? "omlx" : "ollama";
}

/** What the listing says of each engine. oMLX is null when this Mac cannot run it. */
export function enginesFound(listing: ModelListResult | null): { ollama: EngineFound; omlx: EngineFound | null } {
  const omlx = omlxEngine(listing);
  return {
    ollama: { installed: listing?.setup.ollama_installed === true, running: listing?.setup.ollama_running === true },
    omlx: omlx === null ? null : { installed: omlx.installed, running: omlx.running },
  };
}

/** True when the question is asked: this Mac can run oMLX as well as Ollama. */
export function asksWhichEngine(listing: ModelListResult | null): boolean {
  return omlxEngine(listing) !== null;
}

/** The word after an engine's row: `running`, `installed` or `not installed`. */
export function foundWord(found: EngineFound): string {
  return found.running ? "running" : found.installed ? "installed" : "not installed";
}

export function whichChoices(listing: ModelListResult | null): Choice<LocalEngine>[] {
  const found = enginesFound(listing);
  return [
    { id: "ollama", label: "Ollama", detail: `works with the most models · ${foundWord(found.ollama)}` },
    { id: "omlx", label: "oMLX", detail: `made for Apple Silicon, answers at once · ${foundWord(found.omlx ?? { installed: false, running: false })}` },
  ];
}

/** The row Enter takes first. */
export function whichSelected(listing: ModelListResult | null): number {
  const found = enginesFound(listing);
  return preselectEngine(found.ollama, found.omlx ?? { installed: false, running: false }) === "omlx" ? 1 : 0;
}

export function whichLines(listing: ModelListResult | null, selected: number): SetupLine[] {
  return [
    { kind: "title", text: "On this Mac · which engine?" },
    { kind: "blank" },
    ...whichChoices(listing).map((choice, index): SetupLine => ({ kind: "option", label: choice.label, detail: choice.detail, selected: index === selected })),
    { kind: "blank" },
    { kind: "text", text: "You can add the other one later in Settings › Models.", dim: true },
  ];
}

export function pressWhich(
  listing: ModelListResult | null,
  selected: number,
  key: PanelKey,
): { selected: number; engine: LocalEngine | null; back: boolean } {
  const choices = whichChoices(listing);
  if (key === "back") {
    return { selected, engine: null, back: true };
  }
  if (key !== "enter") {
    return { selected: move(selected, choices.length, key), engine: null, back: false };
  }
  return { selected, engine: choices[selected]?.id ?? "ollama", back: false };
}

// oMLX

export type OmlxState =
  | { phase: "missing"; selected: number; note: string | null }
  | { phase: "installing"; since: number; last: string; method: OmlxMethod }
  | { phase: "starting"; since: number; installed: boolean }
  | { phase: "waiting"; since: number }
  | { phase: "failed"; reason: string; selected: number; method: OmlxMethod };

/** How oMLX is installed: with Homebrew, or as the app from its disk image (for a network where Homebrew cannot build it). */
export type OmlxMethod = "brew" | "app";

/** The panel as it opens: oMLX is missing, stopped (start it now), or running (nothing to do). */
export function omlxAtOpen(listing: ModelListResult | null, now: number): OmlxState | "running" {
  const engine = omlxEngine(listing);
  if (engine?.running === true) {
    return "running";
  }
  if (engine?.installed === true) {
    return { phase: "starting", since: now, installed: false };
  }
  return { phase: "missing", selected: 0, note: null };
}

type OmlxChoice = "install" | "app" | "website";

function omlxChoices(state: OmlxState): Choice<OmlxChoice>[] {
  const website: Choice<OmlxChoice> = { id: "website", label: "Open omlx.ai", detail: "" };
  if (state.phase !== "failed") {
    return [{ id: "install", label: "Install with Homebrew", detail: "" }, website];
  }
  // After a failed install both ways are offered: the one that failed first, to try again.
  return state.method === "app"
    ? [{ id: "app", label: "Try the oMLX app install again", detail: "" }, { id: "install", label: "Install with Homebrew", detail: "" }, website]
    : [{ id: "install", label: "Retry", detail: "" }, { id: "app", label: "Install the oMLX app instead", detail: "" }, website];
}

export function omlxLines(state: OmlxState, now: number): SetupLine[] {
  const head: SetupLine[] = [{ kind: "title", text: "On this Mac · oMLX" }, { kind: "blank" }];
  const options = (selected: number): SetupLine[] =>
    omlxChoices(state).map((choice, index) => ({ kind: "option", label: choice.label, detail: "", selected: index === selected }));
  switch (state.phase) {
    case "missing":
      return [
        ...head,
        ...(state.note === null ? [] : [{ kind: "text", text: state.note, dim: true } as const]),
        { kind: "status", mark: "fail", text: "oMLX isn't installed" },
        { kind: "text", text: "oMLX runs MLX models on your Mac.", dim: true },
        { kind: "blank" },
        ...options(state.selected),
      ];
    case "installing":
      return [
        ...head,
        { kind: "status", mark: "spin", text: state.method === "app" ? "installing the oMLX app" : OMLX_BREW, right: formatElapsed(now - state.since) },
        { kind: "text", text: state.last.length > 0 ? state.last : state.method === "app" ? "asking GitHub…" : "asking Homebrew…", dim: true },
      ];
    case "starting":
      return [
        ...head,
        ...(state.installed ? [{ kind: "status", mark: "ok", text: "oMLX installed" } as const] : []),
        { kind: "status", mark: "spin", text: "starting oMLX…", right: formatElapsed(now - state.since) },
      ];
    case "waiting":
      return [
        ...head,
        { kind: "text", text: "Opened omlx.ai in your browser." },
        { kind: "text", text: "Install it, and golem continues on its own." },
        { kind: "blank" },
        { kind: "status", mark: "spin", text: "waiting for oMLX…", right: formatElapsed(now - state.since) },
      ];
    case "failed":
      return [
        ...head,
        { kind: "status", mark: "fail", text: "oMLX didn't install" },
        { kind: "text", text: state.reason, dim: true },
        { kind: "blank" },
        ...options(state.selected),
      ];
  }
}

export type OmlxEffect = { kind: "none" } | { kind: "install"; method: OmlxMethod } | { kind: "website" } | { kind: "cancel" } | { kind: "back" };

export function pressOmlx(state: OmlxState, key: PanelKey, now: number): { state: OmlxState; effect: OmlxEffect } {
  const none = { kind: "none" } as const;
  if (state.phase === "installing") {
    return { state, effect: key === "back" ? { kind: "cancel" } : none };
  }
  if (key === "back") {
    return { state, effect: { kind: "back" } };
  }
  if (state.phase !== "missing" && state.phase !== "failed") {
    return { state, effect: none };
  }
  const choices = omlxChoices(state);
  if (key !== "enter") {
    return { state: { ...state, selected: move(state.selected, choices.length, key) }, effect: none };
  }
  if (choices[state.selected]?.id === "website") {
    return { state: { phase: "waiting", since: now }, effect: { kind: "website" } };
  }
  const method: OmlxMethod = choices[state.selected]?.id === "app" ? "app" : "brew";
  return { state: { phase: "installing", since: now, last: "", method }, effect: { kind: "install", method } };
}

/** How the daemon's install ended. No Homebrew is a failure like any other: the panel then offers the app. */
export function omlxInstallEnded(
  state: OmlxState,
  outcome: "installed" | "failed" | "stopped" | "no_brew",
  reason: string,
  now: number,
): OmlxState {
  switch (outcome) {
    case "installed":
      return { phase: "starting", since: now, installed: true };
    case "stopped":
      return { phase: "missing", selected: 0, note: "stopped the install" };
    case "no_brew":
      return { phase: "failed", reason: reason === "" ? "Homebrew isn't installed" : reason, selected: 1, method: "brew" };
    case "failed":
      return state.phase === "installing" || state.phase === "missing" || state.phase === "failed"
        ? { phase: "failed", reason, selected: 0, method: state.phase === "missing" ? "brew" : state.method }
        : state;
  }
}
