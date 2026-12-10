import { focusManager } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { actionErrorText } from "../../../store/errors.ts";
import { useKeys, useModelList, useOllamaSettings, usePageActions, usePulls, useSetupStatus } from "../../../store/page-context.tsx";
import { Button } from "../../../ui/button.tsx";
import { useEngineActions } from "../../setup/use-engine-actions.ts";
import { useSetupActions } from "../../setup/use-setup-actions.ts";
import { ModelsView, type ModelsActions } from "./models-view.tsx";

/**
 * Settings › Models. A key set in a terminal pushes `providers.changed`, so a provider moves from Not set up
 * to Hosted by itself. It also reads `model.list` and `auth.list` again when it opens and when the window is
 * focused, because the desktop webview fires no `visibilitychange` on an app switch.
 */
export function ModelsSection() {
  // Show all is on: the table of a hosted provider lists every model it offers, so any of them can be starred.
  const listing = useModelList(true, true);
  const keys = useKeys();
  const ollama = useOllamaSettings();
  const pulls = usePulls();
  const status = useSetupStatus();
  const page = usePageActions();
  const { refetch } = listing;
  const { refetch: refetchKeys } = keys;
  const setup = useSetupActions(refetch);
  const omlx = useEngineActions("omlx");

  useEffect(() => {
    const again = (): void => {
      void refetch();
      void refetchKeys();
    };
    again();
    window.addEventListener("focus", again);
    const off = focusManager.subscribe((focused) => {
      if (focused) again();
    });
    return () => {
      window.removeEventListener("focus", again);
      off();
    };
  }, [refetch, refetchKeys]);

  const actions = useMemo<ModelsActions>(
    () => ({
      makeDefault: (name) => page.setDefault(name),
      star: (ref, starred) => page.starModel(ref, starred),
      remove: (ref) => page.remove(ref),
      stop: (ref) => page.cancelPull(ref),
      pull: (ref) => page.pull(ref),
      cleanup: (ref) => page.cleanupPull(ref),
      memory: { load: (ref) => page.loadModel(ref), unload: (ref) => page.unloadModel(ref), pin: (ref, pinned) => page.pinModel(ref, pinned) },
      hf: { search: (query, library) => page.searchHf(query, library), files: (repo) => page.hfFiles(repo) },
      library: { search: (query) => page.ollamaLibrary(query) },
      saveOllama: (params) => page.setOllamaSettings(params),
    }),
    [page],
  );

  if (keys.isError || (listing.isError && listing.data === undefined)) {
    const error = keys.isError ? keys.error : listing.error;
    return (
      <div className="flex flex-col items-start gap-2">
        <p role="alert" className="text-sm text-deny">
          {actionErrorText(error, "Could not read the models.")}
        </p>
        <Button
          size="sm"
          onClick={() => {
            void keys.refetch();
            void refetch();
          }}
        >
          Retry
        </Button>
      </div>
    );
  }
  if (keys.data === undefined || listing.data === undefined) {
    return <p className="text-body text-muted">asking the daemon…</p>;
  }
  return <ModelsView listing={listing.data} keys={keys.data.providers} ollama={ollama.data ?? null} pulls={pulls} setup={setup} omlx={omlx} actions={actions} golemOnPath={status.data?.install?.binary !== null} />;
}
