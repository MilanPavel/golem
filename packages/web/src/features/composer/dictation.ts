import { useCallback, useEffect, useRef, useState } from "react";

/** The event the desktop app raises on `window` while it listens: words so far, the last words, or a failure. */
export const DICTATION_EVENT = "golem-app-dictation";

const DICTATION_ADDRESS = "golem-app://dictation";

/** Why dictation did not run. The wording is the page's. */
export type DictationFailure = "denied" | "unsupported" | "failed";

export type DictationEvent =
  | { kind: "listening" }
  | { kind: "partial"; text: string }
  | { kind: "final"; text: string }
  | { kind: "error"; reason: DictationFailure };

/** True inside the desktop app on a Mac, which dictates with the system's on-device speech recognition (`window.__GOLEM_APP__.dictation`). A browser has no microphone button. */
export function canDictate(source: unknown = (globalThis as { __GOLEM_APP__?: unknown }).__GOLEM_APP__): boolean {
  return typeof source === "object" && source !== null && (source as { dictation?: unknown }).dictation === true;
}

/** What an event of the app says, or null for anything else. */
export function readDictationEvent(detail: unknown): DictationEvent | null {
  if (typeof detail !== "object" || detail === null) return null;
  const { kind, text, reason } = detail as { kind?: unknown; text?: unknown; reason?: unknown };
  if (kind === "listening") return { kind };
  if ((kind === "partial" || kind === "final") && typeof text === "string") return { kind, text };
  if (kind === "error") return { kind, reason: reason === "denied" || reason === "unsupported" ? reason : "failed" };
  return null;
}

/** The one line shown under the message box when dictation did not run. */
export function dictationHint(reason: DictationFailure): string {
  switch (reason) {
    case "denied":
      return "Golem is not allowed to listen. Turn on Golem for Microphone and for Speech Recognition in System Settings › Privacy & Security.";
    case "unsupported":
      return "Dictation needs the speech model for your language on this Mac. Add it in System Settings › Keyboard › Dictation.";
    case "failed":
      return "Dictation could not listen. Try again.";
  }
}

/** The words the recognizer put in the draft: where they start, how long they are, and the whole draft as it left them. */
export type Spoken = { start: number; len: number; draft: string };

/**
 * Follows the words through an edit of the draft. Typing before them moves them, typing after them leaves them, and
 * an edit that touches them gives null: they are the person's now, and dictation lets go of them.
 */
export function follow(spoken: Spoken, draft: string): Spoken | null {
  const before = spoken.draft;
  if (draft === before) return spoken;
  const most = Math.min(before.length, draft.length);
  let from = 0;
  while (from < most && before[from] === draft[from]) from += 1;
  let tail = 0;
  while (tail < most - from && before[before.length - 1 - tail] === draft[draft.length - 1 - tail]) tail += 1;
  const oldEnd = before.length - tail;
  if (oldEnd <= spoken.start) return { ...spoken, start: spoken.start + draft.length - before.length, draft };
  if (from >= spoken.start + spoken.len) return { ...spoken, draft };
  return null;
}

/** Puts `said` where the earlier words were, with a space in front when it follows a word. */
export function speak(draft: string, spoken: Spoken, said: string): Spoken & { caret: number } {
  const { start, len } = spoken;
  const lead = said !== "" && start > 0 && !/\s/.test(draft[start - 1] ?? " ") ? " " : "";
  const insert = lead + said;
  const next = draft.slice(0, start) + insert + draft.slice(start + len);
  return { start, len: insert.length, draft: next, caret: start + insert.length };
}

export type DictationState = "idle" | "starting" | "listening" | "stopping";

export type DictationTarget = {
  /** The draft as it is now. */
  text: () => string;
  /** The caret in it (the end of the selection). */
  caret: () => number;
  /** Writes the draft, with the caret at `caret` (null leaves it where it is). */
  write: (text: string, caret: number | null) => void;
};

/** How the page reaches the app: it navigates to an address the app stops before it loads. A test swaps `go`. */
export const appShell = { go: (address: string): void => globalThis.location.assign(address) };

/** Asks the app to start or stop. Only the word leaves the page. */
export function askAppToDictate(action: "start" | "stop"): void {
  appShell.go(`${DICTATION_ADDRESS}?action=${action}`);
}

/**
 * Dictation for one message box. Press to start, press again to stop. Partial words appear at the caret and the
 * final words replace them; typing meanwhile is kept (see `follow`). Does nothing in a browser.
 */
export function useDictation(target: DictationTarget, enabled: boolean = canDictate(), ask: typeof askAppToDictate = askAppToDictate) {
  const [state, setState] = useState<DictationState>("idle");
  const [failure, setFailure] = useState<DictationFailure | null>(null);
  const spoken = useRef<Spoken | null>(null);
  const live = useRef({ target, ask, state });
  useEffect(() => {
    live.current.target = target;
    live.current.ask = ask;
  });

  const settle = useCallback((next: DictationState) => {
    live.current.state = next;
    setState(next);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    function onEvent(event: Event): void {
      const said = readDictationEvent((event as CustomEvent).detail);
      const anchor = spoken.current;
      if (said === null || live.current.state === "idle") return;
      if (said.kind === "listening") return settle(live.current.state === "stopping" ? "stopping" : "listening");
      if (said.kind === "error") {
        spoken.current = null;
        setFailure(said.reason);
        return settle("idle");
      }
      const { target: box, ask: tell } = live.current;
      const draft = box.text();
      const caret = box.caret();
      const kept = anchor === null ? null : follow(anchor, draft);
      if (kept === null) {
        // The person typed over the words: they stay as they are, and listening ends.
        spoken.current = null;
        if (said.kind === "partial") tell("stop");
        return settle("idle");
      }
      const result = speak(draft, kept, said.text);
      // The caret goes with the words when it was in or at them, and with the text when it was after them.
      const end = kept.start + kept.len;
      const next = caret >= kept.start && caret <= end ? result.caret : caret > end ? caret + result.len - kept.len : null;
      spoken.current = said.kind === "final" ? null : { start: result.start, len: result.len, draft: result.draft };
      if (result.draft !== draft || next !== null) box.write(result.draft, next);
      if (said.kind === "final") settle("idle");
    }
    window.addEventListener(DICTATION_EVENT, onEvent);
    return () => window.removeEventListener(DICTATION_EVENT, onEvent);
  }, [enabled, settle]);

  // Leaving the page with the microphone on turns it off.
  useEffect(
    () => () => {
      if (live.current.state === "listening") live.current.ask("stop");
    },
    [],
  );

  const toggle = useCallback(() => {
    const { state: now, ask: tell, target: box } = live.current;
    setFailure(null);
    if (now === "idle") {
      const draft = box.text();
      spoken.current = { start: box.caret(), len: 0, draft };
      settle("starting");
      tell("start");
    } else if (now === "listening") {
      settle("stopping");
      tell("stop");
    }
  }, [settle]);

  return { enabled, state, failure, toggle };
}
