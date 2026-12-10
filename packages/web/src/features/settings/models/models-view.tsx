import { pickerName } from "@golem/view";
import { useMemo, useState, type ReactNode } from "react";
import { actionErrorText } from "../../../store/errors.ts";
import type { AuthKeyStatus } from "../../../store/keys.ts";
import type { ListedModel, ModelListResult } from "../../../store/models.ts";
import type { OllamaSettingsSetParams, OllamaSettingsSetResult, OllamaSettingsValues } from "../../../store/notifications.ts";
import type { PullsSnapshot } from "../../../store/pulls.ts";
import { Button } from "../../../ui/button.tsx";
import { Code } from "../../../ui/code.tsx";
import { LockIcon, MoreIcon } from "../../../ui/icons.tsx";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../../../ui/menu.tsx";
import { ProviderIcon } from "../../../ui/provider-icons.tsx";
import { withActivePulls } from "../../models/model-text.ts";
import type { SetupActions } from "../../setup/use-setup-actions.ts";
import type { HfActions, HfTabProps } from "./hf-tab.tsx";
import type { OllamaLibraryActions, OllamaLibraryInitial } from "./ollama-library.ts";
import { GetModelsPage, type GetModelsProps } from "./get-models-page.tsx";
import { HostedModels } from "./hosted-models.tsx";
import { groupProviders, isStarred, keyWhere, modelsOf, ollamaState, omlxEngine, omlxState, omlxStatusText, providerEntry, usableModels, type ProviderEntry } from "./derive.ts";
import type { EngineActions } from "../../setup/use-engine-actions.ts";
import { OmlxPanel } from "./omlx-panel.tsx";
import { OmlxSettingsSheet } from "./omlx-settings-sheet.tsx";
import { DefaultModel } from "../default-model.tsx";
import { ModelTable } from "./models-table.tsx";
import { OllamaPanel } from "./ollama-panel.tsx";
import { OllamaSettingsSheet } from "./ollama-settings-sheet.tsx";
import { ALL, ProviderList } from "./provider-list.tsx";
import { KeySheet, ProviderSetup } from "./provider-setup.tsx";

/** What the page does. Each call rejects with the daemon's message. */
export type ModelsActions = {
  /** Makes the model the one new chats start on. */
  makeDefault(name: string): Promise<void>;
  /** Puts the model in the model menu or takes it out. */
  star(ref: string, starred: boolean): Promise<void>;
  /** Removes a model from Ollama. */
  remove(ref: string): Promise<void>;
  /** Stops a download. */
  stop(ref: string): Promise<void>;
  /** Starts a download. */
  pull(ref: string): Promise<void>;
  /** Removes the parts a failed download left on disk. */
  cleanup(ref: string): Promise<void>;
  /** oMLX: loads a model into memory, takes it out, or pins it there. */
  memory: { load(ref: string): Promise<void>; unload(ref: string): Promise<void>; pin(ref: string, pinned: boolean): Promise<void> };
  /** Hugging Face: the search and a repo's sizes. */
  hf: HfActions;
  /** The Ollama library: its names and their sizes. */
  library: OllamaLibraryActions;
  /** Saves `[ollama]` settings. A refusal is in the result. */
  saveOllama(params: OllamaSettingsSetParams): Promise<OllamaSettingsSetResult>;
};

export type ModelsViewProps = {
  /** False when the daemon found no `golem` on the PATH. */
  golemOnPath?: boolean;
  listing: ModelListResult | null;
  keys: readonly AuthKeyStatus[];
  /** `ollama.settings.get`, or null before it answered. */
  ollama: OllamaSettingsValues | null;
  pulls: PullsSnapshot;
  setup: SetupActions;
  /** oMLX's install and start. Without it the page only reads. */
  omlx?: EngineActions;
  actions: ModelsActions;
  /** Where the page starts, for the gallery. */
  initial?: { selected?: string; sheet?: "get" | "settings" | "key" | "omlx"; getFor?: "ollama" | "omlx"; mlx?: GetModelsProps["initialMlx"]; tab?: string; removing?: string; hf?: HfTabProps["initial"]; library?: OllamaLibraryInitial; search?: string; filter?: GetModelsProps["initialFilter"] };
};

type Sheet = "get" | "settings" | "key" | "omlx" | null;

/** An engine that does nothing, for a page given none. */
const NO_ENGINE: EngineActions = {
  state: { running: null, output: "", noBrew: false, error: null, from: null },
  install: () => undefined,
  method: "brew",
  cancelInstall: () => undefined,
  start: () => undefined,
};

function Head({ provider, status, children }: { provider: ProviderEntry; status: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <span aria-hidden="true" className="grid size-9 place-items-center rounded-md bg-sunken text-muted">
        <ProviderIcon provider={provider.id} name={provider.name} width="18" height="18" />
      </span>
      <div className="min-w-0">
        <h3 className="text-lg font-semibold">{provider.name}</h3>
        <p className="text-sm text-muted">{status}</p>
      </div>
      {children === undefined ? null : <div className="ml-auto flex items-center gap-1.5">{children}</div>}
    </div>
  );
}

function KeyLine({ source, envVar }: { source: "keychain" | "env"; envVar: string }) {
  return source === "env" ? (
    <span className="flex items-center gap-1.5">
      Key from <Code tone="muted">{envVar}</Code>
    </span>
  ) : (
    <span className="flex items-center gap-1.5">
      <LockIcon className="size-3.5" /> Key in the Keychain
    </span>
  );
}

/**
 * Settings › Models: the providers golem supports on the left, and on the right the one picked: its models with
 * stars, where its key is, and for Ollama its state, Get models and Settings. Keys are set in a terminal, so
 * nothing here takes one.
 */
export function ModelsView({ listing, keys, ollama, pulls, setup, omlx = NO_ENGINE, actions, initial, golemOnPath }: ModelsViewProps) {
  const [selected, setSelected] = useState(initial?.selected ?? ALL);
  const [sheet, setSheet] = useState<Sheet>(initial?.sheet ?? null);
  const [getFor, setGetFor] = useState<"ollama" | "omlx">(initial?.getFor ?? "ollama");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shown = useMemo(() => withActivePulls(listing, pulls), [listing, pulls]);
  const groups = useMemo(() => groupProviders(keys, listing), [keys, listing]);
  const usable = useMemo(() => usableModels(shown, keys), [shown, keys]);
  const starred = usable.filter(isStarred);
  const defaultName = shown?.default ?? null;
  const provider = providerEntry(selected);

  function pick(id: string): void {
    setSelected(id);
    setError(null);
  }

  async function run(action: () => Promise<void>, fallback: string): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(actionErrorText(failure, fallback));
    } finally {
      setBusy(false);
    }
  }

  const onStar = (model: ListedModel): void => {
    void run(() => actions.star(model.ref, model.starred !== true), "Could not change the star.");
  };

  const onMakeDefault = (model: ListedModel): void => {
    void run(() => actions.makeDefault(pickerName(model)), "Could not set the default model.");
  };

  const errorLine =
    error === null ? null : (
      <p role="alert" className="text-sm text-deny">
        {error}
      </p>
    );

  let detail: ReactNode;
  if (selected === ALL || provider === undefined) {
    detail = (
      <div className="flex flex-col gap-3">
        <h3 className="text-lg font-semibold">All starred models</h3>
        <p className="text-sm text-muted">{`What the composer's model menu lists: ${starred.length} of ${usable.length} models.`}</p>
        {errorLine}
        {starred.length === 0 ? (
          <p className="rounded-lg border border-dashed border-line-strong p-4 text-sm text-muted">No model is starred. Star models on a provider to put them in the model menu.</p>
        ) : (
          <ModelTable label="All starred models" models={starred} defaultName={defaultName} showProvider pulls={pulls} busy={busy} onStar={onStar} onMakeDefault={onMakeDefault} />
        )}
      </div>
    );
  } else if (provider.id === "omlx") {
    const state = omlxState(shown);
    detail = (
      <div className="flex flex-col gap-3">
        <Head provider={provider} status={omlxStatusText(state)} />
        <OmlxPanel
          state={state}
          version={omlxEngine(shown)?.version ?? null}
          onDiskImage={omlxEngine(shown)?.app_on_disk_image === true}
          listing={shown}
          models={modelsOf(shown?.models ?? [], provider.id)}
          pulls={pulls}
          engine={omlx}
          busy={busy}
          error={error}
          onStar={onStar}
          onMakeDefault={onMakeDefault}
          onRemove={(model) => {
            void run(() => actions.remove(model.ref), "Could not remove the model.");
          }}
          onSettings={() => {
            setSheet("omlx");
          }}
          onGetModels={() => {
            setGetFor("omlx");
            setSheet("get");
          }}
          memory={{
            load: (model) => {
              void run(() => actions.memory.load(model.ref), "Could not load the model.");
            },
            unload: (model) => {
              void run(() => actions.memory.unload(model.ref), "Could not take the model out of memory.");
            },
            pin: (model, pinned) => {
              void run(() => actions.memory.pin(model.ref, pinned), pinned ? "Could not pin the model." : "Could not unpin the model.");
            },
          }}
        />
      </div>
    );
  } else if (provider.kind === "mac") {
    detail = (
      <div className="flex flex-col gap-3">
        <Head provider={provider} status="On this Mac · golem manages it" />
        <OllamaPanel
          state={ollamaState(listing)}
          listing={shown}
          models={modelsOf(shown?.models ?? [], provider.id)}
          pulls={pulls}
          setup={setup}
          busy={busy}
          error={error}
          onStar={onStar}
          onMakeDefault={onMakeDefault}
          onRemove={(model) => {
            void run(() => actions.remove(model.ref), "Could not remove the model.");
          }}
          onStop={(model) => {
            void run(() => actions.stop(model.ref), "Could not stop the download.");
          }}
          onGetModels={() => {
            setGetFor("ollama");
            setSheet("get");
          }}
          onSettings={() => {
            setSheet("settings");
          }}
          initialRemoving={initial?.removing ?? null}
        />
      </div>
    );
  } else {
    const where = keyWhere(provider, keys);
    const models = modelsOf(shown?.models ?? [], provider.id);
    detail =
      where.source === null ? (
        <div className="flex flex-col gap-3">
          <Head provider={provider} status="Hosted · needs an API key" />
          <ProviderSetup provider={provider} envVar={where.envVar} golemOnPath={golemOnPath} />
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <Head provider={provider} status={<KeyLine source={where.source} envVar={where.envVar} />}>
            <Menu>
              <MenuTrigger asChild>
                <Button size="sm" kind="ghost" aria-label={`More for ${provider.name}`}>
                  <MoreIcon />
                </Button>
              </MenuTrigger>
              <MenuContent align="end">
                <MenuItem
                  onSelect={() => {
                    setSheet("key");
                  }}
                >
                  Replace or remove the key
                </MenuItem>
              </MenuContent>
            </Menu>
          </Head>
          {errorLine}
          {models.length === 0 ? (
            <p className="rounded-lg border border-dashed border-line-strong p-4 text-sm text-muted">{`golem has not listed any ${provider.name} models yet. They show here once the provider answers.`}</p>
          ) : (
            <HostedModels key={provider.id} providerName={provider.name} models={models} defaultName={defaultName} pulls={pulls} busy={busy} onStar={onStar} onMakeDefault={onMakeDefault} />
          )}
        </div>
      );
  }

  // Get models takes the place of the page: the provider list is hidden while it is open, and it keeps its own state.
  if (sheet === "get") {
    return (
      <GetModelsPage
        listing={shown}
        pulls={pulls}
        onPull={actions.pull}
        onStop={actions.stop}
        onCleanup={actions.cleanup}
        hf={actions.hf}
        library={actions.library}
        onBack={() => {
          setSheet(null);
          setSelected(getFor);
        }}
        engine={getFor}
        onEngine={setGetFor}
        {...(initial?.mlx === undefined ? {} : { initialMlx: initial.mlx })}
        {...(initial?.hf === undefined ? {} : { initialHf: initial.hf })}
        {...(initial?.library === undefined ? {} : { initialLibrary: initial.library })}
        {...(initial?.tab === undefined ? {} : { initialTab: initial.tab })}
        {...(initial?.search === undefined ? {} : { initialSearch: initial.search })}
        {...(initial?.filter === undefined ? {} : { initialFilter: initial.filter })}
      />
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <DefaultModel listing={shown} variant="strip" />
      <div className="flex min-h-0 flex-1 flex-col gap-4 md:flex-row" data-setting="key">
        {/* From md the page stays put: the provider list and the models scroll on their own. */}
        <div data-setting="provider" className="shrink-0 rounded-lg border border-line bg-sunken md:max-h-full md:w-60 md:self-start md:overflow-y-auto">
          <ProviderList groups={groups} selected={selected} onSelect={pick} starredCount={starred.length} models={shown?.models ?? null} omlx={shown} />
          <p className="border-t border-line px-3 py-2 text-meta text-faint">Keys are set in a terminal. This page never sees one.</p>
        </div>
        <div className="min-w-0 flex-1 pb-8 md:min-h-0 md:overflow-y-auto">{detail}</div>
        <OllamaSettingsSheet
          open={sheet === "settings"}
          onOpenChange={(open) => {
            setSheet(open ? "settings" : null);
          }}
          values={ollama}
          onSave={actions.saveOllama}
        />
        <OmlxSettingsSheet
          open={sheet === "omlx"}
          onOpenChange={(open) => {
            setSheet(open ? "omlx" : null);
          }}
        />
        {provider === undefined || provider.kind !== "hosted" ? null : (
          <KeySheet
            provider={provider}
            where={keyWhere(provider, keys)}
            open={sheet === "key"}
            onOpenChange={(open) => {
              setSheet(open ? "key" : null);
            }}
          />
        )}
      </div>
    </div>
  );
}
