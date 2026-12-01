import { namesModel } from "@golem/view";
import { useEffect, useRef, useState } from "react";
import type { ModelListResult } from "../../store/models.ts";
import { useModelList } from "../../store/page-context.tsx";
import { Button } from "../../ui/button.tsx";
import { cn } from "../../ui/cn.ts";
import { Code } from "../../ui/code.tsx";
import { openModelDialog, shortName } from "../models/index.ts";
import { providerEntry } from "./models/derive.ts";

/** What the listing says about the model new chats start on. */
export type DefaultModelState =
  | { kind: "set"; name: string; provider: string; where: "on this Mac, free" | "hosted, paid" }
  | { kind: "broken"; name: string; reason: string }
  | { kind: "none" };

/** Every broken default ends the same way: what it means for a new chat. */
const CANT_START = "New chats can't start on it.";

/** The state of the default from `model.list`, with no call of its own. A model that is gone, not installed or without a key is broken. */
export function defaultModelState(listing: ModelListResult): DefaultModelState {
  if (listing.default === null) return { kind: "none" };
  const model = listing.models.find((item) => namesModel(item, listing.default));
  if (model === undefined) return { kind: "broken", name: listing.default, reason: `Not in the model list any more. ${CANT_START}` };
  const name = shortName(model.ref);
  const provider = providerEntry(model.provider)?.name ?? model.provider;
  switch (model.status) {
    case "not_installed":
      return { kind: "broken", name, reason: `Not on this Mac any more. ${CANT_START}` };
    case "needs_key":
      return { kind: "broken", name, reason: `${provider} has no API key. ${CANT_START}` };
    case "server_down":
      return { kind: "broken", name, reason: `${provider} is not running. ${CANT_START}` };
    default:
      return { kind: "set", name, provider, where: model.tier === "local" ? "on this Mac, free" : "hosted, paid" };
  }
}

/** True for a few seconds after the default changed while the page was open: the line says `Saved to config.toml`. */
function useSaved(current: string | null | undefined): boolean {
  const before = useRef(current);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (current === undefined || before.current === current) return undefined;
    const first = before.current === undefined;
    before.current = current;
    if (first) return undefined;
    setSaved(true);
    const timer = setTimeout(() => {
      setSaved(false);
    }, 4000);
    return () => {
      clearTimeout(timer);
    };
  }, [current]);
  return saved;
}

const HELP = "Every new chat starts on it. Picking another model in a chat changes only that chat; the default stays.";
const NONE = "None yet. A new chat asks you to pick one.";

export type DefaultModelProps = {
  /** `model.list`, or null before it answered. */
  listing: ModelListResult | null;
  /** The strip tops Settings › Models; the row is the first line of Settings › Chat. */
  variant: "strip" | "row";
};

/**
 * The default model: one name everywhere, **Default model**. Its Change… opens the model dialog in default mode, which
 * saves through `setDefaultModel`. It has three states: set, broken (amber, with the reason) and none (dashed).
 */
export function DefaultModel({ listing, variant }: DefaultModelProps) {
  const saved = useSaved(listing?.default);
  if (listing === null) return null;
  const state = defaultModelState(listing);
  const button = (
    <Button
      size="sm"
      kind={state.kind === "set" ? "secondary" : "primary"}
      onClick={(event) => {
        openModelDialog({ sessionId: null, mode: "default", returnTo: event.currentTarget });
      }}
    >
      {state.kind === "none" ? "Pick a model…" : "Change…"}
    </Button>
  );
  const name = state.kind === "none" ? <span className="text-faint">None yet</span> : <Code>{state.name}</Code>;
  const tone = state.kind === "none" ? "border-dashed border-line-strong" : state.kind === "broken" ? "border-wait bg-wait-soft" : "border-line bg-surface";
  if (variant === "row") {
    const help = state.kind === "broken" ? <span className="text-wait">{state.reason}</span> : state.kind === "none" ? NONE : saved ? "Saved to config.toml" : HELP;
    return (
      <div role="group" aria-label="Default model" data-setting="default-model" className={cn("mb-6 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border px-4 py-3", tone)}>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex flex-wrap items-baseline gap-2 text-sm font-medium text-ink">Default model {name}</span>
          <span className="text-sm text-muted">{help}</span>
        </div>
        {button}
      </div>
    );
  }
  return (
    <div role="group" aria-label="Default model" data-setting="default-model" className={cn("flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border px-4 py-2.5 text-sm", tone)}>
      <span className="text-meta font-semibold tracking-wide text-faint uppercase">Default model</span>
      {state.kind === "none" ? (
        <span className="text-muted">{NONE}</span>
      ) : (
        <>
          {name}
          {state.kind === "broken" ? (
            <span className="flex items-center gap-1.5 text-wait">
              <i aria-hidden="true" className="size-2 rounded-full bg-wait" />
              {state.reason}
            </span>
          ) : (
            <>
              <span className="text-muted">{`${state.provider} · ${state.where}`}</span>
              <span className="text-muted">{saved ? "· Saved to config.toml" : "· New chats start on it"}</span>
            </>
          )}
        </>
      )}
      <span className="ml-auto">{button}</span>
    </div>
  );
}

/** The row of Settings › Chat: it reads the listing itself. */
export function ChatDefaultModel() {
  const listing = useModelList();
  return <DefaultModel listing={listing.data ?? null} variant="row" />;
}
