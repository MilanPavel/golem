/**
 * What a message you typed holds of code: fenced blocks and inline code, and nothing else. Every other
 * character stays text, so `# title`, `* item`, `<b>x</b>` and `[a](b)` are never formatting.
 *
 * Fence: a line of at most 3 spaces, then 3 or more backticks (or tildes), then an optional info string
 * (its first word is the language). It closes at a line of the same character, at least as long, with
 * nothing after it. A fence that never closes is plain text.
 * Inline code: a run of backticks, then a run of exactly as many on the same line. Nothing nests.
 *
 * The segments join back to the original: the `text` or `raw` of each, in order, is the typed text. A
 * block's `raw` also holds the line break before and after it, so the text around a block is drawn as is.
 */
export type UserCodeSegment =
  | { kind: "text"; text: string }
  | { kind: "inline"; code: string; raw: string }
  | { kind: "block"; code: string; language: string; raw: string };

const OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t\r]*$/;

type Fence = { char: string; length: number; language: string };

function openingFence(line: string): Fence | null {
  const match = OPEN.exec(line.replace(/\r$/, ""));
  if (match === null) return null;
  const run = match[1] ?? "";
  const info = (match[2] ?? "").trim();
  // A backtick fence has no backtick in its info string: such a line is inline code.
  if (run.startsWith("`") && info.includes("`")) return null;
  return { char: run.charAt(0), length: run.length, language: info.split(/\s+/)[0] ?? "" };
}

function closesFence(line: string, fence: Fence): boolean {
  const run = CLOSE.exec(line)?.[1];
  return run !== undefined && run.startsWith(fence.char) && run.length >= fence.length;
}

function runEnd(text: string, from: number): number {
  let end = from;
  while (text[end] === "`") end += 1;
  return end;
}

/** Plain text split on its inline code. */
function withInline(text: string, out: UserCodeSegment[]): void {
  let plain = "";
  const flush = () => {
    if (plain !== "") out.push({ kind: "text", text: plain });
    plain = "";
  };
  let i = 0;
  while (i < text.length) {
    if (text[i] !== "`") {
      plain += text.charAt(i);
      i += 1;
      continue;
    }
    const end = runEnd(text, i);
    const length = end - i;
    const newline = text.indexOf("\n", end);
    const lineEnd = newline === -1 ? text.length : newline;
    let close = -1;
    for (let j = end; j < lineEnd; ) {
      if (text[j] !== "`") {
        j += 1;
        continue;
      }
      const stop = runEnd(text, j);
      if (stop - j === length) {
        close = j;
        break;
      }
      j = stop;
    }
    if (close === -1) {
      plain += text.slice(i, end);
      i = end;
      continue;
    }
    flush();
    let code = text.slice(end, close);
    // One space on each side is padding, unless the code is only spaces.
    if (code.length > 2 && code.startsWith(" ") && code.endsWith(" ") && code.trim() !== "") code = code.slice(1, -1);
    out.push({ kind: "inline", code, raw: text.slice(i, close + length) });
    i = close + length;
  }
  flush();
}

export function parseUserCode(text: string): UserCodeSegment[] {
  if (!text.includes("`") && !text.includes("~~~")) return text === "" ? [] : [{ kind: "text", text }];
  const lines = text.split("\n");
  const starts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    starts.push(offset);
    offset += line.length + 1;
  }
  const out: UserCodeSegment[] = [];
  // Where the text not yet given to a segment begins.
  let from = 0;
  let i = 0;
  while (i < lines.length) {
    const fence = openingFence(lines[i] ?? "");
    let close = -1;
    if (fence !== null) {
      for (let j = i + 1; j < lines.length; j += 1) {
        if (closesFence(lines[j] ?? "", fence)) {
          close = j;
          break;
        }
      }
    }
    if (fence === null || close === -1) {
      i += 1;
      continue;
    }
    const blockStart = starts[i] ?? 0;
    const blockEnd = (starts[close] ?? 0) + (lines[close] ?? "").length;
    // The break before the block, when text comes before it, and the break after it, belong to the block.
    const lead = blockStart > from;
    const trail = close < lines.length - 1;
    withInline(text.slice(from, lead ? blockStart - 1 : blockStart), out);
    out.push({
      kind: "block",
      code: lines.slice(i + 1, close).join("\n"),
      language: fence.language,
      raw: text.slice(lead ? blockStart - 1 : blockStart, trail ? blockEnd + 1 : blockEnd),
    });
    from = trail ? blockEnd + 1 : blockEnd;
    i = close + 1;
  }
  withInline(text.slice(from), out);
  return out;
}

/** The segments joined back: the text as it was typed. */
export function joinUserCode(segments: readonly UserCodeSegment[]): string {
  return segments.map((segment) => (segment.kind === "text" ? segment.text : segment.raw)).join("");
}
