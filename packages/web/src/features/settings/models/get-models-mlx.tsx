import { useEffect, useRef, useState } from "react";
import { actionErrorText } from "../../../store/errors.ts";
import type { HfSearchResult, ListedModel, ModelListResult } from "../../../store/models.ts";
import type { PullsSnapshot } from "../../../store/pulls.ts";
import { Button } from "../../../ui/button.tsx";
import { Code } from "../../../ui/code.tsx";
import { HuggingFaceIcon } from "../../../ui/hugging-face-icon.tsx";
import { ProviderIcon } from "../../../ui/provider-icons.tsx";
import { MemoryBar, PullAction, type Fit } from "./get-models-action.tsx";
import { Avatar, Chip, DetailHead, EmptyState, ResultList, ResultRow, SizeRows, SplitPane, useSplit, type SizeItem } from "./get-models-split.tsx";
import { paramsOf, shortCount, shortDate, splitRepo } from "./hf-sizes.ts";
import type { HfActions } from "./hf-tab.tsx";
import { useDebounced, type Timer } from "./use-debounced.ts";

/** The ref `model.pull` takes for an MLX repo: oMLX downloads it. */
export function mlxRef(repo: string): string {
  return `omlx/${repo}`;
}

/** The owner that publishes most MLX conversions. Its repos come first. */
const MLX_OWNER = "mlx-community";

/** How a file sits against this Mac's memory: the same cut-offs the daemon uses for its own list are not known here, so this is a plain share. */
export function fitFor(gb: number, ramGb: number | null): Fit {
  if (ramGb === null || ramGb <= 0) return null;
  const share = gb / ramGb;
  return share > 0.85 ? "too_big" : share > 0.6 ? "tight" : "fits";
}

/** An oMLX model is installed when `model.list` has it under its repo name, with or without the owner. */
export function mlxInstalled(listing: ModelListResult | null, repo: string): boolean {
  const name = repo.slice(repo.lastIndexOf("/") + 1).toLowerCase();
  return (listing?.models ?? []).some((model: ListedModel) => model.provider === "omlx" && model.status === "ready" && model.ref.slice(model.ref.lastIndexOf("/") + 1).toLowerCase() === name);
}

const COLUMNS = "flex flex-wrap items-center gap-x-3.5 gap-y-1";

type TabProps = {
  listing: ModelListResult | null;
  pulls: PullsSnapshot;
  pull: (ref: string) => Promise<boolean>;
  onStop: (ref: string) => void;
  failure: string | null;
  search: string;
};

/** golem's MLX picks: the oMLX catalog entries in `model.list`. The daemon lists them first on a Mac where oMLX runs. */
export function mlxCatalog(listing: ModelListResult | null): ListedModel[] {
  return (listing?.models ?? []).filter((model) => model.provider === "omlx" && model.source === "catalog");
}

/** Words of the search all have to be in the text. */
export function mlxPicks(listing: ModelListResult | null, search: string): ListedModel[] {
  const words = search.toLowerCase().split(/[\s/]+/).filter((word) => word !== "");
  return mlxCatalog(listing).filter((pick) => words.every((word) => `${pick.label} ${pick.ref}`.toLowerCase().includes(word)));
}

/** The line under a pick's name: what it is for, in the catalog's own words. */
function pickNote(pick: ListedModel): string {
  const words = pick.categories ?? [];
  return words.length === 0 ? "An MLX model for oMLX." : `Good for ${words.join(", ")}.`;
}

/** Picked for this Mac, for oMLX: the MLX models in the daemon's catalog, one line each. */
export function MlxPicksTab({ listing, pulls, pull, onStop, failure, search, onPlace }: TabProps & { onPlace: (id: string) => void }) {
  const ramGb = listing?.ram_gb ?? null;
  const rows = mlxPicks(listing, search);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <p className="shrink-0 pb-2 pt-3 text-sm text-muted">{ramGb === null ? "Each bar is the model against this Mac's memory." : `Each bar is the model against this Mac's ${ramGb} GB of memory.`}</p>
      {failure === null ? null : (
        <p role="alert" className="shrink-0 pb-2 text-sm text-deny">
          {failure}
        </p>
      )}
      {rows.length === 0 ? (
        <EmptyState
          icon={<ProviderIcon provider="omlx" name="oMLX" width="28" height="28" />}
          title="Not in the picks"
          actions={
            <Button
              size="sm"
              onClick={() => {
                onPlace("hf");
              }}
            >
              Search Hugging Face
            </Button>
          }
        >
          These are the models golem picked for this Mac. Anything else is on Hugging Face.
        </EmptyState>
      ) : (
        <>
          <div aria-hidden="true" className={`${COLUMNS} shrink-0 px-2.5 pb-1.5 pt-2 text-xs font-semibold uppercase tracking-wider text-faint max-sm:hidden`}>
            <span className="min-w-56 flex-1">Model</span>
            <span className="w-32 shrink-0">Size</span>
            <span className="w-32 shrink-0">On this Mac</span>
            <span className="w-28 shrink-0" />
          </div>
          <ul aria-label="MLX models for this Mac" className="min-h-0 flex-1 overflow-y-auto">
            {rows.map((pick) => {
              const failed = pulls.failed.get(pick.ref);
              const gb = pick.size_gb ?? null;
              const fit = pick.fit ?? (gb === null ? null : fitFor(gb, ramGb));
              return (
                <li key={pick.ref} className="border-t border-line px-2.5 py-2 hover:bg-surface/80">
                  <div className={`${COLUMNS} min-h-11`}>
                    <span className="min-w-56 flex-1">
                      <b className="block text-sm font-semibold">{pick.label}</b>
                      <small className="block text-sm text-faint">{pickNote(pick)}</small>
                    </span>
                    <span className="w-32 shrink-0 text-xs tabular-nums text-ink-soft">{gb === null ? "" : `${gb} GB`}</span>
                    <span className="w-32 shrink-0">
                      <MemoryBar fit={fit} sizeGb={gb} ramGb={ramGb} />
                    </span>
                    <span className="w-28 shrink-0">
                      <PullAction target={{ ref: pick.ref, name: pick.label, installed: mlxInstalled(listing, pick.ref), tooBig: fit === "too_big" }} pulls={pulls} pull={pull} onStop={onStop} primary={pick.recommended === true} />
                    </span>
                  </div>
                  {failed === undefined || failed === "cancelled" ? null : <p className="pb-1 text-meta text-deny">{`Download failed: ${failed}`}</p>}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}

/** Searches to try while nothing is typed. */
const TRY = ["qwen", "gemma", "coder", "llama", "gpt-oss"];

const REST_MS = 400;

/** The repos with mlx-community first. The daemon already searched MLX only. */
export function mlxRepos(found: HfSearchResult): HfSearchResult["repos"] {
  return [...found.repos.filter((repo) => repo.id.startsWith(`${MLX_OWNER}/`)), ...found.repos.filter((repo) => !repo.id.startsWith(`${MLX_OWNER}/`))];
}

/** The bits of a repo's name: `4bit` in `Qwen3-8B-4bit`. Null when it does not say. */
export function bitsOf(name: string): number | null {
  const found = /(?<![a-z0-9])(\d{1,2})-?bit(?![a-z0-9])/i.exec(name);
  if (found !== null) return Number(found[1]);
  return /(?<![a-z0-9])(?:bf16|fp16)(?![a-z0-9])/i.test(name) ? 16 : null;
}

/** About how big the files are: parameters times bits, with a little for the rest. Null when the name does not say. */
export function estimateGb(name: string): number | null {
  const params = /(?<![\w.])(\d+(?:\.\d+)?)b(?![a-z0-9])/i.exec(name);
  const bits = bitsOf(name);
  if (params === null || bits === null) return null;
  return Math.round(Number(params[1]) * (bits / 8) * 1.05 * 10) / 10;
}

export type MlxHfTabProps = Omit<TabProps, "listing"> & {
  hf: HfActions;
  listing: ModelListResult | null;
  onSearch: (text: string) => void;
  delayMs?: number;
  timer?: Timer;
  /** The state the tab starts in, for the gallery. */
  initial?: { results: HfSearchResult; chosen?: string; open?: boolean };
};

/** The Hugging Face tab for oMLX: MLX repos on the left, the download of the chosen one on the right. */
export function MlxHuggingFaceTab({ hf, listing, pulls, pull, onStop, failure, search, onSearch, delayMs = REST_MS, timer, initial }: MlxHfTabProps) {
  const query = useDebounced(search.trim(), delayMs, timer);
  const [results, setResults] = useState<HfSearchResult | null>(initial?.results ?? null);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(initial?.chosen ?? null);
  const [now] = useState(() => new Date());
  const split = useSplit(initial?.open === true);
  const closeSplit = split.close;
  const searched = useRef(search);
  useEffect(() => {
    if (searched.current === search) return;
    searched.current = search;
    closeSplit();
  }, [search, closeSplit]);
  const seeded = useRef<string | null>(initial === undefined ? null : query);

  useEffect(() => {
    if (seeded.current === query) return;
    seeded.current = null;
    let live = true;
    setAsking(true);
    setError(null);
    hf.search(query, "mlx").then(
      (found) => {
        if (!live) return;
        setResults(found);
        setAsking(false);
      },
      (caught: unknown) => {
        if (!live) return;
        setError(actionErrorText(caught, "Could not search Hugging Face."));
        setAsking(false);
      },
    );
    return () => {
      live = false;
    };
  }, [query, hf]);

  const repos = results === null ? [] : mlxRepos(results);
  const selected = repos.find((repo) => repo.id === chosen) ?? repos[0];
  const marked = split.wide ? (selected?.id ?? null) : repos.some((repo) => repo.id === chosen) ? chosen : null;
  const problem = error ?? failure;
  const typed = query !== "";
  const empty = results !== null && repos.length === 0 && !asking;
  const ramGb = listing?.ram_gb ?? null;

  const bar = (
    <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 py-2.5 text-sm text-muted">
      <HuggingFaceIcon />
      <span>{typed ? "MLX repos, mlx-community first." : "Popular MLX models right now. Try:"}</span>
      {typed || empty
        ? null
        : TRY.map((word) => (
            <Chip
              key={word}
              pressed={search.trim().toLowerCase() === word}
              onClick={() => {
                onSearch(word);
              }}
            >
              {word}
            </Chip>
          ))}
      <span className="flex-1" />
      <span className="text-meta text-faint">No sign-in needed for public models. Only what you type leaves this Mac.</span>
    </div>
  );
  const alert =
    problem === null ? null : (
      <p role="alert" className="shrink-0 pb-2 text-sm text-deny">
        {problem}
      </p>
    );

  if (empty) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {bar}
        {alert}
        <EmptyState icon={<HuggingFaceIcon width="28" height="28" />} title={typed ? `No MLX repos for “${query}”` : "Hugging Face returned no MLX repos right now"}>
          Try fewer words, or paste a link to the repo.
        </EmptyState>
      </div>
    );
  }

  const list = (
    <ResultList label="MLX repos" heading={asking ? "asking Hugging Face…" : `${repos.length} ${repos.length === 1 ? "repo" : "repos"}`} busy={asking}>
      {repos.map((repo) => {
        const { owner, name } = splitRepo(repo);
        const params = paramsOf(name);
        const date = shortDate(repo.updated, now);
        return (
          <ResultRow
            key={repo.id}
            selected={repo.id === marked}
            onSelect={() => {
              setChosen(repo.id);
              split.open();
            }}
            mark={owner === MLX_OWNER ? <Avatar><ProviderIcon provider="omlx" name="oMLX" width="14" height="14" /></Avatar> : <Avatar>{(owner[0] ?? name[0] ?? "?").toUpperCase()}</Avatar>}
            above={owner}
            title={name}
            meta={
              <>
                {params === null ? null : <Code tone="muted">{params}</Code>}
                <span>{`↓ ${shortCount(repo.downloads)}`}</span>
                <span>{`♥ ${shortCount(repo.likes)}`}</span>
                {date === null ? null : <span>{date}</span>}
              </>
            }
          />
        );
      })}
    </ResultList>
  );

  let detail = null;
  if (selected !== undefined) {
    const { owner, name } = splitRepo(selected);
    const params = paramsOf(name);
    const date = shortDate(selected.updated, now);
    // A repo that is one of golem's picks has its real size and ref from the catalog. Any other repo has only its name: `hf.files` reads GGUF files only.
    const pick = owner === MLX_OWNER ? mlxCatalog(listing).find((model) => model.ref === mlxRef(name)) : undefined;
    const real = pick?.size_gb ?? null;
    const gb = real ?? estimateGb(name);
    const bits = bitsOf(name);
    const ref = pick?.ref ?? mlxRef(selected.id);
    const installed = mlxInstalled(listing, selected.id);
    const item: SizeItem | null =
      gb === null
        ? null
        : { key: selected.id, title: bits === null ? "Download" : `${bits}-bit`, code: bits === null ? "mlx" : `${bits}bit`, note: real === null ? "About this size, worked out from the name." : "The size of the download.", sizeGb: gb, fit: fitFor(gb, ramGb), ref, name, recommended: bits === 4 || bits === null, installed };
    detail = (
      <>
        <DetailHead
          mark={<Avatar size="lg">{owner === MLX_OWNER ? <ProviderIcon provider="omlx" name="oMLX" width="20" height="20" /> : (owner[0] ?? name[0] ?? "?").toUpperCase()}</Avatar>}
          above={owner}
          title={name}
          stats={[params === null ? null : `${params} parameters`, `↓ ${shortCount(selected.downloads)}`, `♥ ${shortCount(selected.likes)}`, date === null ? null : `updated ${date}`].filter((stat) => stat !== null)}
          link={{ href: `https://huggingface.co/${selected.id}`, label: "Open on Hugging Face ↗", icon: <HuggingFaceIcon /> }}
        />
        {item === null ? (
          <div className="mt-5 flex items-center justify-between gap-3 rounded-lg border border-line px-3 py-2.5">
            <span className="text-sm text-muted">One repo is one size. golem downloads it with oMLX.</span>
            <PullAction target={{ ref, name, installed }} pulls={pulls} pull={pull} onStop={onStop} primary />
          </div>
        ) : (
          <>
            <SizeRows label={`Download ${selected.id}`} intro="An MLX repo holds one size. Pick another repo of the same model for a bigger or smaller one." items={[item]} ramGb={ramGb} pulls={pulls} pull={pull} onStop={onStop} />
            <p className="mt-3 text-meta text-faint">{`The bar is the file against this Mac's ${ramGb === null ? "" : `${ramGb} GB of `}memory. golem downloads it with oMLX, and it keeps going if you leave.`}</p>
          </>
        )}
      </>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {split.wide || !split.opened ? bar : null}
      {alert}
      {results === null ? (
        <p role="status" className="py-6 text-center text-sm text-muted">
          {problem === null ? "asking Hugging Face…" : ""}
        </p>
      ) : (
        <SplitPane list={list} detail={detail} split={split} backLabel="Repos" />
      )}
    </div>
  );
}
