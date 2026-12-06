// The copy button's logic, shared by the install page and the home page. Browser only.

import { onUnmounted, ref } from "vue";

/** `copy(text)` puts the text on the clipboard; `copied` is true for a moment after. */
export function useCopy(ms = 1500) {
  const copied = ref(false);
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function copy(text: string) {
    try {
      await navigator.clipboard?.writeText(text);
    } catch {
      // The browser refused (no permission, or not a secure page). The button still answers.
    }
    copied.value = true;
    clearTimeout(timer);
    timer = setTimeout(() => (copied.value = false), ms);
  }

  onUnmounted(() => clearTimeout(timer));
  return { copied, copy };
}

export interface CommandLine {
  /** the line as shown, without the prompt */
  code: string;
  /** a trailing "# …" comment, if any */
  comment: string;
  /** a whole-line comment or an indented continuation: no prompt */
  bare: boolean;
}

/**
 * Splits the lines of a command block. A line that starts with "#" is a comment; "  # …" after
 * two spaces is a trailing comment; a line that starts with a space continues the one above.
 */
export function parseLines(lines: readonly string[]): { shown: CommandLine[]; plain: string } {
  const shown = lines.map((l): CommandLine => {
    if (l.startsWith("#")) return { code: l, comment: "", bare: true };
    if (/^\s/.test(l)) return { code: l, comment: "", bare: true };
    const [code = "", comment = ""] = l.split(/\s{2,}(?=#)/);
    return { code, comment, bare: false };
  });
  const plain = lines
    .filter((l) => !l.startsWith("#"))
    .map((l) => (/^\s/.test(l) ? l : l.replace(/\s{2,}#.*$/, "")))
    .join("\n");
  return { shown, plain };
}
