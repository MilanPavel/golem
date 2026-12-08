import { appendInstallOutput, type InstallTail } from "@golem/view";
import { useCallback, useEffect, useRef, useState } from "react";
import { actionErrorText } from "../../store/errors.ts";
import { usePageActions } from "../../store/page-context.tsx";
import type { SetupActions, SetupActionsState } from "./use-setup-actions.ts";

/** What the page does to a local engine other than Ollama: install it, stop the install, start it. */
export type EngineActions = Pick<SetupActions, "state" | "cancelInstall" | "start"> & {
  /** `app`: oMLX's app from its disk image, for a network where Homebrew cannot build it. */
  install: (method?: "brew" | "app") => void;
  /** How the install that ran last went: with Homebrew or as the app. */
  method: "brew" | "app";
};

const MAX_OUTPUT = 20_000;
const IDLE: SetupActionsState = { running: null, output: "", noBrew: false, error: null, from: null };

/**
 * `engine.install` and `engine.start` for one engine, with the install's output. Each ends with the
 * listing read again, so the page changes by itself. A failure is kept as a line, never thrown: the
 * daemon's own words (for oMLX, for instance, "not set up from golem yet") show on the page.
 */
export function useEngineActions(engine: "ollama" | "omlx"): EngineActions {
  const actions = usePageActions();
  const [state, setState] = useState<SetupActionsState>(IDLE);
  const [method, setMethod] = useState<"brew" | "app">("brew");
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const change = useCallback((update: (current: SetupActionsState) => SetupActionsState): void => {
    if (mounted.current) setState(update);
  }, []);

  const start = useCallback((): void => {
    change((current) => ({ ...current, running: "start", error: null }));
    actions.startEngine(engine).then(
      (running) => {
        if (!running) {
          change((current) => ({ ...current, running: null, error: { action: "start", text: `golem can't start ${engine === "omlx" ? "oMLX" : "Ollama"} now. Its start setting may be off.` } }));
          return;
        }
        change((current) => ({ ...current, running: null }));
        void actions.refreshModels();
      },
      (error: unknown) => {
        change((current) => ({ ...current, running: null, error: { action: "start", text: actionErrorText(error, "The engine did not start.") } }));
      },
    );
  }, [actions, change, engine]);

  const install = useCallback((how: "brew" | "app" = "brew"): void => {
    if (mounted.current) setMethod(how);
    change(() => ({ running: "install", output: "", noBrew: false, error: null, from: null }));
    let tail: InstallTail = { last: "", partial: "" };
    actions
      .installEngine(engine, (event) => {
        if (event.kind === "output") {
          tail = appendInstallOutput(tail, event.text);
          change((current) => ({ ...current, output: (current.output + event.text).slice(-MAX_OUTPUT) }));
          return;
        }
        if (event.kind === "error") {
          change((current) => ({ ...current, running: null, error: { action: "install", text: event.message } }));
          return;
        }
        change((current) => ({ ...current, running: null }));
        void actions.refreshModels();
      }, how)
      .then(
        (result) => {
          if (result === "no_brew") change((current) => ({ ...current, running: null, noBrew: true }));
        },
        (error: unknown) => {
          change((current) => ({ ...current, running: null, error: { action: "install", text: actionErrorText(error, "The install did not start.") } }));
        },
      );
  }, [actions, change, engine]);

  const cancelInstall = useCallback((): void => {
    actions.cancelEngineInstall(engine).catch((error: unknown) => {
      change((current) => ({ ...current, error: { action: "install", text: actionErrorText(error, "Could not stop the install.") } }));
    });
  }, [actions, change, engine]);

  return { state, install, cancelInstall, start, method };
}
