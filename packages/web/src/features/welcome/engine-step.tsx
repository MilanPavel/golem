import { OLLAMA_DOWNLOAD_URL, providerName } from "@golem/view";
import { useEffect, useId, useRef } from "react";
import { Button } from "../../ui/button.tsx";
import { cn } from "../../ui/cn.ts";
import { fieldClass } from "../../ui/input.tsx";
import { AddKey, NoGolemHint, canAddKey } from "../setup/add-key.tsx";
import { Output, type KeyProvider } from "../setup/setup-form.tsx";
import type { SetupActionsState } from "../setup/use-setup-actions.ts";
import { foundWord, type LocalEngine, type OmlxPhase } from "./engine-pick.ts";
import { StepCard, Working } from "./step-card.tsx";

export type EngineChoice = "local" | "key";

/** Where Ollama is, as the card draws it. `no_brew` has no Homebrew to install it with. `stray` is a server left from an install that was removed. */
export type OllamaPhase = "missing" | "installing" | "starting" | "no_brew" | "stopped" | "stray" | "running";

/** The oMLX half of the step. Present on a Mac with Apple silicon, where "On your computer" asks which engine runs the models. */
export type OmlxEngineProps = {
  phase: OmlxPhase;
  version?: string | null;
  /** The oMLX models downloaded, for its line. */
  downloaded: number;
  actions: SetupActionsState;
  /** `app` installs the oMLX app from its disk image, for a network where Homebrew cannot build oMLX. */
  onInstall: (method?: "brew" | "app") => void;
  /** How the install that ran last went. */
  method?: "brew" | "app";
  onCancelInstall: () => void;
  onStart: () => void;
  /** The engine that runs the models, and its change. */
  runWith: LocalEngine;
  onRunWith: (engine: LocalEngine) => void;
};

export type EngineStepProps = {
  omlx?: OmlxEngineProps | null;
  choice: EngineChoice;
  onChoice: (choice: EngineChoice) => void;
  ollama: OllamaPhase;
  /** The models Ollama holds, for its line. */
  downloaded: number;
  /** Ollama's version, when the page knows it. The daemon does not send it yet. */
  version?: string | null;
  actions: SetupActionsState;
  onInstall: () => void;
  onCancelInstall: () => void;
  onStart: () => void;
  /** `Check again` of a card; `from` names the card, so the answer shows there. */
  onCheck: (from: string) => void;
  providers: readonly KeyProvider[];
  /** False when the daemon found no `golem` on the PATH: the terminal line then says where to get it. */
  golemOnPath?: boolean;
  provider: string;
  onProvider: (id: string) => void;
  /** The engine is ready: Ollama runs, or the chosen provider has its key. */
  ready: boolean;
  onContinue: () => void;
};

const choices = (apple: boolean): { id: EngineChoice; name: string; detail: string }[] => [
  { id: "local", name: "On your computer", detail: apple ? "Models run on your computer. Nothing leaves it. Free." : "Models run on your computer with Ollama. Nothing leaves it. Free." },
  { id: "key", name: "With an API key", detail: "Anthropic, OpenAI and others. Bigger models; you pay per use." },
];

const LINK =
  "rounded-md px-2 py-1 text-sm font-medium text-clay-ink underline underline-offset-2 outline-offset-2 outline-clay focus-visible:outline-2";

const OMLX_URL = "https://omlx.ai";

const ENGINES: { id: LocalEngine; name: string; detail: string }[] = [
  { id: "ollama", name: "Ollama", detail: "Works with the most models. Takes turns when busy." },
  { id: "omlx", name: "oMLX", detail: "Made for Apple Silicon. Answers several at once, keeps long chats fast." },
];

/** "Run models with": the engine of "On your computer", with what golem found of each. */
function RunWith({ ollama, omlx }: { ollama: OllamaPhase; omlx: OmlxEngineProps }) {
  const name = useId();
  const words: Record<LocalEngine, string> = { ollama: foundWord(ollama), omlx: foundWord(omlx.phase) };
  return (
    <fieldset className="flex w-full flex-col gap-1 rounded-md border border-line p-3 text-left">
      <legend className="px-1 text-sm font-semibold">Run models with</legend>
      {ENGINES.map((item) => (
        <label key={item.id} className="flex cursor-pointer items-start gap-3 rounded-md px-2 py-1.5 has-focus-visible:outline-2 has-focus-visible:outline-clay">
          <input
            type="radio"
            name={name}
            value={item.id}
            checked={omlx.runWith === item.id}
            onChange={() => {
              omlx.onRunWith(item.id);
            }}
            className="mt-1 accent-clay"
          />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="font-semibold">{item.name}</span>
            <span className="text-sm text-muted">{item.detail}</span>
          </span>
          <span className="text-sm text-muted">{words[item.id]}</span>
        </label>
      ))}
      <p className="px-2 pt-1 text-sm text-muted">You can add the other one later in Settings › Models.</p>
    </fieldset>
  );
}

function OmlxCard({ omlx }: { omlx: OmlxEngineProps }) {
  const { phase, actions, onInstall, onCancelInstall, onStart, version, downloaded, method = "brew" } = omlx;
  const appButton = (
    <Button size="sm" kind="ink" disabled={actions.running !== null} onClick={() => onInstall("app")}>
      {method === "app" && actions.error !== null ? "Try the oMLX app install again" : "Install the oMLX app instead"}
    </Button>
  );
  const alert =
    actions.error === null ? null : (
      <p role="alert" className="text-sm text-deny">
        {actions.error.text}
      </p>
    );
  const site = (
    <a href={OMLX_URL} target="_blank" rel="noopener noreferrer" className={LINK}>
      or get the app at omlx.ai ↗<span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
  switch (phase) {
    case "app":
      return <StepCard mark="ok" name="oMLX" detail="Running · the oMLX app" />;
    case "running": {
      const have = downloaded === 0 ? "no models yet" : `${downloaded} model${downloaded === 1 ? "" : "s"} downloaded`;
      return <StepCard mark="ok" name="oMLX" detail={["Running", version, have].filter((part) => part !== null && part !== undefined).join(" · ")} />;
    }
    case "installing":
      return (
        <StepCard
          mark="spin"
          name="oMLX"
          detail={method === "app" ? "Installing the oMLX app…" : "Installing with Homebrew…"}
          fix={
            <Button size="sm" onClick={onCancelInstall}>
              Stop
            </Button>
          }
        >
          <Output output={actions.output} running />
        </StepCard>
      );
    case "starting":
      return <StepCard mark="spin" name="oMLX" detail="Starting oMLX…" />;
    case "no_brew":
      return (
        <StepCard mark="attn" name="oMLX" detail="Not installed, and Homebrew isn't here to install it." fix={<>{appButton}{site}</>}>
          <p className="text-sm text-muted">Install the app, and golem goes on by itself.</p>
          {alert}
        </StepCard>
      );
    case "stopped":
      return (
        <StepCard
          mark="attn"
          name="oMLX"
          detail="Installed, but not running."
          fix={
            <Button size="sm" kind="ink" disabled={actions.running !== null} onClick={onStart}>
              Start oMLX
            </Button>
          }
        >
          {alert}
        </StepCard>
      );
    case "missing":
      return (
        <StepCard
          mark="attn"
          name="oMLX"
          detail="Not installed. golem uses it to run models on your Mac."
          fix={
            <>
              <Button size="sm" kind="ink" disabled={actions.running !== null} onClick={() => onInstall()}>
                Install oMLX
              </Button>
              {actions.error?.action === "install" ? appButton : null}
              {site}
            </>
          }
        >
          <p className="text-sm text-muted">Installs with Homebrew</p>
          {alert}
          {actions.error?.action === "install" ? <Output output={actions.output} running /> : null}
        </StepCard>
      );
  }
}

function OllamaCard({ props }: { props: EngineStepProps }) {
  const { ollama, actions, onInstall, onCancelInstall, onStart, onCheck, downloaded, version } = props;
  const checking = actions.running === "check" && actions.from === "ollama";
  const error = actions.error === null ? null : actions.error.action === "check" ? (actions.from === "ollama" ? actions.error.text : null) : actions.error.text;
  const alert =
    error === null ? null : (
      <p role="alert" className="text-sm text-deny">
        {error}
      </p>
    );
  switch (ollama) {
    case "running": {
      const have = downloaded === 0 ? "no models yet" : `${downloaded} model${downloaded === 1 ? "" : "s"} downloaded`;
      return <StepCard mark="ok" name="Ollama" detail={["Running", version, have].filter((part) => part !== null && part !== undefined).join(" · ")} />;
    }
    case "installing":
      return (
        <StepCard
          mark="spin"
          name="Ollama"
          detail="Installing with Homebrew…"
          fix={
            <Button size="sm" onClick={onCancelInstall}>
              Stop
            </Button>
          }
        >
          <Output output={actions.output} running />
        </StepCard>
      );
    case "starting":
      return <StepCard mark="spin" name="Ollama" detail="Starting Ollama…" />;
    case "no_brew":
      return (
        <StepCard
          mark="attn"
          name="Ollama"
          detail="Not installed, and Homebrew isn't here to install it."
          fix={
            <>
              <a href={OLLAMA_DOWNLOAD_URL} target="_blank" rel="noopener noreferrer" className={LINK}>
                Download Ollama ↗<span className="sr-only"> (opens in a new tab)</span>
              </a>
              {checking ? (
                <Working>Checking…</Working>
              ) : (
                <Button size="sm" onClick={() => onCheck("ollama")}>
                  Check again
                </Button>
              )}
            </>
          }
        >
          {alert}
        </StepCard>
      );
    case "stopped":
      return (
        <StepCard
          mark="attn"
          name="Ollama"
          detail="Installed, but not running."
          fix={
            <Button size="sm" kind="ink" disabled={actions.running !== null} onClick={onStart}>
              Start Ollama
            </Button>
          }
        >
          {alert}
        </StepCard>
      );
    case "stray":
      return (
        <StepCard
          mark="attn"
          name="Ollama"
          detail="Ollama is still running from an install that was removed. Quit it, then install Ollama again."
          fix={
            <Button size="sm" kind="ink" disabled={actions.running !== null} onClick={onInstall}>
              Install Ollama
            </Button>
          }
        >
          <p className="text-sm text-muted">The models you downloaded are kept.</p>
          {alert}
        </StepCard>
      );
    case "missing":
      return (
        <StepCard
          mark="attn"
          name="Ollama"
          detail="Not installed. golem uses it to run models on your computer."
          fix={
            <Button size="sm" kind="ink" disabled={actions.running !== null} onClick={onInstall}>
              Install Ollama
            </Button>
          }
        >
          <p className="text-sm text-muted">Installs with Homebrew · about 200 MB</p>
          {alert}
        </StepCard>
      );
  }
}

function KeyCard({ props }: { props: EngineStepProps }) {
  const { providers, provider, onProvider, actions, onCheck, golemOnPath = true } = props;
  const inApp = canAddKey();
  const id = useId();
  const chosen = providers.find((item) => item.id === provider) ?? providers[0];
  if (chosen === undefined) return null;
  const checking = actions.running === "check" && actions.from === "key";
  const name = providerName(chosen.id);
  const select = (
    <div className="flex items-center gap-2">
      <label htmlFor={`${id}-provider`} className="sr-only">
        Provider
      </label>
      <select
        id={`${id}-provider`}
        value={chosen.id}
        onChange={(event) => {
          onProvider(event.target.value);
        }}
        className={cn(fieldClass, "w-auto min-w-44")}
      >
        {providers.map((item) => (
          <option key={item.id} value={item.id}>
            {item.saved ? `${item.name} · key saved` : item.name}
          </option>
        ))}
      </select>
    </div>
  );
  if (chosen.saved) {
    return (
      <StepCard mark="ok" name={name} detail="Key saved in your macOS Keychain.">
        {select}
      </StepCard>
    );
  }
  return (
    <StepCard mark="attn" name={name} detail="No key yet. Keys live in your macOS Keychain; the browser never sees them.">
      {select}
      {inApp ? null : <p className="text-sm text-muted">Run this in a terminal, paste the key when asked:</p>}
      <div className="flex flex-wrap items-center gap-2">
        <AddKey provider={chosen.id} inApp={inApp} disabled={actions.running !== null} />
        {checking ? (
          <Working>Checking…</Working>
        ) : (
          <Button
            size="sm"
            disabled={actions.running !== null}
            onClick={() => {
              onCheck("key");
            }}
          >
            Check again
          </Button>
        )}
      </div>
      <NoGolemHint golemOnPath={golemOnPath} inApp={inApp} />
      {actions.error?.action === "check" && actions.from === "key" ? (
        <p role="alert" className="text-sm text-deny">
          {actions.error.text}
        </p>
      ) : null}
    </StepCard>
  );
}

/** Engine: how golem thinks. Two choices, the part that goes with the chosen one, and Continue once it is ready. */
export function EngineStep(props: EngineStepProps) {
  const { choice, onChoice, ready, onContinue, omlx } = props;
  const asking = omlx !== null && omlx !== undefined;
  const engine: LocalEngine = asking ? omlx.runWith : "ollama";
  const next = useRef<HTMLButtonElement>(null);
  // Continue takes focus once the engine is ready, so Enter goes on.
  const wasReady = useRef(false);
  useEffect(() => {
    if (ready && !wasReady.current) next.current?.focus();
    wasReady.current = ready;
  }, [ready]);
  return (
    <>
      <h2 className="font-prose text-2xl font-normal tracking-tight text-balance">How should golem think?</h2>
      <div role="group" aria-label="How golem thinks" className="grid w-full grid-cols-1 gap-2.5 text-left sm:grid-cols-2">
        {choices(asking).map((item) => (
          <button
            key={item.id}
            type="button"
            aria-pressed={choice === item.id}
            onClick={() => {
              onChoice(item.id);
            }}
            className={cn(
              "flex cursor-pointer flex-col gap-1 rounded-md border border-line-strong bg-surface px-3.5 py-3 text-left outline-offset-2 outline-clay focus-visible:outline-2",
              choice === item.id && "border-clay ring-1 ring-clay ring-inset",
            )}
          >
            <span className="font-semibold">{item.name}</span>
            <span className="text-sm text-muted">{item.detail}</span>
          </button>
        ))}
      </div>
      {asking && choice === "local" ? <RunWith ollama={props.ollama} omlx={omlx} /> : null}
      <ul aria-label={choice === "local" ? (engine === "omlx" ? "oMLX" : "Ollama") : "API key"} className="flex w-full list-none flex-col gap-2 p-0">
        {choice === "local" ? asking && engine === "omlx" ? <OmlxCard omlx={omlx} /> : <OllamaCard props={props} /> : <KeyCard props={props} />}
      </ul>
      <div className="flex items-center justify-center gap-2.5">
        <Button ref={next} kind={ready ? "ink" : "secondary"} disabled={!ready} onClick={onContinue}>
          Continue
        </Button>
      </div>
    </>
  );
}
