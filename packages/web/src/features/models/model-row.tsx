import { type Category, categoryName, contextLabel, priceLabel, recommendedLabel, scoreLabel, sizeLabel, statusLabel, tierLabel } from "@golem/view";
import type { ReactNode } from "react";
import type { ListedModel } from "../../store/models.ts";
import type { PullEntry } from "../../store/pulls.ts";
import { Badge } from "../../ui/badge.tsx";
import { Code } from "../../ui/code.tsx";
import { cn } from "../../ui/cn.ts";
import { CheckIcon } from "../../ui/icons.tsx";
import { ProviderIcon } from "../../ui/provider-icons.tsx";
import { PullBar } from "./pull-bar.tsx";
import { pullShare, pullText, shortName } from "./model-text.ts";

function Command({ children }: { children: ReactNode }) {
  return <Code>{children}</Code>;
}

/** Why a model cannot be used yet, in words for a page that never takes a key. Null when it can be. */
function reason(model: ListedModel, providerMissing: boolean): ReactNode {
  switch (model.status) {
    case "ready":
    case "pulling":
      return null;
    case "needs_key":
      return (
        <>
          Needs a key: run <Command>golem auth set {model.provider}</Command>
        </>
      );
    case "not_installed":
      return providerMissing ? (
        <>
          Ollama is not installed. Run <Command>golem tui</Command>, then <Command>/setup</Command>.
        </>
      ) : (
        "Not downloaded yet"
      );
    case "server_down":
      return model.provider === "ollama" ? (
        <>
          Ollama is not answering. Run <Command>ollama serve</Command>.
        </>
      ) : model.provider === "omlx" ? (
        "oMLX is not running. golem starts it when you pick this model."
      ) : (
        `${model.provider} is not answering.`
      );
  }
}

function Progress({ model, entry }: { model: ListedModel; entry: PullEntry | undefined }) {
  return <PullBar label={`Downloading ${shortName(model.ref)}`} share={pullShare(entry, model.progress)} text={pullText(entry)} />;
}

export type ModelRowProps = {
  model: ListedModel;
  /** The model's provider is a local server whose program is not on this Mac. */
  providerMissing: boolean;
  /** The session uses it. */
  current: boolean;
  /** New sessions use it. */
  isDefault: boolean;
  /** The category filter, so a pick for it can be named. */
  category: Category | null;
  /** The download in flight, from the pulls store. */
  pull: PullEntry | undefined;
  /** Why the last download failed. */
  failed: string | undefined;
  /** A tag after the name, such as `recommended`, beside the one the category filter names. */
  tag?: string | undefined;
  /** One line under the name: why the model is listed. */
  note?: string | undefined;
  /** How long the download takes, shown next to the size. */
  estimate?: string | undefined;
};

/** One line of the list: the name, the facts, and under them what stops it or how far it is. */
export function ModelRow({ model, providerMissing, current, isDefault, category, pull, failed, tag, note, estimate }: ModelRowProps) {
  const profiles = model.profiles ?? [];
  const label = profiles.length > 0 ? profiles.join(", ") : model.label;
  const detail = profiles.length > 0 || model.label !== model.ref ? model.ref : "";
  const usage = [contextLabel(model.ctx), priceLabel(model)].filter((part) => part.length > 0).join(" · ");
  const size = [sizeLabel(model), estimate ?? ""].filter((part) => part.length > 0).join(" · ");
  const status = statusLabel(model, providerMissing);
  // An oMLX model says where it is: pinned, or loaded for now.
  const memory = model.provider !== "omlx" ? "" : model.pinned === true ? "pinned in memory" : model.in_memory === true ? "in memory" : "";
  const facts = [
    { text: usage, tone: "text-muted" },
    { text: memory, tone: "text-allow" },
    { text: size, tone: model.fit === "too_big" ? "text-deny" : "text-muted" },
    { text: status, tone: "text-clay-ink" },
  ].filter((fact) => fact.text.length > 0);
  // General is what every model is without another mark, so it is left to the filter.
  const categories = (model.categories ?? []).filter((category) => category !== "general");
  const recommended = recommendedLabel(model, category);
  const why = reason(model, providerMissing);
  const score = scoreLabel(model);
  const ready = model.status === "ready";
  return (
    <div className="flex items-start gap-2">
      <span className="mt-0.5 grid size-4 shrink-0 place-items-center text-allow">
        {current ? (
          <>
            <CheckIcon />
            <span className="sr-only">current</span>
          </>
        ) : null}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          {model.provider === "ollama" || model.provider === "omlx" ? (
            <ProviderIcon provider={model.provider} name={model.provider === "omlx" ? "oMLX" : "Ollama"} width="14" height="14" className="mt-0.5 shrink-0 self-center text-muted" />
          ) : null}
          <span className={cn("text-sm font-medium", ready ? "text-ink" : "text-muted")}>{label}</span>
          {detail === "" ? null : <span className="text-meta text-faint">{detail}</span>}
          {isDefault ? <Badge className="px-1.5 py-0">default</Badge> : null}
          {tag === undefined || tag === "" ? null : <Badge className="px-1.5 py-0 text-allow">{tag}</Badge>}
          {tierLabel(model) === "" ? null : <Badge className="px-1.5 py-0 text-faint">{tierLabel(model)}</Badge>}
          {recommended === "" ? null : <Badge className="px-1.5 py-0 text-allow">{recommended}</Badge>}
          {categories.map((category) => (
            <Badge key={category} className="px-1.5 py-0 text-faint">
              {categoryName(category)}
            </Badge>
          ))}
        </div>
        {note === undefined || note === "" ? null : <p className="mt-0.5 text-xs text-muted">{note}</p>}
        {score === "" ? null : <p className="mt-0.5 text-xs text-muted">{score}</p>}
        {score === "" ? null : <p className="mt-0.5 text-xs text-muted">{score}</p>}
        {why === null ? null : <p className="mt-0.5 text-xs text-muted">{why}</p>}
        {model.status === "pulling" ? <Progress model={model} entry={pull} /> : null}
        {failed === undefined ? null : <p className="mt-0.5 text-xs text-deny">Download failed: {failed}</p>}
      </div>
      <span className="flex shrink-0 flex-col items-end text-meta">
        {facts.map((fact) => (
          <span key={fact.text} className={cn("whitespace-nowrap", fact.tone)}>
            {fact.text}
          </span>
        ))}
      </span>
    </div>
  );
}
