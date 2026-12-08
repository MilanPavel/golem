import type { AuthKeyStatus } from "../../../store/keys.ts";
import type { HfFilesResult, HfSearchResult, ListedModel, ModelListResult, OllamaLibraryResult } from "../../../store/models.ts";
import type { OllamaSettingsValues } from "../../../store/notifications.ts";
import type { PullsSnapshot } from "../../../store/pulls.ts";
import type { EngineActions } from "../../setup/use-engine-actions.ts";
import type { SetupActions } from "../../setup/use-setup-actions.ts";
import type { ModelsActions, ModelsViewProps } from "./models-view.tsx";

const local = (name: string, label: string, size: number, fields: Partial<ListedModel> = {}): ListedModel => ({
  ref: `ollama/${name}`,
  label,
  provider: "ollama",
  source: "installed",
  status: "ready",
  tier: "local",
  size_gb: size,
  price: { input: 0, output: 0 },
  tools: true,
  ...fields,
});

const mlx = (name: string, label: string, size: number, fields: Partial<ListedModel> = {}): ListedModel => ({
  ref: `omlx/${name}`,
  label,
  provider: "omlx",
  source: "installed",
  status: "ready",
  tier: "local",
  size_gb: size,
  price: { input: 0, output: 0 },
  tools: true,
  ...fields,
});

/** The MLX picks the daemon's catalog has on a Mac where oMLX runs, as `model.list` gives them: refs are `omlx/<repo name>`. */
const MLX_CATALOG: ListedModel[] = [
  mlx("Qwen3.5-4B-MLX-4bit", "Qwen3.5 4B (MLX)", 3.1, { source: "catalog", status: "not_installed", fit: "fits", tags: ["small", "general", "mlx"], categories: ["general"] }),
  mlx("Qwen2.5-Coder-7B-Instruct-4bit", "Qwen2.5 Coder 7B (MLX)", 4.3, { source: "catalog", status: "not_installed", fit: "fits", tags: ["coding", "mlx"], categories: ["coding"] }),
  mlx("Qwen3.5-9B-4bit", "Qwen3.5 9B (MLX)", 6, { source: "catalog", status: "not_installed", fit: "fits", recommended: true, tags: ["general", "mlx"], categories: ["general"] }),
  mlx("Devstral-Small-2-24B-Instruct-2512-4bit", "Devstral Small 2 24B (MLX)", 15.1, { source: "catalog", status: "not_installed", fit: "tight", tags: ["coding", "mlx"], categories: ["coding"] }),
  mlx("Qwen3.8-27B-4bit", "Qwen3.8 27B (MLX)", 16.1, { source: "catalog", status: "not_installed", fit: "tight", tags: ["general", "reasoning", "mlx"], categories: ["general", "reasoning"] }),
];

/** oMLX's models on a Mac where it runs. */
export const OMLX_MODELS: ListedModel[] = [
  mlx("Qwen3-8B-4bit", "Qwen3 · 8B · 4-bit", 4.6, { ctx: 40960, starred: true, in_memory: true, pinned: false }),
  mlx("Qwen3-30B-A3B-4bit", "Qwen3 · 30B-A3B · 4-bit", 17, { ctx: 40960, starred: true, in_memory: false, pinned: false }),
  mlx("Llama-3.2-3B-Instruct-4bit", "Llama 3.2 · 3B · 4-bit", 1.8, { ctx: 131072, in_memory: true, pinned: true }),
  mlx("bge-small-en-v1.5-4bit", "Embeddings, not for chat", 0.1, { tools: false }),
];

/** What `setup.engines` says of oMLX in each state. Ollama comes first, as the daemon lists it. */
type OmlxEngine = "unavailable" | "not_installed" | "stopped" | "running" | "running_app";
export const omlxEngines = (state: OmlxEngine): NonNullable<ModelListResult["setup"]["engines"]> => [
  { id: "ollama", available: true, installed: true, running: true, managed_by: "golem" },
  state === "unavailable"
    ? { id: "omlx", available: false, installed: false, running: false, managed_by: "none" }
    : state === "not_installed"
      ? { id: "omlx", available: true, installed: false, running: false, managed_by: "none" }
      : state === "stopped"
        ? { id: "omlx", available: true, installed: true, running: false, version: "0.8.5", managed_by: "none" }
        : { id: "omlx", available: true, installed: true, running: true, version: "0.8.5", managed_by: state === "running_app" ? "app" : "golem" },
];

const hosted = (provider: string, name: string, label: string, input: number, output: number, fields: Partial<ListedModel> = {}): ListedModel => ({
  ref: `${provider}/${name}`,
  label,
  provider,
  source: "remote",
  status: "ready",
  tier: input > 2 ? "frontier" : "budget",
  price: { input, output },
  tools: null,
  ...fields,
});

const MODELS: ListedModel[] = [
  local("qwen3.8:27b", "Qwen 3.8 · 27B", 16.8, { starred: true, speed: { reply_tps: 24, samples: 12 } }),
  local("qwen3.8:8b", "Qwen 3.8 · 8B", 5.2, { starred: true, speed: { reply_tps: 71, samples: 30 } }),
  local("gemma4:12b", "Gemma 4 · 12B", 8.1, { speed: { reply_tps: 46, samples: 8 } }),
  local("nomic-embed-text", "Embeddings, not for chat", 0.3, { tools: false }),
  local("qwen3.8:32b", "Qwen 3.8 · 32B", 20, { source: "catalog", status: "not_installed", recommended: true, fit: "fits", categories: ["general", "reasoning"] }),
  local("llama4-scout", "Llama 4 Scout", 35, { source: "catalog", status: "not_installed", fit: "tight", categories: ["general", "vision"] }),
  local("qwen3.8:72b", "Qwen 3.8 · 72B", 47, { source: "catalog", status: "not_installed", fit: "too_big", categories: ["reasoning"] }),
  hosted("openai", "gpt-5", "GPT-5", 1.25, 10),
  hosted("openai", "gpt-5-mini", "GPT-5 mini", 0.25, 2, { starred: true, tools: true }),
  hosted("openai", "gpt-5-nano", "GPT-5 nano", 0.05, 0.4),
  hosted("anthropic", "claude-sonnet", "Claude Sonnet", 3, 15, { starred: true, tools: true }),
  hosted("anthropic", "claude-haiku", "Claude Haiku", 1, 5, { starred: true, tools: true }),
  hosted("anthropic", "claude-opus", "Claude Opus", 5, 25),
  hosted("deepseek", "deepseek-chat", "DeepSeek V4", 0.27, 1.1, { starred: true, tools: true }),
  hosted("google", "gemini-flash", "Gemini Flash", 0.3, 2.5),
];

const key = (provider: string, source: AuthKeyStatus["source"], env_var: string | null = null): AuthKeyStatus => ({ provider, takes_key: true, needs_key: true, source, env_var });

export const NO_KEYS: AuthKeyStatus[] = [];
export const TWO_KEYS: AuthKeyStatus[] = [key("anthropic", "keychain", "ANTHROPIC_API_KEY"), key("openai", "env", "OPENAI_API_KEY")];

const listing = (models: ListedModel[], setup: Partial<ModelListResult["setup"]> = {}): ModelListResult => ({
  default: "ollama/qwen3.8:27b",
  models,
  providers: [{ provider: "ollama", status: "ready" }],
  ram_gb: 64,
  setup: { ollama_installed: true, ollama_running: true, ...setup },
});

export const SAMPLE_LISTING = listing(MODELS);

/** The listing in each state of the default model, for the gallery. */
export const DEFAULT_LISTINGS: { label: string; listing: ModelListResult }[] = [
  { label: "set, on this Mac", listing: listing(MODELS) },
  { label: "set, hosted", listing: { ...listing(MODELS), default: "anthropic/claude-sonnet" } },
  { label: "broken, not on this Mac", listing: { ...listing(MODELS), default: "ollama/qwen3.8:72b" } },
  { label: "broken, no key", listing: { ...listing(MODELS), default: "openai/gpt-5", models: MODELS.map((model) => (model.ref === "openai/gpt-5" ? { ...model, status: "needs_key" as const } : model)) } },
  { label: "none", listing: { ...listing(MODELS), default: null } },
];

export const OLLAMA_VALUES: OllamaSettingsValues = { start: true, idle_stop_minutes: 30, parallel: 1, started_by_golem: true, running: true };

export const NO_PULLS: PullsSnapshot = { active: new Map(), failed: new Map() };

/** The catalog as the daemon lists it for a 64 GB Mac: with categories, and a pick for each. */
const CATALOG: ListedModel[] = [
  local("qwen3.8:27b", "Qwen 3.8 · 27B", 16.8, { categories: ["general", "reasoning"] }),
  local("llama3.2:3b", "Llama 3.2 · 3B", 2, { categories: ["general", "fast"] }),
  local("gemma4:12b", "Gemma 4 · 12B", 8.1, { source: "catalog", status: "not_installed", fit: "fits", categories: ["general", "vision"], recommended: true, recommended_for: ["general", "vision"] }),
  local("qwen2.5-coder:7b", "Qwen2.5 Coder · 7B", 4.7, { source: "catalog", status: "not_installed", fit: "fits", categories: ["coding"], recommended_for: ["coding"] }),
  local("deepseek-r1:8b", "DeepSeek R1 · 8B", 5.2, { source: "catalog", status: "not_installed", fit: "fits", categories: ["reasoning"] }),
  local("phi4-mini:3.8b", "Phi-4-mini", 2.5, { source: "catalog", status: "not_installed", fit: "fits", categories: ["fast"] }),
  local("llama4-scout", "Llama 4 Scout", 35, { source: "catalog", status: "not_installed", fit: "tight", categories: ["general", "vision"] }),
  local("gpt-oss:120b", "gpt-oss · 120B", 65, { source: "catalog", status: "not_installed", fit: "too_big", categories: ["reasoning"] }),
];

/** The catalog on a Mac where oMLX runs: Get models draws the For switch. */
export const MLX_LISTING = listing([...CATALOG, ...MLX_CATALOG, mlx("Qwen3-14B-4bit", "Qwen3 · 14B · 4-bit", 8.3, { in_memory: false, pinned: false })], { engines: omlxEngines("running") });

const MLX_REPOS: HfSearchResult = {
  repos: [
    { id: "mlx-community/Qwen3.5-9B-4bit", downloads: 301_000, likes: 150, updated: "2026-11-20T10:00:00Z", gated: false },
    { id: "mlx-community/Qwen3-8B-4bit", downloads: 612_000, likes: 340, updated: "2026-11-02T10:00:00Z", gated: false },
    { id: "mlx-community/Qwen3-30B-A3B-4bit", downloads: 388_000, likes: 220, updated: "2026-11-05T10:00:00Z", gated: false },
    { id: "mlx-community/gemma-3-12b-it-4bit", downloads: 233_000, likes: 110, updated: "2026-10-14T10:00:00Z", gated: false },
    { id: "Qwen/Qwen3-8B-MLX-8bit", downloads: 120_000, likes: 41, updated: "2026-11-03T10:00:00Z", gated: false },
  ],
};

const MLX_DOWNLOADING: PullsSnapshot = {
  active: new Map([["omlx/Qwen3.5-9B-4bit", { track: { completed: 3.1e9, total: 6e9, samples: [] }, status: "pulling", progress: null }]]),
  failed: new Map(),
};

const GET_BASE = { label: "", keys: TWO_KEYS, ollama: OLLAMA_VALUES } as const;

const pulling = (name: string): ListedModel => local(name, name, 20, { source: "catalog", status: "pulling", progress: 0.34 });

export const IDLE_SETUP: SetupActions = {
  state: { running: null, output: "", noBrew: false, error: null, from: null },
  install: () => undefined,
  cancelInstall: () => undefined,
  start: () => undefined,
  checkAgain: () => undefined,
};

export const engineState = (state: Partial<EngineActions["state"]>): EngineActions => ({
  state: { running: null, output: "", noBrew: false, error: null, from: null, ...state },
  install: () => undefined,
  method: "brew",
  cancelInstall: () => undefined,
  start: () => undefined,
});

export const NO_ACTIONS: ModelsActions = {
  makeDefault: () => Promise.resolve(),
  star: () => Promise.resolve(),
  remove: () => Promise.resolve(),
  stop: () => Promise.resolve(),
  pull: () => Promise.resolve(),
  cleanup: () => Promise.resolve(),
  memory: { load: () => Promise.resolve(), unload: () => Promise.resolve(), pin: () => Promise.resolve() },
  hf: { search: () => Promise.resolve({ repos: [] }), files: (repo) => Promise.resolve({ repo, sizes: [] }) },
  library: { search: () => Promise.resolve({ models: [] }) },
  saveOllama: () => Promise.resolve({ ok: true, errors: [], values: OLLAMA_VALUES }),
};

export const HF_RESULTS: HfSearchResult = {
  repos: [
    { id: "unsloth/Qwen3.8-27B-Instruct-GGUF", downloads: 412_000, likes: 380, updated: "2026-11-19T10:00:00Z", gated: false },
    { id: "bartowski/Qwen3.8-27B-Instruct-GGUF", downloads: 198_000, likes: 120, updated: "2026-11-17T10:00:00Z", gated: false },
    { id: "meta-llama/Llama-4-Scout-GGUF", downloads: 61_000, likes: 90, updated: null, gated: true },
  ],
};

export const HF_FILES: HfFilesResult = {
  repo: "unsloth/Qwen3.8-27B-Instruct-GGUF",
  sizes: [
    { quant: "Q3_K_M", size_gb: 13.1, files: 1, fit: "fits", recommended: false },
    { quant: "Q4_K_M", size_gb: 16.8, files: 1, fit: "fits", recommended: true },
    { quant: "Q6_K", size_gb: 22.4, files: 1, fit: "fits", recommended: false },
    { quant: "Q8_0", size_gb: 48.9, files: 2, fit: "tight", recommended: false },
    { quant: "F16", size_gb: 94.2, files: 4, fit: "too_big", recommended: false },
  ],
};

const size = (tag: string, gb: number, fit: "fits" | "tight" | "too_big", extra: { recommended?: boolean; installed?: boolean } = {}) => ({ tag, size_gb: gb, fit, recommended: extra.recommended ?? false, installed: extra.installed ?? false });

/** The names of the Ollama library as the daemon lists them for a 64 GB Mac. */
export const LIBRARY_RESULTS: OllamaLibraryResult = {
  models: [
    { name: "gemma4", blurb: "Google's open model. Reads images.", sizes: [size("e2b", 4.6, "fits"), size("e4b", 6.6, "fits"), size("12b", 8.9, "fits"), size("27b", 17.4, "fits", { recommended: true })] },
    { name: "qwen3.8", blurb: "Alibaba's general model, with thinking.", sizes: [size("4b", 3.1, "fits"), size("9b", 6.4, "fits"), size("27b", 18.2, "fits", { recommended: true, installed: true })] },
    { name: "qwen3-coder", blurb: "Qwen tuned for code and tools.", sizes: [size("30b", 18.6, "fits", { recommended: true })] },
    { name: "mistral", blurb: "Mistral 7B, the small classic.", sizes: [size("7b", 4.4, "fits", { recommended: true })] },
    { name: "mistral-small3.2", blurb: "Mistral's mid-size model. Reads images.", sizes: [size("24b", 15.2, "fits", { recommended: true })] },
    { name: "mistral-nemo", blurb: "A 12B model from Mistral and NVIDIA.", sizes: [size("12b", 7.1, "fits", { recommended: true })] },
    { name: "mistral-large", blurb: "Mistral's largest open model.", sizes: [size("123b", 73, "too_big")] },
    { name: "llama3.2", blurb: "Meta's small models.", sizes: [size("1b", 1.3, "fits"), size("3b", 2, "fits", { recommended: true })] },
    { name: "llama3.3", blurb: "Meta's 70B model.", sizes: [size("70b", 43, "tight", { recommended: false })] },
    { name: "deepseek-r1", blurb: "A reasoning model in many sizes.", sizes: [size("1.5b", 1.1, "fits"), size("8b", 5.2, "fits"), size("14b", 9, "fits"), size("32b", 20, "fits", { recommended: true }), size("70b", 43, "tight")] },
    { name: "gpt-oss", blurb: "OpenAI's open-weight models.", sizes: [size("20b", 13.8, "fits", { recommended: true }), size("120b", 65, "too_big")] },
  ],
};

const OUTSIDE_RESULTS: OllamaLibraryResult = { models: [{ name: "my-tune", blurb: "", sizes: [size("7b", 4.1, "fits", { recommended: true })] }] };

const MISSING_FILE = "Hugging Face is missing a file for this size, so the download can't finish right now.";

/** A repo whose Q4_K_M cannot finish: Hugging Face lacks a file it names. */
export const HF_FILES_ONE_PROBLEM: HfFilesResult = {
  ...HF_FILES,
  sizes: HF_FILES.sizes.map((size) => (size.quant === "Q4_K_M" ? { ...size, problem: MISSING_FILE } : size)),
};

/** A repo where no size can finish. */
export const HF_FILES_ALL_PROBLEM: HfFilesResult = {
  ...HF_FILES,
  sizes: HF_FILES.sizes.map((size) => ({ ...size, problem: MISSING_FILE })),
};

export type ModelsCase = Omit<ModelsViewProps, "actions" | "setup" | "pulls"> & { label: string; pulls?: PullsSnapshot };

/** Settings › Models in the states the page draws, for the gallery. */
export const MODELS_CASES: ModelsCase[] = [
  { label: "All starred models", listing: listing(MODELS), keys: TWO_KEYS, ollama: OLLAMA_VALUES },
  { label: "Ollama running", listing: listing(MODELS), keys: TWO_KEYS, ollama: OLLAMA_VALUES, initial: { selected: "ollama" } },
  { label: "Ollama stopped", listing: listing(MODELS, { ollama_running: false }), keys: TWO_KEYS, ollama: { ...OLLAMA_VALUES, running: false }, initial: { selected: "ollama" } },
  { label: "Ollama not installed", listing: listing([], { ollama_installed: false, ollama_running: false }), keys: NO_KEYS, ollama: null, initial: { selected: "ollama" } },
  { label: "Ollama downloading and removing", listing: listing([...MODELS, pulling("qwen3.8:32b")]), keys: TWO_KEYS, ollama: OLLAMA_VALUES, initial: { selected: "ollama", removing: "ollama/qwen3.8:27b" } },
  { label: "Ollama with a Hugging Face model", listing: listing([...MODELS, local("hf.co/unsloth/gemma-4-12b-it-GGUF:Q4_K_M", "Gemma 4 · 12B, from Hugging Face", 7.3, { speed: { reply_tps: 52, samples: 5 } })]), keys: TWO_KEYS, ollama: OLLAMA_VALUES, initial: { selected: "ollama" } },
  { label: "Hosted with a key", listing: listing(MODELS), keys: TWO_KEYS, ollama: OLLAMA_VALUES, initial: { selected: "anthropic" } },
  { label: "Key from the environment", listing: listing(MODELS), keys: TWO_KEYS, ollama: OLLAMA_VALUES, initial: { selected: "openai" } },
  { label: "Not set up", listing: listing(MODELS), keys: TWO_KEYS, ollama: OLLAMA_VALUES, initial: { selected: "google" } },
  { label: "First run", listing: listing(MODELS.filter((model) => model.provider === "ollama")), keys: NO_KEYS, ollama: OLLAMA_VALUES },
  { label: "Default gone", listing: { ...listing(MODELS), default: "ollama/qwen3.8:72b" }, keys: TWO_KEYS, ollama: OLLAMA_VALUES },
  { label: "No default", listing: { ...listing(MODELS), default: null }, keys: TWO_KEYS, ollama: OLLAMA_VALUES },
  { label: "oMLX not installed", listing: listing(MODELS, { engines: omlxEngines("not_installed") }), keys: TWO_KEYS, ollama: OLLAMA_VALUES, initial: { selected: "omlx" } },
  { label: "oMLX not installed, installing", listing: listing(MODELS, { engines: omlxEngines("not_installed") }), keys: TWO_KEYS, ollama: OLLAMA_VALUES, omlx: engineState({ running: "install", output: "==> Fetching jundot/omlx/omlx\n==> Pouring omlx\n" }), initial: { selected: "omlx" } },
  { label: "oMLX not installed, no Homebrew", listing: listing(MODELS, { engines: omlxEngines("not_installed") }), keys: TWO_KEYS, ollama: OLLAMA_VALUES, omlx: engineState({ noBrew: true }), initial: { selected: "omlx" } },
  { label: "oMLX stopped", listing: listing(MODELS, { engines: omlxEngines("stopped") }), keys: TWO_KEYS, ollama: OLLAMA_VALUES, initial: { selected: "omlx" } },
  { label: "oMLX stopped, the daemon refused", listing: listing(MODELS, { engines: omlxEngines("stopped") }), keys: TWO_KEYS, ollama: OLLAMA_VALUES, omlx: engineState({ error: { action: "start", text: "oMLX is not set up from golem yet." } }), initial: { selected: "omlx" } },
  { label: "oMLX running", listing: listing([...MODELS, ...OMLX_MODELS], { engines: omlxEngines("running") }), keys: TWO_KEYS, ollama: OLLAMA_VALUES, initial: { selected: "omlx" } },
  { label: "oMLX running in the app", listing: listing([...MODELS, ...OMLX_MODELS], { engines: omlxEngines("running_app") }), keys: TWO_KEYS, ollama: OLLAMA_VALUES, initial: { selected: "omlx" } },
  { label: "oMLX running, no models", listing: listing(MODELS, { engines: omlxEngines("running") }), keys: TWO_KEYS, ollama: OLLAMA_VALUES, initial: { selected: "omlx" } },
  { label: "oMLX on a Mac that cannot run it", listing: listing(MODELS, { engines: omlxEngines("unavailable") }), keys: TWO_KEYS, ollama: OLLAMA_VALUES, initial: { selected: "omlx" } },
];

/** The sheets, each over the page. They are tested apart from the gallery, since a sheet covers the page. */
export const SHEET_CASES: { label: string; props: ModelsCase }[] = [
  { label: "oMLX settings", props: { label: "", listing: listing([...MODELS, ...OMLX_MODELS], { engines: omlxEngines("running") }), keys: TWO_KEYS, ollama: OLLAMA_VALUES, initial: { selected: "omlx", sheet: "omlx" } } },
  { label: "Ollama settings", props: { label: "", listing: listing(MODELS), keys: TWO_KEYS, ollama: OLLAMA_VALUES, initial: { selected: "ollama", sheet: "settings" } } },
  { label: "Ollama settings, started outside golem", props: { label: "", listing: listing(MODELS), keys: TWO_KEYS, ollama: { ...OLLAMA_VALUES, started_by_golem: false }, initial: { selected: "ollama", sheet: "settings" } } },
  { label: "Replace or remove a key", props: { label: "", listing: listing(MODELS), keys: TWO_KEYS, ollama: OLLAMA_VALUES, initial: { selected: "anthropic", sheet: "key" } } },
  { label: "Replace or remove a key from the environment", props: { label: "", listing: listing(MODELS), keys: TWO_KEYS, ollama: OLLAMA_VALUES, initial: { selected: "openai", sheet: "key" } } },
];

const DOWNLOADING: PullsSnapshot = {
  active: new Map([["ollama/gemma4:12b", { track: { completed: 2.6e9, total: 8.1e9, samples: [] }, status: "pulling", progress: null }]]),
  failed: new Map([["ollama/qwen2.5-coder:7b", "no space left on the disk"]]),
};

const LIBRARY_DOWNLOADING: PullsSnapshot = {
  active: new Map([["ollama/qwen3.8:9b", { track: { completed: 2.1e9, total: 6.4e9, samples: [] }, status: "pulling", progress: null }]]),
  failed: new Map(),
};

const HF_DOWNLOADING: PullsSnapshot = {
  active: new Map([[`ollama/hf.co/${HF_FILES.repo}:Q6_K`, { track: { completed: 9e9, total: 22.4e9, samples: [] }, status: "pulling", progress: null }]]),
  failed: new Map(),
};

const MANY_DOWNLOADS: PullsSnapshot = {
  active: new Map([
    ["ollama/gemma4:12b", { track: { completed: 2.6e9, total: 8.1e9, samples: [] }, status: "pulling", progress: null }],
    ["ollama/hf.co/unsloth/Qwen3.8-27B-Instruct-GGUF:Q4_K_M", { track: { completed: 5.5e9, total: 16.2e9, samples: [] }, status: "pulling", progress: null }],
    ["ollama/qwen3.8:32b", { track: { completed: 0.4e9, total: 20e9, samples: [] }, status: "pulling", progress: null }],
  ]),
  failed: new Map([["ollama/qwen2.5-coder:7b", "no space left on the disk"]]),
};

const HF_FAILED_REF = "ollama/hf.co/unsloth/Qwen3.8-27B-GGUF:Q4_K_S";
const HF_FAILED_WORDS = "Hugging Face is missing a file for this model. Try another repo or the Ollama library.";

/** The download that failed after 16 GB: the reason in plain words, Ollama's text, and the parts left on disk. */
export const HF_FAILED: PullsSnapshot = {
  active: new Map(),
  failed: new Map([[HF_FAILED_REF, HF_FAILED_WORDS]]),
  extra: new Map([[HF_FAILED_REF, { detail: "file does not exist", leftoverGb: 16.2 }]]),
};

/** Get models as a page, in the states it draws. It covers the Models page, so the gallery draws it apart. */
/** A repo with two sizes that would both read "Largest", and two that would both read "Balanced". */
export const HF_FILES_SAME_NAMES: HfFilesResult = {
  repo: "unsloth/Qwen3.8-27B-Instruct-GGUF",
  sizes: [
    { quant: "Q4_K_S", size_gb: 15.9, files: 1, fit: "fits", recommended: false },
    { quant: "Q4_K_M", size_gb: 16.8, files: 1, fit: "fits", recommended: true },
    { quant: "Q8", size_gb: 28.6, files: 1, fit: "fits", recommended: false },
    { quant: "Q8_0_V2", size_gb: 29.1, files: 1, fit: "tight", recommended: false },
  ],
};

/** How wide a state is drawn: a phone-width column, or a detail pane of about 500 px beside its list. */
export type GetWidth = "narrow" | "constrained";

export const GET_CASES: { label: string; props: ModelsCase; pulls?: PullsSnapshot; width?: GetWidth }[] = [
  { label: "Picked for this Mac", props: { ...GET_BASE, listing: listing(CATALOG), initial: { selected: "ollama", sheet: "get" } } },
  { label: "Picked for this Mac, with the oMLX switch", props: { ...GET_BASE, listing: MLX_LISTING, initial: { selected: "ollama", sheet: "get" } } },
  { label: "oMLX, picked for this Mac", props: { ...GET_BASE, listing: MLX_LISTING, initial: { selected: "omlx", sheet: "get", getFor: "omlx" } } },
  { label: "oMLX, picked for this Mac, downloading", props: { ...GET_BASE, listing: MLX_LISTING, initial: { selected: "omlx", sheet: "get", getFor: "omlx" } }, pulls: MLX_DOWNLOADING },
  { label: "oMLX, picked for this Mac, no match", props: { ...GET_BASE, listing: MLX_LISTING, initial: { selected: "omlx", sheet: "get", getFor: "omlx", search: "zzz" } } },
  { label: "oMLX, Hugging Face", props: { ...GET_BASE, listing: MLX_LISTING, initial: { selected: "omlx", sheet: "get", getFor: "omlx", tab: "hf", mlx: { results: MLX_REPOS } } } },
  { label: "oMLX, Hugging Face, downloading", props: { ...GET_BASE, listing: MLX_LISTING, initial: { selected: "omlx", sheet: "get", getFor: "omlx", tab: "hf", mlx: { results: MLX_REPOS } } }, pulls: { active: new Map([["omlx/mlx-community/Qwen3-8B-4bit", { track: { completed: 1.2e9, total: 4.6e9, samples: [] }, status: "pulling", progress: null }]]), failed: new Map() } },
  { label: "oMLX, Hugging Face, no result", props: { ...GET_BASE, listing: MLX_LISTING, initial: { selected: "omlx", sheet: "get", getFor: "omlx", tab: "hf", search: "zzzz", mlx: { results: { repos: [] } } } } },
  { label: "oMLX, Hugging Face, narrow detail", width: "narrow", props: { ...GET_BASE, listing: MLX_LISTING, initial: { selected: "omlx", sheet: "get", getFor: "omlx", tab: "hf", mlx: { results: MLX_REPOS, open: true } } } },
  { label: "Picked for this Mac, downloading", props: { ...GET_BASE, listing: listing(CATALOG), initial: { selected: "ollama", sheet: "get" } }, pulls: DOWNLOADING },
  { label: "Picked for this Mac, many downloads", props: { ...GET_BASE, listing: listing(CATALOG), initial: { selected: "ollama", sheet: "get" } }, pulls: MANY_DOWNLOADS },
  { label: "Picked for this Mac, no match", props: { ...GET_BASE, listing: listing(CATALOG), initial: { selected: "ollama", sheet: "get", search: "zzz" } } },
  { label: "Picked for this Mac, coding", props: { ...GET_BASE, listing: listing(CATALOG), initial: { selected: "ollama", sheet: "get", filter: { category: "coding", hideTooBig: true } } } },
  { label: "Ollama library", props: { ...GET_BASE, listing: listing(CATALOG), initial: { selected: "ollama", sheet: "get", tab: "lib", library: { results: LIBRARY_RESULTS, chosen: "qwen3.8" } } } },
  { label: "Ollama library, a search", props: { ...GET_BASE, listing: listing(CATALOG), initial: { selected: "ollama", sheet: "get", tab: "lib", search: "mistral", library: { results: LIBRARY_RESULTS } } } },
  { label: "Ollama library, a name and a size", props: { ...GET_BASE, listing: listing(CATALOG), initial: { selected: "ollama", sheet: "get", tab: "lib", search: "gpt-oss:120b", library: { results: LIBRARY_RESULTS } } } },
  { label: "Ollama library, downloading", props: { ...GET_BASE, listing: listing(CATALOG), initial: { selected: "ollama", sheet: "get", tab: "lib", library: { results: LIBRARY_RESULTS, chosen: "qwen3.8" } } }, pulls: LIBRARY_DOWNLOADING },
  { label: "Ollama library, a name outside the list", props: { ...GET_BASE, listing: listing(CATALOG), initial: { selected: "ollama", sheet: "get", tab: "lib", search: "my-tune:7b", library: { results: LIBRARY_RESULTS, found: { query: "my-tune:7b", results: OUTSIDE_RESULTS } } } } },
  { label: "Ollama library, no result", props: { ...GET_BASE, listing: listing(CATALOG), initial: { selected: "ollama", sheet: "get", tab: "lib", search: "mistrall", library: { results: LIBRARY_RESULTS, found: { query: "mistrall", results: { models: [] } } } } } },
  { label: "Hugging Face, popular", props: { ...GET_BASE, listing: listing(CATALOG), initial: { selected: "ollama", sheet: "get", tab: "hf", hf: { results: HF_RESULTS, files: HF_FILES } } } },
  { label: "Hugging Face, a search", props: { ...GET_BASE, listing: listing(CATALOG), initial: { selected: "ollama", sheet: "get", tab: "hf", search: "qwen3.8 27b", hf: { results: HF_RESULTS, files: HF_FILES } } } },
  { label: "Hugging Face, downloading", props: { ...GET_BASE, listing: listing(CATALOG), initial: { selected: "ollama", sheet: "get", tab: "hf", hf: { results: HF_RESULTS, files: HF_FILES } } }, pulls: HF_DOWNLOADING },
  { label: "Hugging Face, a repo that needs a token", props: { ...GET_BASE, listing: listing(CATALOG), initial: { selected: "ollama", sheet: "get", tab: "hf", hf: { results: HF_RESULTS, chosen: "meta-llama/Llama-4-Scout-GGUF" } } } },
  { label: "Hugging Face, a size that cannot finish", props: { ...GET_BASE, listing: listing(CATALOG), initial: { selected: "ollama", sheet: "get", tab: "hf", hf: { results: HF_RESULTS, files: HF_FILES_ONE_PROBLEM } } } },
  { label: "Hugging Face, no size can finish", props: { ...GET_BASE, listing: listing(CATALOG), initial: { selected: "ollama", sheet: "get", tab: "hf", hf: { results: HF_RESULTS, files: HF_FILES_ALL_PROBLEM } } } },
  { label: "Hugging Face, a failed download with parts left", props: { ...GET_BASE, listing: listing(CATALOG), initial: { selected: "ollama", sheet: "get", tab: "hf", hf: { results: HF_RESULTS, files: HF_FILES } } }, pulls: HF_FAILED },
  { label: "Hugging Face, no result", props: { ...GET_BASE, listing: listing(CATALOG), initial: { selected: "ollama", sheet: "get", tab: "hf", search: "zzzz", hf: { results: { repos: [] } } } } },
  { label: "Hugging Face, a detail 500 px wide", width: "constrained", props: { ...GET_BASE, listing: listing(CATALOG), initial: { selected: "ollama", sheet: "get", tab: "hf", hf: { results: HF_RESULTS, files: HF_FILES } } } },
  { label: "Hugging Face, sizes with the same plain name", props: { ...GET_BASE, listing: listing(CATALOG), initial: { selected: "ollama", sheet: "get", tab: "hf", hf: { results: HF_RESULTS, files: HF_FILES_SAME_NAMES } } } },
  { label: "Hugging Face, narrow list", width: "narrow", props: { ...GET_BASE, listing: listing(CATALOG), initial: { selected: "ollama", sheet: "get", tab: "hf", hf: { results: HF_RESULTS } } } },
  { label: "Hugging Face, narrow detail", width: "narrow", props: { ...GET_BASE, listing: listing(CATALOG), initial: { selected: "ollama", sheet: "get", tab: "hf", hf: { results: HF_RESULTS, files: HF_FILES, open: true } } } },
  { label: "Ollama library, narrow list", width: "narrow", props: { ...GET_BASE, listing: listing(CATALOG), initial: { selected: "ollama", sheet: "get", tab: "lib", library: { results: LIBRARY_RESULTS } } } },
  { label: "Ollama library, narrow detail", width: "narrow", props: { ...GET_BASE, listing: listing(CATALOG), initial: { selected: "ollama", sheet: "get", tab: "lib", library: { results: LIBRARY_RESULTS, chosen: "qwen3.8", open: true } } } },
];
