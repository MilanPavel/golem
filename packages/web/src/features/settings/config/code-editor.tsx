import "./code-editor.css";
import { useEffect, useRef, useState } from "react";
import { cn } from "../../../ui/cn.ts";

/** What the text is written in. */
type Language = "toml" | "markdown" | "python";

type Token = { content: string; color?: string | undefined; fontStyle?: number | undefined };

/** The colour of a margin mark that has its own tone. */
const TONE_CLASS = { clay: "font-semibold text-clay", allow: "font-semibold text-allow", deny: "font-semibold text-deny", plain: "font-semibold text-muted" } as const;

const ITALIC = 1;
const BOLD = 2;

/** The text as coloured lines, once Shiki has loaded. Until then, and for a grammar that fails, there are none. */
export function useTokens(text: string, language: Language): readonly (readonly Token[])[] | null {
  const [tokens, setTokens] = useState<{ text: string; lines: readonly (readonly Token[])[] } | null>(null);
  useEffect(() => {
    let live = true;
    void import("../../chat/highlight-engine.ts")
      .then(({ tokenize }) => tokenize(text, language))
      .then(
        (lines) => {
          if (live) setTokens({ text, lines });
        },
        () => undefined,
      );
    return () => {
      live = false;
    };
  }, [text, language]);
  // Tokens of an older text would be drawn out of place, so they show only for the text they came from.
  return tokens !== null && tokens.text === text ? tokens.lines : null;
}


/** The text as coloured lines, or plain until the tokens are there. */
export function TokenLines({ value, tokens }: { value: string; tokens: readonly (readonly Token[])[] | null }) {
  if (tokens === null) return <>{value}</>;
  return (
    <>
      {tokens.map((line, at) => (
        <span key={at}>
          {line.map((token, index) => (
            <span
              key={index}
              style={{
                ...(token.color ? { color: token.color } : {}),
                ...(token.fontStyle !== undefined && token.fontStyle & ITALIC ? { fontStyle: "italic" } : {}),
                ...(token.fontStyle !== undefined && token.fontStyle & BOLD ? { fontWeight: 600 } : {}),
              }}
            >
              {token.content}
            </span>
          ))}
          {at < tokens.length - 1 ? "\n" : ""}
        </span>
      ))}
    </>
  );
}

/** Moves the highlighted text, the gutter and the bands to the textarea's scroll. The bands are placed by line, so they move with the text. */
function followScroll(box: HTMLTextAreaElement, under: HTMLElement | null, gutter: HTMLElement | null, bands: HTMLElement | null, notes: HTMLElement | null = null): void {
  const { scrollTop, scrollLeft } = box;
  if (notes !== null) notes.style.transform = `translateY(${-scrollTop}px)`;
  if (under !== null) {
    under.scrollTop = scrollTop;
    under.scrollLeft = scrollLeft;
  }
  if (gutter !== null) gutter.scrollTop = scrollTop;
  if (bands !== null) bands.style.transform = `translateY(${-scrollTop}px)`;
}

/**
 * A text box for TOML or Markdown: line numbers, colours, and a mark on the lines with a problem. The colours
 * are a copy of the text drawn under a transparent textarea, which keeps the browser's own editing,
 * selection, undo, and screen-reader support. Lines do not wrap, so a line is a line in both.
 */
export function CodeEditor({
  value,
  onChange,
  marked,
  label,
  language = "toml",
  readOnly = false,
  markKind = "problem",
  problems,
  stepNumbers,
  bands,
  markTones,
  notes,
  onCursor,
  reveal,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  /** Line numbers (from 1) with a problem. */
  marked: ReadonlySet<number>;
  label: string;
  language?: Language;
  readOnly?: boolean;
  /** What a marked line is: `problem` (a cross, in deny) or `step` (a dot, in clay: where a workflow step starts). */
  markKind?: "problem" | "step";
  /** Lines (from 1) with a problem. They show a cross over any other mark. */
  problems?: ReadonlySet<number>;
  /** Line to step number: a step's line shows its number in the margin instead of a dot. */
  stepNumbers?: ReadonlyMap<number, number>;
  /** Lines (from 1) tinted behind the text: the selected step, or a problem. */
  bands?: readonly { from: number; to: number; kind: "step" | "problem" }[];
  /** The colour of a marked line's dot: a line not listed keeps the colour of its `markKind`. */
  markTones?: ReadonlyMap<number, "clay" | "allow" | "deny" | "plain">;
  /**
   * Short names in a narrow column at the right of the code, each level with a line (from 1) and following the scroll.
   * They sit beside the text, not between its lines, so the line numbers and the textarea's text stay where they are.
   */
  notes?: readonly { line: number; text: string; label: string; onPick: () => void }[];
  /** The caret moved: its line (from 1). */
  onCursor?: (line: number) => void;
  /** Scrolls this line into view whenever `nonce` changes. */
  reveal?: { line: number; nonce: number };
  /** Replaces the default sizing: fills the free height of its parent, at least `min-h-72`; a `min-h-0` of its own lets it shrink and scroll inside. */
  className?: string;
}) {
  const tokens = useTokens(value, language);
  const under = useRef<HTMLPreElement>(null);
  const gutter = useRef<HTMLDivElement>(null);
  const bandLayer = useRef<HTMLDivElement>(null);
  const noteLayer = useRef<HTMLDivElement>(null);
  const count = value.split("\n").length;
  const area = useRef<HTMLTextAreaElement>(null);
  const nonce = reveal?.nonce;
  const revealLine = reveal?.line;
  useEffect(() => {
    const box = area.current;
    if (box === null || nonce === undefined || revealLine === undefined) return;
    const style = getComputedStyle(box);
    const height = Number.parseFloat(style.lineHeight) || 20;
    const pad = Number.parseFloat(style.paddingTop) || 0;
    // The line goes to the middle of the box. Only the scroll moves: the caret and the focus stay where they are.
    box.scrollTop = Math.max(0, pad + (revealLine - 1) * height - (box.clientHeight - height) / 2);
    // A scroll set here may not fire a scroll event (jsdom never does), so the layers follow now.
    followScroll(box, under.current, gutter.current, bandLayer.current, noteLayer.current);
  }, [nonce, revealLine]);

  function cursor(event: { currentTarget: HTMLTextAreaElement }): void {
    if (onCursor === undefined) return;
    const { value: text, selectionStart } = event.currentTarget;
    onCursor(text.slice(0, selectionStart).split("\n").length);
  }

  function follow(event: React.UIEvent<HTMLTextAreaElement>): void {
    followScroll(event.currentTarget, under.current, gutter.current, bandLayer.current, noteLayer.current);
  }

  return (
    <div className={cn("code-editor flex min-h-72 flex-1 overflow-hidden rounded-md border border-line-strong bg-surface focus-within:border-clay", className)}>
      <div
        ref={gutter}
        aria-hidden="true"
        className="code-editor-layer overflow-hidden border-r border-line text-right text-faint select-none"
      >
        {Array.from({ length: count }, (_, at) => (
          <div key={at} className={cn((problems?.has(at + 1) ?? false) ? "font-semibold text-deny" : marked.has(at + 1) && (markTones?.has(at + 1) ? TONE_CLASS[markTones.get(at + 1)!] : markKind === "step" ? "font-semibold text-clay-ink" : "font-semibold text-deny"))}>
            {problems?.has(at + 1) ? "✘" : stepNumbers?.has(at + 1) ? `${stepNumbers.get(at + 1)} ●` : marked.has(at + 1) ? (markKind === "step" ? "●" : "✘") : ""}
            {at + 1}
          </div>
        ))}
      </div>
      <div className="relative min-w-0 flex-1">
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
          <div ref={bandLayer} data-testid="code-editor-bands" className="relative h-full">
            {(bands ?? []).map((band, at) => (
              <div key={at} className="code-editor-band" data-kind={band.kind} style={{ top: `${0.5 + (band.from - 1) * 1.25}rem`, height: `${(band.to - band.from + 1) * 1.25}rem` }} />
            ))}
          </div>
        </div>
        <pre ref={under} aria-hidden="true" className="code-editor-layer absolute inset-0 overflow-hidden text-ink">
          <TokenLines value={value} tokens={tokens} />
          {"\n"}
        </pre>
        <textarea
          ref={area}
          aria-label={label}
          value={value}
          readOnly={readOnly}
          onChange={(event) => onChange(event.target.value)}
          onScroll={follow}
          onSelect={cursor}
          wrap="off"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          className="code-editor-layer absolute inset-0 h-full w-full outline-none"
        />
      </div>
      {notes === undefined || notes.length === 0 ? null : (
        <div className="relative w-44 shrink-0 overflow-hidden border-l border-line bg-sunken">
          <div ref={noteLayer} className="relative h-full">
            {notes.map((note) => (
              <button
                key={note.line}
                type="button"
                aria-label={note.label}
                onClick={note.onPick}
                className="absolute inset-x-0 block truncate px-2 text-left text-micro text-faint -outline-offset-2 outline-clay hover:text-ink focus-visible:outline-2"
                style={{ top: `${0.5 + (note.line - 1) * 1.25}rem`, height: "1.25rem" }}
              >
                {note.text}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
