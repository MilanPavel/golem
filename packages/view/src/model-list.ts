import type { EngineInfo, ListedModel, ModelListResult } from "@golem/client";

import { namesModel } from "./first-run.ts";

// What the model picker shows, shared by the terminal and the browser.

/** A download in progress, from `model.pull.progress`. */
export type PullState = { progress: number | null; status: string };

export type PickerGroup = { title: string; models: ListedModel[] };

/** What a model is for. The daemon fills `categories` from this fixed set. */
export type Category = NonNullable<ListedModel["categories"]>[number];

/** Every category, in the order the daemon lists them and the filters cycle. */
export const CATEGORIES: readonly Category[] = ["general", "coding", "reasoning", "vision", "fast", "long-context"];

const CATEGORY_NAMES: Record<Category, string> = {
  general: "General",
  coding: "Coding",
  reasoning: "Reasoning",
  vision: "Vision",
  fast: "Fast",
  "long-context": "Long context",
};

export function categoryName(category: Category): string {
  return CATEGORY_NAMES[category];
}

/** The filter after `current`: each category in turn, then none. */
export function nextCategory(current: Category | null): Category | null {
  if (current === null) {
    return CATEGORIES[0] ?? null;
  }
  return CATEGORIES[CATEGORIES.indexOf(current) + 1] ?? null;
}

/** The filter before `current`: the last category from none, none from the first. */
export function previousCategory(current: Category | null): Category | null {
  if (current === null) {
    return CATEGORIES[CATEGORIES.length - 1] ?? null;
  }
  const at = CATEGORIES.indexOf(current);
  return at <= 0 ? null : (CATEGORIES[at - 1] ?? null);
}

/**
 * The categories worth showing beside a model, such as `coding · vision`. General is what a model
 * is without any other mark, so it is left out here and kept for the filter.
 */
export function categoriesLabel(model: ListedModel): string {
  return (model.categories ?? [])
    .filter((category) => category !== "general")
    .map((category) => category.replace("-context", ""))
    .join("·");
}

/**
 * `recommended` on the All tab, `recommended for coding` on the Coding tab: the model golem
 * suggests for this Mac, for what is being looked at. Empty for any other model.
 */
export function recommendedLabel(model: ListedModel, category: Category | null): string {
  if (category === null) {
    return model.recommended === true ? "recommended" : "";
  }
  return (model.recommended_for ?? []).includes(category) ? `recommended for ${categoryName(category).toLowerCase()}` : "";
}

/** The listing with live download progress laid over it. */
export function withPulls(listing: ModelListResult | null, pulls: Readonly<Record<string, PullState>>): ModelListResult | null {
  if (listing === null) {
    return null;
  }
  const refs = Object.keys(pulls);
  if (refs.length === 0) {
    return listing;
  }
  const known = new Set(listing.models.map((model) => model.ref));
  const models = listing.models.map((model) => {
    const pull = pulls[model.ref];
    return pull === undefined ? model : { ...model, status: "pulling" as const, progress: pull.progress };
  });
  for (const ref of refs.filter((item) => !known.has(item))) {
    models.push({
      ref,
      label: ref.slice(ref.indexOf("/") + 1),
      provider: ref.slice(0, ref.indexOf("/")),
      source: "catalog",
      status: "pulling",
      progress: pulls[ref]?.progress ?? null,
      price: { input: 0, output: 0 },
      tier: "local",
    });
  }
  return { ...listing, models };
}

/** What the menu says when no model in it is starred. */
export const NO_STARRED = "No starred models. Show all, or star some in Settings › Models.";

/**
 * The listing as the model menu shows it: the starred models, plus the default and the session's own
 * model (`current`, a profile or a ref) even when they are not starred, and a download in progress.
 * `showAll` leaves the listing as it is.
 */
export function menuListing(listing: ModelListResult | null, current: string | null, showAll: boolean): ModelListResult | null {
  if (listing === null || showAll) {
    return listing;
  }
  return {
    ...listing,
    models: listing.models.filter(
      (model) =>
        model.starred === true ||
        model.status === "pulling" ||
        namesModel(model, listing.default) ||
        namesModel(model, current),
    ),
  };
}

/** True when the listing has models and none is starred. */
export function noneStarred(listing: ModelListResult | null): boolean {
  return listing !== null && listing.models.length > 0 && !listing.models.some((model) => model.starred === true);
}

/** The name to send for a model: its first profile, else its ref. */
export function pickerName(model: ListedModel): string {
  return model.profiles?.[0] ?? model.ref;
}

/** Names `/model ` suggests: profiles first, then ready refs. */
export function modelNames(listing: ModelListResult | null): string[] {
  if (listing === null) {
    return [];
  }
  const profiles = listing.models.flatMap((model) => model.profiles ?? []);
  const refs = listing.models.filter((model) => model.status === "ready").map((model) => model.ref);
  return [...new Set([...profiles.sort(), ...refs])];
}

/** True when the listing says `provider` is a local server that is not installed. */
export function providerMissing(listing: ModelListResult | null, provider: string): boolean {
  return listing?.providers.some((item) => item.provider === provider && item.status === "not_installed") ?? false;
}

/**
 * True while a hosted provider has no key: the listing says `needs_key`, or says nothing about
 * it, or there is no listing yet. The page's Key panel waits on this.
 */
export function keyMissing(listing: ModelListResult | null, provider: string): boolean {
  const found = listing?.providers.find((item) => item.provider === provider);
  return found === undefined || found.status === "needs_key";
}

/**
 * Groups in display order, filtered by `query` on ref, label, and profile names, and by
 * `category` when one is chosen.
 */
export function pickerGroups(listing: ModelListResult, query: string, category: Category | null = null): PickerGroup[] {
  const needle = query.toLowerCase();
  const matches = (model: ListedModel): boolean =>
    (category === null || (model.categories ?? []).includes(category)) &&
    (needle.length === 0 ||
      model.ref.toLowerCase().includes(needle) ||
      model.label.toLowerCase().includes(needle) ||
      (model.profiles ?? []).some((name) => name.toLowerCase().includes(needle)));
  const shown = listing.models.filter(matches);
  const profiled = shown.filter((model) => (model.profiles ?? []).length > 0 || model.source === "profile");
  const rest = shown.filter((model) => !profiled.includes(model));
  const groups: PickerGroup[] = [
    { title: "Profiles", models: profiled },
    { title: "Installed", models: rest.filter((model) => model.source === "installed") },
    { title: "Download", models: rest.filter((model) => model.source === "catalog") },
  ];
  const providers = [...new Set(rest.filter((model) => model.source === "remote").map((model) => model.provider))];
  for (const provider of providers.sort()) {
    groups.push({ title: provider, models: rest.filter((model) => model.source === "remote" && model.provider === provider) });
  }
  return groups.filter((group) => group.models.length > 0);
}

/** Every selectable model, in display order. */
export function pickerModels(
  listing: ModelListResult | null,
  query: string,
  category: Category | null = null,
): ListedModel[] {
  return listing === null ? [] : pickerGroups(listing, query, category).flatMap((group) => group.models);
}

export function contextLabel(ctx: number | null | undefined): string {
  if (ctx === null || ctx === undefined) {
    return "";
  }
  return ctx >= 1000 ? `${Math.round(ctx / 1000)}k` : String(ctx);
}

/** The tier tag beside a model: `local`, `budget` or `frontier`. */
export function tierLabel(model: ListedModel): string {
  return model.tier;
}

/**
 * One line on how a model did on this Mac, such as `tool calls 96% ok · stepped up 2 of 41 runs`.
 * Empty for a model golem has not used. The tool part waits for 20 tool calls. A model whose picture check ran
 * ends with `reads pictures: checked`, or `reads pictures: failed the check` when it did not read the word.
 */
export function scoreLabel(model: ListedModel): string {
  const score = model.score;
  const parts: string[] = [];
  if (score !== null && score !== undefined) {
    scoreParts(score, parts);
  }
  if (model.reads_pictures === "checked") {
    parts.push("reads pictures: checked");
  } else if (model.reads_pictures === "failed") {
    parts.push("reads pictures: failed the check");
  }
  return parts.join(" · ");
}

function scoreParts(score: NonNullable<ListedModel["score"]>, parts: string[]): void {
  if (score.tool_score !== null && score.tool_score !== undefined) {
    parts.push(`tool calls ${Math.round(score.tool_score * 100)}% ok`);
  }
  if (score.runs > 0) {
    parts.push(`stepped up ${score.stepped_up} of ${score.runs} ${score.runs === 1 ? "run" : "runs"}`);
  }
  if (score.retried > 0) {
    parts.push(`retried ${score.retried} ${score.retried === 1 ? "time" : "times"}`);
  }
}

export function priceLabel(model: ListedModel): string {
  const price = model.price;
  if (price === null || price === undefined) {
    return "$?";
  }
  if (price.input === 0 && price.output === 0) {
    return "free";
  }
  return `$${trim(price.input)}/${trim(price.output)}`;
}

export function sizeLabel(model: ListedModel): string {
  if (model.size_gb === null || model.size_gb === undefined) {
    return "";
  }
  const fitText = model.fit === "too_big" ? " too big" : model.fit === "tight" ? " tight" : model.fit === "fits" ? " fits" : "";
  return `${model.size_gb} GB${fitText}`;
}

/** `missing` is a provider whose program is not on this Mac: its models install it first. */
export function statusLabel(model: ListedModel, missing: boolean): string {
  switch (model.status) {
    case "ready":
      return model.stale ? "cached" : "";
    case "needs_key":
      return "needs key";
    case "not_installed":
      return missing ? "install" : "download";
    case "pulling":
      return model.progress === null || model.progress === undefined
        ? "downloading"
        : `downloading ${Math.floor(model.progress * 100)}%`;
    case "server_down":
      return "down";
  }
}

/** The title of the oMLX group in the terminal's model picker. */
export const OMLX_GROUP = "On this Mac · oMLX";

/** The oMLX entry of the listing when this Mac can run it, else null: Intel, Linux and a daemon that does not know oMLX get none. */
export function omlxEngine(listing: ModelListResult | null): EngineInfo | null {
  const found = listing?.setup.engines?.find((engine) => engine.id === "omlx");
  return found?.available === true ? found : null;
}

/** The server line under the oMLX group: running, not running, or not installed. */
export function omlxStatusLine(engine: EngineInfo): string {
  if (engine.running) {
    return engine.managed_by === "app" ? "oMLX · running (the oMLX app)" : "oMLX · running";
  }
  return engine.installed ? "oMLX · not running · Enter on a model starts it" : "oMLX · not installed · Enter on a model sets it up";
}

/** `in memory`, `pinned`, or nothing: what oMLX says of a model's place in memory. A pin wins. */
export function omlxMemoryLabel(model: ListedModel): string {
  if (model.pinned === true) {
    return "pinned";
  }
  return model.in_memory === true ? "in memory" : "";
}

/**
 * The picker's groups with the oMLX models in a group of their own, after the others, when this Mac
 * can run oMLX. The group stays while it has no model, so its server line is there to read.
 */
export function pickerGroupsWithOmlx(listing: ModelListResult, query: string, category: Category | null = null): PickerGroup[] {
  const groups = pickerGroups(listing, query, category);
  if (omlxEngine(listing) === null) {
    return groups;
  }
  const isOmlx = (model: ListedModel): boolean => model.provider === "omlx" && model.source !== "profile" && (model.profiles ?? []).length === 0;
  const omlx = groups.flatMap((group) => group.models.filter(isOmlx));
  const rest = groups
    .map((group) => ({ ...group, models: group.models.filter((model) => !isOmlx(model)) }))
    .filter((group) => group.models.length > 0);
  if (omlx.length === 0 && (query.length > 0 || category !== null)) {
    return rest;
  }
  const at = rest.findIndex((group) => !["Profiles", "Installed", "Download"].includes(group.title));
  const placed = at < 0 ? rest.length : at;
  return [...rest.slice(0, placed), { title: OMLX_GROUP, models: omlx }, ...rest.slice(placed)];
}

/** Every model the picker offers, in the order {@link pickerGroupsWithOmlx} shows them. */
export function pickerModelsWithOmlx(listing: ModelListResult | null, query: string, category: Category | null = null): ListedModel[] {
  return listing === null ? [] : pickerGroupsWithOmlx(listing, query, category).flatMap((group) => group.models);
}

function trim(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/0+$/, "");
}
