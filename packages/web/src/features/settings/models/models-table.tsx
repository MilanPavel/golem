import { namesModel } from "@golem/view";
import type { ListedModel } from "../../../store/models.ts";
import type { PullEntry, PullsSnapshot } from "../../../store/pulls.ts";
import { Badge } from "../../../ui/badge.tsx";
import { Button } from "../../../ui/button.tsx";
import { cn } from "../../../ui/cn.ts";
import { Code } from "../../../ui/code.tsx";
import { MoreIcon } from "../../../ui/icons.tsx";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "../../../ui/menu.tsx";
import { HuggingFaceIcon } from "../../../ui/hugging-face-icon.tsx";
import { ProviderIcon } from "../../../ui/provider-icons.tsx";
import { hfPull, hfPullSource, pullShare, pullText, shortName } from "../../models/model-text.ts";
import { PullBar } from "../../models/pull-bar.tsx";
import { priceText, providerEntry, speedText, toolsText } from "./derive.ts";

export type ModelTableProps = {
  /** What the table is, for screen readers. */
  label: string;
  models: readonly ListedModel[];
  /** The model new chats start on: the one that gets the DEFAULT tag. */
  defaultName: string | null;
  /** Adds a Provider column: the table mixes providers. */
  showProvider?: boolean;
  /** The table is Ollama's: it has Speed here and Remove, and shows downloads. */
  local?: boolean;
  pulls: PullsSnapshot;
  /** A call is on its way: the buttons wait for it. */
  busy: boolean;
  onStar: (model: ListedModel) => void;
  /** Makes the model the default: each row's ⋯ menu has it. */
  onMakeDefault?: (model: ListedModel) => void;
  onRemove?: (model: ListedModel) => void;
  onStop?: (model: ListedModel) => void;
  /** The table is oMLX's: an In memory column, and Load, Unload and Pin in each row's ⋯ menu. */
  memory?: MemoryActions;
};

/** What a row can do about memory. Each call rejects with the words to show. */
export type MemoryActions = {
  load: (model: ListedModel) => void;
  unload: (model: ListedModel) => void;
  pin: (model: ListedModel, pinned: boolean) => void;
};

/** A context window as the table shows it: `40K` tokens. A dash when the daemon does not say. */
function contextText(ctx: number | null | undefined): string {
  if (ctx === null || ctx === undefined || ctx <= 0) return "—";
  return ctx >= 1_000_000 ? `${Math.round(ctx / 100_000) / 10}M` : `${Math.round(ctx / 1024)}K`;
}

const TH = "px-3 py-2 text-left text-meta font-semibold tracking-wide text-faint uppercase";
const TD = "px-3 py-2 align-middle";

/** Where an Ollama model came from: Hugging Face for an `ollama/hf.co/` ref, the Ollama library for the rest. The words hide on a narrow screen, the icon stays. */
function Source({ model }: { model: ListedModel }) {
  const hf = model.ref.startsWith("ollama/hf.co/");
  const text = hf ? "Hugging Face" : "Ollama library";
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap" title={text}>
      {hf ? <HuggingFaceIcon width="16" height="16" /> : <ProviderIcon provider="ollama" width="16" height="16" className="text-muted" />}
      <span className="max-sm:sr-only">{text}</span>
    </span>
  );
}

/** Where an oMLX model is: pinned and kept, loaded for now, or on disk only. The pin is a toggle beside it. */
function MemoryCell({ model, busy, onPin }: { model: ListedModel; busy: boolean; onPin: (model: ListedModel, pinned: boolean) => void }) {
  const pinned = model.pinned === true;
  const state = pinned ? "Pinned" : model.in_memory === true ? "In memory" : null;
  return (
    <span className="flex items-center gap-1.5 whitespace-nowrap">
      {state === null ? (
        <span className="text-faint" title="Not in memory. oMLX loads it when you ask.">
          <span aria-hidden="true">—</span>
          <span className="sr-only">Not in memory</span>
        </span>
      ) : (
        <>
          <span aria-hidden="true" className="size-2 rounded-full bg-allow" />
          {state}
        </>
      )}
      <button
        type="button"
        aria-pressed={pinned}
        aria-label={`Keep ${model.label} in memory`}
        title={pinned ? "Pinned: oMLX keeps it in memory" : "Pin it in memory"}
        disabled={busy}
        onClick={() => {
          onPin(model, !pinned);
        }}
        className={cn("grid size-6 place-items-center rounded-sm outline-offset-2 outline-clay hover:bg-line focus-visible:outline-2 disabled:opacity-50", pinned ? "text-clay-ink" : "text-faint")}
      >
        <PinGlyph />
      </button>
    </span>
  );
}

function PinGlyph({ className }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M9.5 2.5 13.5 6.5 11.5 7.5 10 11 5 6 8.500 4.500Z" />
      <path d="M5 11 2.500 13.500" />
    </svg>
  );
}

/** The star: on is clay and a filled star, off an outline. It is a toggle, so its name stays the same. */
function Star({ model, busy, onStar }: { model: ListedModel; busy: boolean; onStar: (model: ListedModel) => void }) {
  const on = model.starred === true;
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={`Show ${model.label} in the model menu`}
      title={on ? "In the model menu" : "Not in the model menu"}
      disabled={busy}
      onClick={() => {
        onStar(model);
      }}
      className={cn(
        "grid size-7 place-items-center rounded-sm text-base outline-offset-2 outline-clay hover:bg-line focus-visible:outline-2 disabled:opacity-50",
        on ? "text-clay-ink" : "text-faint",
      )}
    >
      <span aria-hidden="true">{on ? "★" : "☆"}</span>
    </button>
  );
}

/** A row's ⋯ menu. On the default's row, Make default is `✓ Default model` and cannot be pressed. */
function RowMenu({ model, isDefault, busy, onMakeDefault, memory }: { model: ListedModel; isDefault: boolean; busy: boolean; onMakeDefault: (model: ListedModel) => void; memory?: MemoryActions | undefined }) {
  const pinned = model.pinned === true;
  const loaded = model.in_memory === true;
  return (
    <Menu>
      <MenuTrigger asChild>
        <Button size="sm" kind="ghost" aria-label={`More for ${model.label}`}>
          <MoreIcon />
        </Button>
      </MenuTrigger>
      <MenuContent align="end">
        <MenuItem
          disabled={isDefault || busy}
          onSelect={() => {
            onMakeDefault(model);
          }}
        >
          {isDefault ? "✓ Default model" : "Make default"}
        </MenuItem>
        {memory === undefined ? null : (
          <>
            <MenuSeparator />
            <MenuItem
              disabled={busy}
              onSelect={() => {
                memory.pin(model, !pinned);
              }}
            >
              {pinned ? "Unpin from memory" : "Pin in memory"}
            </MenuItem>
            <MenuItem
              disabled={busy || pinned}
              onSelect={() => {
                if (loaded) memory.unload(model);
                else memory.load(model);
              }}
            >
              {loaded ? "Unload from memory" : "Load into memory"}
            </MenuItem>
          </>
        )}
      </MenuContent>
    </Menu>
  );
}

function Pulling({ model, entry, onStop, busy }: { model: ListedModel; entry: PullEntry | undefined; onStop?: (model: ListedModel) => void; busy: boolean }) {
  const hf = hfPull(model.ref);
  return (
    <tr className="border-t border-line">
      <td className={TD} />
      <td className={TD}>
        <Code>{hf === null ? shortName(model.ref) : hf.repo}</Code>
        <small className="block text-sm text-faint">{hf === null ? "Downloading" : hfPullSource(hf.quant, entry)}</small>
      </td>
      <td className={TD} colSpan={3}>
        <PullBar label={`Downloading ${shortName(model.ref)}`} share={pullShare(entry, model.progress)} text={pullText(entry)} />
      </td>
      <td className={cn(TD, "text-right")}>
        {onStop === undefined ? null : (
          <Button
            size="sm"
            kind="ghost"
            disabled={busy}
            onClick={() => {
              onStop(model);
            }}
            aria-label={`Stop downloading ${shortName(model.ref)}`}
          >
            Stop
          </Button>
        )}
      </td>
    </tr>
  );
}

/**
 * The table of models: ★ to put one in the model menu, the model, its tools check and its price per million
 * tokens in and out. Ollama's has Speed here and Remove, and a row for each download.
 */
export function ModelTable({ label, models, defaultName, showProvider = false, local = false, pulls, busy, onStar, onMakeDefault, onRemove, onStop, memory }: ModelTableProps) {
  // Ollama's table always has the Remove column; oMLX's has it once it can remove.
  const removable = local || onRemove !== undefined;
  return (
    <div className="overflow-x-auto rounded-lg border border-line bg-surface">
      <table className="w-full border-collapse text-sm">
        <caption className="sr-only">{label}</caption>
        <thead className="bg-sunken">
          <tr>
            <th scope="col" className={cn(TH, "w-10")}>
              <span className="sr-only">Star</span>
            </th>
            <th scope="col" className={TH}>
              Model
            </th>
            {showProvider ? (
              <th scope="col" className={TH}>
                Provider
              </th>
            ) : null}
            {local ? (
              <th scope="col" className={TH}>
                From
              </th>
            ) : null}
            {local ? (
              <th scope="col" className={cn(TH, "hidden lg:table-cell")}>
                Speed here
              </th>
            ) : null}
            {memory === undefined ? null : (
              <th scope="col" className={TH}>
                In memory
              </th>
            )}
            {memory === undefined ? null : (
              <th scope="col" className={cn(TH, "hidden md:table-cell")}>
                Context
              </th>
            )}
            <th scope="col" className={cn(TH, "hidden sm:table-cell")}>
              Tools
            </th>
            <th scope="col" className={TH}>
              Price per million tokens
            </th>
            {removable ? (
              <th scope="col" className={cn(TH, "w-20")}>
                <span className="sr-only">Remove</span>
              </th>
            ) : null}
            {onMakeDefault === undefined ? null : (
              <th scope="col" className={cn(TH, "w-10")}>
                <span className="sr-only">More</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {models.map((model) => {
            if (model.status === "pulling") {
              return <Pulling key={model.ref} model={model} entry={pulls.active.get(model.ref)} onStop={onStop} busy={busy} />;
            }
            const tools = toolsText(model);
            const size = model.size_gb === null || model.size_gb === undefined ? "" : ` · ${model.size_gb} GB`;
            return (
              <tr key={model.ref} className="border-t border-line">
                <td className={TD}>
                  <Star model={model} busy={busy} onStar={onStar} />
                </td>
                <td className={TD}>
                  <span className="flex flex-wrap items-center gap-x-2">
                    <Code>{shortName(model.ref)}</Code>
                    {namesModel(model, defaultName) ? (
                      <Badge tone="clay" className="px-1.5 py-0">
                        DEFAULT
                      </Badge>
                    ) : null}
                  </span>
                  <small className="block text-sm text-faint">{`${model.label}${size}`}</small>
                </td>
                {showProvider ? <td className={TD}>{providerEntry(model.provider)?.name ?? model.provider}</td> : null}
                {local ? (
                  <td className={TD}>
                    <Source model={model} />
                  </td>
                ) : null}
                {local ? <td className={cn(TD, "hidden lg:table-cell")}>
                    <Code>{speedText(model)}</Code>
                  </td> : null}
                {memory === undefined ? null : (
                  <td className={TD}>
                    <MemoryCell model={model} busy={busy} onPin={memory.pin} />
                  </td>
                )}
                {memory === undefined ? null : (
                  <td className={cn(TD, "hidden md:table-cell")}>
                    <Code>{contextText(model.ctx)}</Code>
                  </td>
                )}
                <td className={cn(TD, "hidden sm:table-cell")}>
                  <span title={tools.text} className={model.tools === true ? "text-allow" : "text-muted"}>
                    {tools.mark}
                    <span className="sr-only">{`: ${tools.text}`}</span>
                  </span>
                </td>
                <td className={TD}>
                  <Code>{priceText(model)}</Code>
                </td>
                {removable ? (
                  <td className={cn(TD, "text-right")}>
                    {onRemove === undefined ? null : (
                      <Button
                        size="sm"
                        kind="ghost"
                        disabled={busy}
                        onClick={() => {
                          onRemove(model);
                        }}
                        aria-label={`Remove ${model.label}`}
                      >
                        Remove
                      </Button>
                    )}
                  </td>
                ) : null}
                {onMakeDefault === undefined ? null : (
                  <td className={cn(TD, "text-right")}>
                    <RowMenu model={model} isDefault={namesModel(model, defaultName)} busy={busy} onMakeDefault={onMakeDefault} memory={memory} />
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
