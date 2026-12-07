import type { ModelListResult } from "../../store/models.ts";

/** The engine that runs models on this computer. */
export type LocalEngine = "ollama" | "omlx";

/** Where oMLX is, as its card draws it. `app` is a server the oMLX app runs, which golem leaves alone. */
export type OmlxPhase = "missing" | "installing" | "starting" | "no_brew" | "stopped" | "running" | "app";

/** What golem found of an engine, as the question's row says it. */
export function foundWord(phase: OmlxPhase | "stray"): string {
  switch (phase) {
    case "running":
    case "app":
      return "running";
    case "stopped":
      return "installed";
    case "installing":
      return "installing…";
    case "starting":
      return "starting…";
    default:
      return "not installed";
  }
}

const rank = (found: { installed: boolean; running: boolean }): number => (found.running ? 2 : found.installed ? 1 : 0);

/** The engine the question opens on: what runs, else what is installed; oMLX when both are alike and it is there; Ollama when neither is. */
export function preselectEngine(ollama: { installed: boolean; running: boolean }, omlx: { installed: boolean; running: boolean }): LocalEngine {
  const o = rank(omlx);
  return o > 0 && o >= rank(ollama) ? "omlx" : "ollama";
}

/** The oMLX entry of the listing when this Mac can run it, else null: Intel, Linux and a daemon that does not know oMLX get no question. */
export function availableOmlx(listing: ModelListResult | null): NonNullable<ModelListResult["setup"]["engines"]>[number] | null {
  const found = listing?.setup.engines?.find((engine) => engine.id === "omlx");
  return found?.available === true ? found : null;
}
