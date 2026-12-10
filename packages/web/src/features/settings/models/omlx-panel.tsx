import { useState } from "react";
import type { ListedModel, ModelListResult } from "../../../store/models.ts";
import type { PullsSnapshot } from "../../../store/pulls.ts";
import { Button } from "../../../ui/button.tsx";
import { Output } from "../../setup/setup-form.tsx";
import type { EngineActions } from "../../setup/use-engine-actions.ts";
import { isStarred, type OmlxState } from "./derive.ts";
import { ModelTable, type MemoryActions } from "./models-table.tsx";

export type OmlxPanelProps = {
  /** Null: the daemon does not list oMLX. */
  state: OmlxState | null;
  version: string | null;
  /** The running oMLX app was opened from its disk image, so it stops when the image is ejected. */
  onDiskImage?: boolean;
  listing: ModelListResult | null;
  /** oMLX's models, as `model.list` has them. */
  models: readonly ListedModel[];
  pulls: PullsSnapshot;
  engine: EngineActions;
  busy: boolean;
  /** Where the last star or default call failed, if it did. */
  error: string | null;
  onStar: (model: ListedModel) => void;
  onMakeDefault: (model: ListedModel) => void;
  /** Deletes the model's files. */
  onRemove: (model: ListedModel) => void;
  onSettings: () => void;
  /** Opens Get models for oMLX. */
  onGetModels: () => void;
  /** Load, unload and pin. */
  memory: MemoryActions;
};

const NOTE = "text-sm text-muted";
const LINK = "font-medium text-clay-ink underline underline-offset-4";

/** The install or the start of oMLX, brew's output as a log, and what went wrong, in the daemon's words. */
function EngineLine({ engine }: { engine: EngineActions }) {
  const { running, error, noBrew, output } = engine.state;
  const brewFailed = running === null && engine.method === "brew" && (noBrew || error?.action === "install");
  return (
    <>
      {running === "install" ? (
        <p role="status" className={NOTE}>
          {engine.method === "app" ? "Installing the oMLX app…" : "Installing oMLX with Homebrew…"}
        </p>
      ) : null}
      {running === "start" ? (
        <p role="status" className={NOTE}>
          Starting oMLX…
        </p>
      ) : null}
      {noBrew ? (
        <p className={NOTE}>
          Homebrew is not installed, so golem can&apos;t install oMLX with it. Install the oMLX app instead, or get it at{" "}
          <a href="https://omlx.ai" target="_blank" rel="noreferrer" className={LINK}>
            omlx.ai
          </a>
          , then come back here.
        </p>
      ) : null}
      {error === null ? null : (
        <p role="alert" className="text-sm text-deny">
          {error.text}
        </p>
      )}
      <Output output={output} running={running === "install" || error?.action === "install"} />
      {brewFailed || (running === null && engine.method === "app" && error?.action === "install") ? (
        <div>
          <Button size="sm" kind={brewFailed ? "primary" : undefined} onClick={() => engine.install("app")}>
            {brewFailed ? "Install the oMLX app instead" : "Try the oMLX app install again"}
          </Button>
        </div>
      ) : null}
    </>
  );
}

/**
 * oMLX's page: not installed (Install oMLX, or the app from omlx.ai), installed but stopped (Start oMLX),
 * and running, started by golem or by the oMLX app, with its models. What it says of memory and pins is
 * the models table of step 18.14.7; here the models are the ones `model.list` has, with their stars.
 */
export function OmlxPanel({ state, version, onDiskImage = false, listing, models, pulls, engine, busy, error, onStar, onMakeDefault, onRemove, onSettings, onGetModels, memory }: OmlxPanelProps) {
  const [removing, setRemoving] = useState<string | null>(null);
  const working = engine.state.running !== null;
  const installing = engine.state.running === "install";
  if (state === null || state === "unavailable") {
    return <p className="max-w-prose rounded-lg border border-dashed border-line-strong p-4 text-sm text-muted">oMLX runs MLX models on the chip of a Mac with Apple silicon. This computer can&apos;t run it, so golem uses Ollama here.</p>;
  }
  if (state === "not_installed") {
    return (
      <div className="flex flex-col gap-3">
        <p className="max-w-prose text-sm text-muted">oMLX runs models on the chip of this Mac. It can answer several chats at once, and it keeps long chats ready on disk, so they pick up fast after a restart.</p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {installing ? (
            <Button size="sm" onClick={engine.cancelInstall}>
              Stop the install
            </Button>
          ) : (
            <Button size="sm" kind="primary" disabled={working} onClick={() => engine.install()}>
              Install oMLX
            </Button>
          )}
          <a href="https://omlx.ai" target="_blank" rel="noreferrer" className={`text-sm ${LINK}`}>
            or get the app at omlx.ai
          </a>
        </div>
        <EngineLine engine={engine} />
      </div>
    );
  }
  if (state === "stopped") {
    return (
      <div className="flex flex-col gap-3">
        <p className="max-w-prose text-sm text-muted">{working ? "Starting oMLX…" : "oMLX is installed but not running."}</p>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button size="sm" kind="primary" disabled={working} onClick={engine.start}>
            Start oMLX
          </Button>
          <Button size="sm" aria-label="oMLX settings" onClick={onSettings}>
            Settings
          </Button>
        </div>
        <p className="text-sm text-faint">golem starts it when you pick an oMLX model.</p>
        <EngineLine engine={engine} />
      </div>
    );
  }
  const defaultName = listing?.default ?? null;
  const target = models.find((model) => model.ref === removing) ?? null;
  const ready = models.filter((model) => model.status !== "pulling");
  const loaded = ready.filter((model) => model.in_memory === true);
  const inMemory = loaded.length;
  const usedGb = Math.round(loaded.reduce((sum, model) => sum + (model.size_gb ?? 0), 0) * 10) / 10;
  const ramGb = listing?.ram_gb ?? null;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted">
        <span>{`${models.filter(isStarred).length} of ${ready.length} starred`}</span>
        {inMemory === 0 ? null : <span>{`${inMemory} in memory`}</span>}
        {version === null ? null : <span>{`Version ${version}`}</span>}
        <span className="ml-auto flex flex-wrap items-center gap-1.5">
          <Button size="sm" kind="primary" onClick={onGetModels}>
            Get models
          </Button>
          <Button size="sm" aria-label="oMLX settings" onClick={onSettings}>
            Settings
          </Button>
        </span>
      </div>
      {onDiskImage ? (
        <p role="status" className="text-sm text-deny">
          oMLX runs from its disk image. Move it to Applications: it stops working when the disk image is ejected.
        </p>
      ) : null}
      <EngineLine engine={engine} />
      {error === null ? null : (
        <p role="alert" className="text-sm text-deny">
          {error}
        </p>
      )}
      {models.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line-strong p-4 text-sm text-muted">
          {state === "running_app" ? "The oMLX app has no models yet. Add one in the app, and it shows here." : "oMLX has no models yet. Add one to its models folder, and it shows here."}
        </p>
      ) : (
        <>
          <ModelTable label="oMLX models" models={models} defaultName={defaultName} pulls={pulls} busy={busy} onStar={onStar} onMakeDefault={onMakeDefault}
            onRemove={(model) => {
              setRemoving(model.ref);
            }}
            memory={memory}
          />
          {target === null ? null : (
            <div role="group" aria-label={`Remove ${target.label}`} className="flex flex-col gap-2 rounded-lg bg-wait-soft p-3 text-sm">
              <p>{`Remove ${target.label} from oMLX? It deletes the model's files${target.size_gb === null || target.size_gb === undefined ? "." : ` and frees ${target.size_gb} GB.`}`}</p>
              {target.in_memory === true || target.pinned === true ? <p>{`It is ${target.pinned === true ? "pinned in" : "loaded in"} memory, so oMLX unloads it first.`}</p> : null}
              <span className="flex gap-2">
                <Button
                  size="sm"
                  kind="danger"
                  disabled={busy}
                  onClick={() => {
                    onRemove(target);
                    setRemoving(null);
                  }}
                >
                  Remove
                </Button>
                <Button
                  size="sm"
                  onClick={() => {
                    setRemoving(null);
                  }}
                >
                  Keep it
                </Button>
              </span>
            </div>
          )}
          {ramGb === null ? null : <p className="text-sm text-faint">{`Memory ${usedGb} of ${ramGb} GB in use by oMLX models`}</p>}
        </>
      )}
    </div>
  );
}
