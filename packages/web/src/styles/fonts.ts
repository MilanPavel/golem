import { useSyncExternalStore } from "react";
import { createStore } from "../store/create-store.ts";

export const TEXT_SIZE_KEY = "golem.text-size";
export const FONT_UI_KEY = "golem.font-ui";
export const FONT_PROSE_KEY = "golem.font-prose";

export type TextSize = "s" | "m" | "l";
export type FontUi = "geist" | "system";
export type FontProse = "literata" | "system-serif" | "same";

export const TEXT_SIZES = ["s", "m", "l"] as const satisfies readonly TextSize[];
export const FONTS_UI = ["geist", "system"] as const satisfies readonly FontUi[];
export const FONTS_PROSE = ["literata", "system-serif", "same"] as const satisfies readonly FontProse[];

/** The font stacks. `null` is the stack `tokens.css` already names, so choosing the default removes the override. */
export const UI_STACK: Record<FontUi, string | null> = {
  geist: null,
  system: 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
};
export const PROSE_STACK: Record<FontProse, string | null> = {
  literata: null,
  "system-serif": 'ui-serif, "Iowan Old Style", "Palatino Linotype", Georgia, serif',
  same: "var(--font-ui)",
};
/** Fonts that look smaller or larger than Literata at one size get a correction, so the steps look level. */
export const PROSE_SCALE: Record<FontProse, number> = { literata: 1, "system-serif": 1, same: 1 };

function read<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const value = globalThis.localStorage.getItem(key);
    return allowed.find((item) => item === value) ?? fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: string, fallback: string): void {
  try {
    if (value === fallback) globalThis.localStorage.removeItem(key);
    else globalThis.localStorage.setItem(key, value);
  } catch {
    // The choice then lasts until the page closes.
  }
}

export const readTextSize = (): TextSize => read(TEXT_SIZE_KEY, TEXT_SIZES, "s");
export const readFontUi = (): FontUi => read(FONT_UI_KEY, FONTS_UI, "geist");
export const readFontProse = (): FontProse => read(FONT_PROSE_KEY, FONTS_PROSE, "literata");

const sizeStore = createStore<TextSize>(readTextSize());
const uiStore = createStore<FontUi>(readFontUi());
const proseStore = createStore<FontProse>(readFontProse());

function setVar(name: string, value: string | null): void {
  const style = document.documentElement.style;
  if (value === null) style.removeProperty(name);
  else style.setProperty(name, value);
}

export function applyTextSize(size: TextSize): void {
  const root = document.documentElement;
  if (size === "s") root.removeAttribute("data-text-size");
  else root.setAttribute("data-text-size", size);
}

export function applyFontUi(font: FontUi): void {
  setVar("--font-ui", UI_STACK[font]);
}

export function applyFontProse(font: FontProse): void {
  setVar("--font-prose", PROSE_STACK[font]);
  setVar("--prose-scale", PROSE_SCALE[font] === 1 ? null : String(PROSE_SCALE[font]));
}

/** Puts the stored choices on the page; the page calls it before it renders, as it does for the theme. */
export function applyStoredAppearance(): void {
  applyTextSize(readTextSize());
  applyFontUi(readFontUi());
  applyFontProse(readFontProse());
}

export function setTextSize(size: TextSize): void {
  sizeStore.set(size);
  applyTextSize(size);
  write(TEXT_SIZE_KEY, size, "s");
}

export function setFontUi(font: FontUi): void {
  uiStore.set(font);
  applyFontUi(font);
  write(FONT_UI_KEY, font, "geist");
}

export function setFontProse(font: FontProse): void {
  proseStore.set(font);
  applyFontProse(font);
  write(FONT_PROSE_KEY, font, "literata");
}

export const useTextSize = (): TextSize => useSyncExternalStore(sizeStore.subscribe, sizeStore.getSnapshot);
export const useFontUi = (): FontUi => useSyncExternalStore(uiStore.subscribe, uiStore.getSnapshot);
export const useFontProse = (): FontProse => useSyncExternalStore(proseStore.subscribe, proseStore.getSnapshot);
