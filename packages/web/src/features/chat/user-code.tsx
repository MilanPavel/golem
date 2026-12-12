import { parseUserCode } from "@golem/view";
import { Fragment, memo, useEffect, useId, useMemo, useRef, useState } from "react";
import { Code } from "../../ui/code.tsx";
import { CopyButton, selectText } from "../../ui/copy-command.tsx";
import { highlightCodeBlocks } from "./highlight.ts";
import { languageFor } from "./languages.ts";

/** A block longer than this many lines is folded to this many, with "Show more". */
export const FOLD_LINES = 12;

/**
 * The text of your own message. Only code is drawn as code: fenced blocks as blocks and backticks as inline
 * code. All the rest is shown as typed, as text nodes, so nothing in it can become formatting or HTML.
 * The blocks use the answers' highlighter, which paints text into the page and never parses HTML.
 */
export const UserText = memo(function UserText({ text }: { text: string }) {
  const segments = useMemo(() => parseUserCode(text), [text]);
  return (
    <>
      {segments.map((segment, index) => {
        if (segment.kind === "text") return <Fragment key={index}>{segment.text}</Fragment>;
        if (segment.kind === "inline") {
          return (
            <Code key={index} tone="inherit" className="rounded-xs border border-line bg-code-bg px-1">
              {segment.code}
            </Code>
          );
        }
        return <UserCodeBlock key={index} code={segment.code} language={segment.language} />;
      })}
    </>
  );
});

/** True when the text holds a fenced block, so the bubble can take the width of the column. */
export function hasCodeBlock(text: string): boolean {
  return text.includes("`") || text.includes("~~~") ? parseUserCode(text).some((segment) => segment.kind === "block") : false;
}

function UserCodeBlock({ code, language }: { code: string; language: string }) {
  const lines = code.split("\n");
  const long = lines.length > FOLD_LINES;
  const [open, setOpen] = useState(false);
  const folded = long && !open;
  const shown = folded ? lines.slice(0, FOLD_LINES).join("\n") : code;
  const known = languageFor(language) !== null;
  const root = useRef<HTMLDivElement>(null);
  const bodyId = useId();

  // Colours the block once, on the lazily loaded engine the answers use; a new key paints again.
  useEffect(() => {
    if (known && root.current) void highlightCodeBlocks(root.current);
  }, [shown, known]);

  return (
    <div className="user-code my-1.5 overflow-hidden rounded-md border border-line bg-code-bg text-left whitespace-normal text-ink" data-code-block>
      <div className="flex items-center justify-between gap-2 border-b border-line py-0.5 pr-1 pl-3">
        <span className="min-w-0 truncate text-micro text-muted">{language}</span>
        <CopyButton text={code} label="code" onFail={() => { selectText(root.current); }} />
      </div>
      <div ref={root} id={bodyId}>
        <pre
          tabIndex={0}
          aria-label={language === "" ? "Code" : `${language} code`}
          className="m-0 overflow-x-auto px-3 py-2 font-mono text-code whitespace-pre wrap-normal"
        >
          <code key={folded ? "fold" : "all"} className={known ? `language-${language}` : undefined}>
            {shown}
          </code>
        </pre>
      </div>
      {long ? (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          className="block w-full border-t border-line px-3 py-1 text-left text-meta text-muted outline-offset-2 outline-clay hover:text-ink focus-visible:outline-2"
          onClick={() => {
            setOpen(!open);
          }}
        >
          {open ? "Show less" : "Show more"}
        </button>
      ) : null}
    </div>
  );
}
