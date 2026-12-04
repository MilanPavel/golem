import { type EditOp } from "./edit.ts";
import { type SwitcherKey } from "./switcher.ts";

/** What a key does to a helper's question: the ids of `approvalAnswerOptions`. */
export type HelperAskAnswer = "once" | "helper" | "all-helpers" | "deny";

/** Where a binding applies. The overlay groups rows by these names. */
export type KeyContext = "composer" | "transcript" | "switcher" | "debug" | "approval";

export const KEY_CONTEXTS: readonly KeyContext[] = ["composer", "transcript", "switcher", "debug", "approval"];

export type PressName =
  | "ctrl-c"
  | "ctrl-d"
  | "f1"
  | "question"
  | "escape"
  | "page-up"
  | "page-down"
  | "home"
  | "end"
  | "tab"
  | "return"
  | "backspace"
  | "delete"
  | "up"
  | "down"
  | "left"
  | "right"
  | "alt-left"
  | "alt-right"
  | "alt-return"
  | "alt-backspace"
  | "ctrl-a"
  | "ctrl-e"
  | "ctrl-w"
  | "ctrl-u"
  | "ctrl-k"
  | "ctrl-g"
  | "ctrl-o"
  | "ctrl-r";

export type Press = {
  name: PressName | null;
  input: string;
  ctrl: boolean;
  meta: boolean;
  /** Set on a Tab, Up or Down press that had Shift held: a tab backwards, or a row in `/changes`. */
  shift?: boolean;
};

/** The flags Ink reports. Extra flags on Ink's Key are ignored. */
export type KeyFlags = {
  upArrow: boolean;
  downArrow: boolean;
  leftArrow: boolean;
  rightArrow: boolean;
  pageDown: boolean;
  pageUp: boolean;
  home: boolean;
  end: boolean;
  return: boolean;
  escape: boolean;
  ctrl: boolean;
  shift: boolean;
  tab: boolean;
  backspace: boolean;
  delete: boolean;
  meta: boolean;
};

export type KeyPlace = {
  overlay: boolean;
  help: boolean;
  switcher: boolean;
  /** Ctrl-D has asked before closing the selected session. */
  switcherConfirm: boolean;
  /** The switcher filter has at least one letter. */
  switcherFiltering: boolean;
  debug: boolean;
  draftEmpty: boolean;
  busy: boolean;
  connected: boolean;
  suggestions: boolean;
  /** Up has already recalled a message, so Down and Esc stay on that list. */
  history: boolean;
  /** The run waits for an answer about a tool call. */
  approval?: boolean;
  /** That call comes with a diff, which the arrows and Page keys scroll. */
  approvalDiff?: boolean;
  /** Its arguments are open in the editor. */
  approvalEdit?: boolean;
  /** Ctrl-O is on and a data result in the transcript has more rows than one page, which the Page keys move through. */
  resultPages?: boolean;
  /** The question about running checks waits for an answer. */
  question?: boolean;
  /** The run waits for an answer about a paid model. */
  consent?: boolean;
  /** That question is a helper's, with a brief or a diff the `s` key shows. */
  consentShow?: boolean;
  /** The question shown is a helper's tool call (ADR-059), answered for once, this helper, or all helpers. */
  helperAsk?: boolean;
  /** The question shown is "start these helpers?" (Use helpers: Ask me first): Run or do it in the chat. */
  useHelpers?: boolean;
  /** That question carries an estimate with a cheaper model, so `c` starts the helpers on it. */
  useHelpersCheaper?: boolean;
  /** Two or more questions wait, so Tab moves to the next. */
  askPages?: boolean;
  /** A workflow review waits (answered with y, r or n). */
  review?: boolean;
  /** Its draft is open in the editor. */
  reviewEdit?: boolean;
  /** The open session is a Claude Code session: read-only, and its questions answer with y or n. */
  claude?: boolean;
};

export type ScrollToward = "up" | "down" | "start" | "end";

/** A key while the waiting call's arguments are open in the editor. */
export type ArgsKey = { kind: "edit"; op: EditOp } | { kind: "insert"; text: string } | { kind: "submit" } | { kind: "cancel" };

export type KeyEffect =
  | { kind: "cancel" }
  | { kind: "toggle-overlay" }
  | { kind: "close-overlay" }
  | { kind: "close-help" }
  | { kind: "scroll-overlay"; toward: ScrollToward }
  | { kind: "scroll"; target: "debug" | "transcript"; toward: ScrollToward }
  | { kind: "close-debug" }
  | { kind: "debug-tab" }
  | { kind: "switcher"; key: SwitcherKey }
  | { kind: "suggest"; key: "up" | "down" | "tab" | "enter" | "close" }
  | { kind: "history"; key: "older" | "newer" | "close" }
  | { kind: "submit" }
  | { kind: "edit"; op: EditOp }
  | { kind: "move-row"; direction: -1 | 1 }
  | { kind: "edit-external" }
  | { kind: "toggle-tools" }
  | { kind: "cycle-mode" }
  | { kind: "restart-service" }
  | { kind: "approve"; decision: "allow" | "allow_session" | "allow_always" | "deny" }
  | { kind: "consent"; answer: "session" | "once" | "local" }
  | { kind: "consent-show" }
  | { kind: "claude-copy" }
  | { kind: "helper-ask"; answer: HelperAskAnswer }
  | { kind: "helpers-run"; run: boolean; cheaper?: boolean }
  | { kind: "ask-next" }
  | { kind: "scroll-diff"; toward: ScrollToward; line: boolean }
  | { kind: "result-page"; toward: "up" | "down" }
  | { kind: "edit-args" }
  | { kind: "checks"; on: boolean }
  | { kind: "args"; key: ArgsKey }
  | { kind: "review"; verdict: "approve" | "reject" }
  | { kind: "review-edit" }
  | { kind: "review-args"; key: ArgsKey }
  | { kind: "insert"; text: string }
  | { kind: "ignore" };

type KeyWhen = {
  name?: PressName;
  /** Shift was held on a Tab. */
  shift?: boolean;
  input?: string;
  overlay?: boolean;
  help?: boolean;
  switcher?: boolean;
  switcherConfirm?: boolean;
  switcherFiltering?: boolean;
  debug?: boolean;
  draftEmpty?: boolean;
  busy?: boolean;
  connected?: boolean;
  suggestions?: boolean;
  history?: boolean;
  approval?: boolean;
  approvalDiff?: boolean;
  approvalEdit?: boolean;
  resultPages?: boolean;
  question?: boolean;
  consent?: boolean;
  consentShow?: boolean;
  helperAsk?: boolean;
  useHelpers?: boolean;
  useHelpersCheaper?: boolean;
  askPages?: boolean;
  review?: boolean;
  reviewEdit?: boolean;
  claude?: boolean;
};

export type KeyBinding = {
  id: string;
  label: string;
  contexts: readonly KeyContext[];
  description: string;
  when: KeyWhen;
  run: (place: KeyPlace) => KeyEffect;
};

const scrollChat =
  (toward: ScrollToward) =>
  (place: KeyPlace): KeyEffect => {
    if (place.overlay) {
      return { kind: "scroll-overlay", toward };
    }
    if (place.switcher) {
      return { kind: "ignore" };
    }
    if (place.debug) {
      return { kind: "scroll", target: "debug", toward };
    }
    return { kind: "scroll", target: "transcript", toward };
  };

/**
 * Every key the screen handles. First match wins, so a tighter `when` stays above a looser one.
 * `?` and F1 open the overlay; Esc or `?` closes it.
 */
export const KEYS: readonly KeyBinding[] = [
  {
    id: "cancel",
    label: "Ctrl-C",
    contexts: KEY_CONTEXTS,
    description: "Cancels the answer. A second press quits.",
    when: { name: "ctrl-c" },
    run: () => ({ kind: "cancel" }),
  },
  {
    id: "keys",
    label: "F1",
    contexts: KEY_CONTEXTS,
    description: "Shows or hides the key list.",
    when: { name: "f1" },
    run: () => ({ kind: "toggle-overlay" }),
  },
  {
    id: "close-keys-esc",
    label: "Esc",
    contexts: KEY_CONTEXTS,
    description: "Closes the key list.",
    when: { name: "escape", overlay: true },
    run: () => ({ kind: "close-overlay" }),
  },
  {
    id: "close-keys-question",
    label: "?",
    contexts: KEY_CONTEXTS,
    description: "Closes the key list.",
    when: { name: "question", overlay: true },
    run: () => ({ kind: "close-overlay" }),
  },
  ...argsEditKeys(),
  ...reviewKeys(),
  ...helperAskKeys(),
  ...useHelpersKeys(),
  ...approvalKeys(),
  ...claudeKeys(),
  ...checksKeys(),
  ...consentKeys(),
  {
    id: "suggest-up",
    label: "Up",
    contexts: ["composer"],
    description: "While suggestions are open, moves the selection up.",
    when: { name: "up", overlay: false, switcher: false, suggestions: true },
    run: () => ({ kind: "suggest", key: "up" }),
  },
  {
    id: "suggest-down",
    label: "Down",
    contexts: ["composer"],
    description: "While suggestions are open, moves the selection down.",
    when: { name: "down", overlay: false, switcher: false, suggestions: true },
    run: () => ({ kind: "suggest", key: "down" }),
  },
  {
    id: "suggest-close",
    label: "Esc",
    contexts: ["composer"],
    description: "Closes command suggestions and keeps the draft.",
    when: { name: "escape", overlay: false, suggestions: true },
    run: () => ({ kind: "suggest", key: "close" }),
  },
  {
    id: "cycle-mode",
    label: "Shift-Tab",
    contexts: ["composer"],
    description: "Changes the permission mode of this session: careful, balanced, autopilot.",
    when: { name: "tab", shift: true, overlay: false, switcher: false, debug: false, approval: false, connected: true },
    run: () => ({ kind: "cycle-mode" }),
  },
  {
    id: "suggest-tab",
    label: "Tab",
    contexts: ["composer"],
    description: "Fills in the selected command or argument.",
    when: { name: "tab", overlay: false, switcher: false, suggestions: true },
    run: () => ({ kind: "suggest", key: "tab" }),
  },
  {
    id: "suggest-enter",
    label: "Enter",
    contexts: ["composer"],
    description: "Fills in a partial command, or sends a finished one.",
    when: { name: "return", overlay: false, switcher: false, suggestions: true },
    run: () => ({ kind: "suggest", key: "enter" }),
  },
  {
    id: "row-up",
    label: "Up",
    contexts: ["composer"],
    description: "In a draft with text, moves the cursor up a row, or to the start on the first row.",
    when: { name: "up", overlay: false, switcher: false, suggestions: false, busy: false, history: false, draftEmpty: false },
    run: () => ({ kind: "move-row", direction: -1 }),
  },
  {
    id: "row-down",
    label: "Down",
    contexts: ["composer"],
    description: "In a draft with text, moves the cursor down a row, or to the end on the last row.",
    when: { name: "down", overlay: false, switcher: false, suggestions: false, busy: false, history: false, draftEmpty: false },
    run: () => ({ kind: "move-row", direction: 1 }),
  },
  {
    id: "history-up",
    label: "Up",
    contexts: ["composer"],
    description: "On an empty line, recalls an earlier message, newest first.",
    when: { name: "up", overlay: false, switcher: false, suggestions: false, busy: false },
    run: (place) =>
      place.history || place.draftEmpty ? { kind: "history", key: "older" } : { kind: "ignore" },
  },
  {
    id: "history-down",
    label: "Down",
    contexts: ["composer"],
    description: "Steps back toward the line you had before recalling.",
    when: { name: "down", overlay: false, switcher: false, suggestions: false, busy: false, history: true },
    run: () => ({ kind: "history", key: "newer" }),
  },
  {
    id: "history-close",
    label: "Esc",
    contexts: ["composer"],
    description: "Restores the draft from before you recalled a message.",
    when: { name: "escape", overlay: false, history: true },
    run: () => ({ kind: "history", key: "close" }),
  },
  {
    id: "result-page-up",
    label: "Page Up",
    contexts: ["transcript"],
    description: "With Ctrl-O on, shows the previous 20 rows of the newest data result that has more.",
    when: { name: "page-up", overlay: false, switcher: false, debug: false, resultPages: true },
    run: () => ({ kind: "result-page", toward: "up" }),
  },
  {
    id: "result-page-down",
    label: "Page Down",
    contexts: ["transcript"],
    description: "With Ctrl-O on, shows the next 20 rows of that result.",
    when: { name: "page-down", overlay: false, switcher: false, debug: false, resultPages: true },
    run: () => ({ kind: "result-page", toward: "down" }),
  },
  {
    id: "page-up",
    label: "Page Up",
    contexts: ["transcript", "debug"],
    description: "Scrolls toward older lines, or this list when it is open.",
    when: { name: "page-up" },
    run: scrollChat("up"),
  },
  {
    id: "page-down",
    label: "Page Down",
    contexts: ["transcript", "debug"],
    description: "Scrolls toward newer lines, or this list when it is open.",
    when: { name: "page-down" },
    run: scrollChat("down"),
  },
  {
    id: "home",
    label: "Home",
    contexts: ["transcript", "debug"],
    description: "Jumps to the oldest line, or the top of this list.",
    when: { name: "home" },
    run: scrollChat("start"),
  },
  {
    id: "end",
    label: "End",
    contexts: ["transcript", "debug"],
    description: "Jumps back to the newest line, or the end of this list.",
    when: { name: "end" },
    run: scrollChat("end"),
  },
  {
    id: "close-help",
    label: "Esc",
    contexts: ["composer"],
    description: "Closes the command list.",
    when: { name: "escape", overlay: false, help: true },
    run: () => ({ kind: "close-help" }),
  },
  {
    id: "switcher-confirm",
    label: "y",
    contexts: ["switcher"],
    description: "Closes the selected session.",
    when: { input: "y", overlay: false, switcher: true, switcherConfirm: true },
    run: () => ({ kind: "switcher", key: "confirm" }),
  },
  {
    id: "switcher-disarm",
    label: "Esc",
    contexts: ["switcher"],
    description: "Cancels closing a session.",
    when: { name: "escape", overlay: false, switcher: true, switcherConfirm: true },
    run: () => ({ kind: "switcher", key: "disarm" }),
  },
  {
    id: "switcher-arm",
    label: "Ctrl-D",
    contexts: ["switcher"],
    description: "Asks before closing the selected session.",
    when: { name: "ctrl-d", overlay: false, switcher: true, switcherConfirm: false },
    run: () => ({ kind: "switcher", key: "arm" }),
  },
  {
    id: "switcher-backspace",
    label: "Backspace",
    contexts: ["switcher"],
    description: "Deletes the last letter of the filter.",
    when: { name: "backspace", overlay: false, switcher: true, switcherConfirm: false },
    run: () => ({ kind: "switcher", key: "backspace" }),
  },
  {
    id: "switcher-clear",
    label: "Esc",
    contexts: ["switcher"],
    description: "Clears the filter.",
    when: {
      name: "escape",
      overlay: false,
      switcher: true,
      switcherConfirm: false,
      switcherFiltering: true,
    },
    run: () => ({ kind: "switcher", key: "clear-query" }),
  },
  {
    id: "switcher-up",
    label: "Up",
    contexts: ["switcher"],
    description: "Moves the selection up.",
    when: { name: "up", overlay: false, switcher: true, switcherConfirm: false },
    run: () => ({ kind: "switcher", key: "up" }),
  },
  {
    id: "switcher-down",
    label: "Down",
    contexts: ["switcher"],
    description: "Moves the selection down.",
    when: { name: "down", overlay: false, switcher: true, switcherConfirm: false },
    run: () => ({ kind: "switcher", key: "down" }),
  },
  {
    id: "switcher-enter",
    label: "Enter",
    contexts: ["switcher"],
    description: "Opens the selected session.",
    when: { name: "return", overlay: false, switcher: true, switcherConfirm: false },
    run: () => ({ kind: "switcher", key: "enter" }),
  },
  {
    id: "switcher-new",
    label: "n",
    contexts: ["switcher"],
    description: "Starts a new session.",
    when: { input: "n", overlay: false, switcher: true, switcherConfirm: false, switcherFiltering: false },
    run: () => ({ kind: "switcher", key: "new" }),
  },
  {
    id: "switcher-close",
    label: "Esc",
    contexts: ["switcher"],
    description: "Closes the switcher.",
    when: {
      name: "escape",
      overlay: false,
      help: false,
      switcher: true,
      switcherConfirm: false,
      switcherFiltering: false,
    },
    run: () => ({ kind: "switcher", key: "close" }),
  },
  {
    id: "debug-close",
    label: "Esc",
    contexts: ["debug"],
    description: "Closes the debug panel.",
    when: { name: "escape", overlay: false, help: false, switcher: false, debug: true },
    run: () => ({ kind: "close-debug" }),
  },
  {
    id: "debug-tab",
    label: "Tab",
    contexts: ["debug"],
    description: "Switches the debug tab.",
    when: { name: "tab", overlay: false, switcher: false, debug: true },
    run: () => ({ kind: "debug-tab" }),
  },
  {
    id: "tool-output",
    label: "Ctrl-O",
    contexts: ["transcript"],
    description: "Shows or hides the output of tool calls, the whole diff of each edit, the body of each skill run, and the thinking of each reply.",
    when: { name: "ctrl-o", overlay: false, switcher: false },
    run: () => ({ kind: "toggle-tools" }),
  },
  {
    id: "restart-service",
    label: "Ctrl-R",
    contexts: ["composer"],
    description: "Restarts golem's service when the banner offers it, such as after brew upgrade.",
    when: { name: "ctrl-r", overlay: false, switcher: false },
    run: () => ({ kind: "restart-service" }),
  },
  {
    id: "show-keys",
    label: "?",
    contexts: ["composer"],
    description: "On an empty line, shows the key list.",
    when: { name: "question", overlay: false, switcher: false, draftEmpty: true, busy: false },
    run: () => ({ kind: "toggle-overlay" }),
  },
  {
    id: "send",
    label: "Enter",
    contexts: ["composer"],
    description: "Sends the message.",
    when: { name: "return", overlay: false, switcher: false, connected: true },
    run: () => ({ kind: "submit" }),
  },
  ...editKeys(),
];

function helperAskKeys(): KeyBinding[] {
  const answer = (
    id: string,
    label: string,
    description: string,
    press: { name?: PressName; input?: string },
    choice: HelperAskAnswer,
  ): KeyBinding => ({
    id,
    label,
    contexts: ["approval"],
    description,
    when: { ...press, overlay: false, switcher: false, helperAsk: true },
    run: () => ({ kind: "helper-ask", answer: choice }),
  });
  return [
    answer("helper-once", "a", "While a helper asks: allows its call once. Enter does the same.", { input: "a" }, "once"),
    answer("helper-enter", "Enter", "While a helper asks: allows its call once.", { name: "return" }, "once"),
    answer("helper-session", "h", "While a helper asks: allows the call, and this tool for that helper.", { input: "h" }, "helper"),
    answer(
      "helper-all",
      "t",
      "While several helpers ask the same: allows the call for all of them.",
      { input: "t" },
      "all-helpers",
    ),
    answer("helper-deny", "d", "While a helper asks: denies its call. Esc does the same.", { input: "d" }, "deny"),
    answer("helper-deny-esc", "Esc", "While a helper asks: denies its call.", { name: "escape" }, "deny"),
    {
      id: "ask-next",
      label: "Tab",
      contexts: ["approval"],
      description: "While two or more questions wait: shows the next one.",
      when: { name: "tab", shift: false, overlay: false, switcher: false, askPages: true },
      run: () => ({ kind: "ask-next" }),
    },
  ];
}

/** The keys of "start these helpers?": Enter runs, d or Esc has golem do the work in the chat. Nothing is saved for the session. */
function useHelpersKeys(): KeyBinding[] {
  const answer = (id: string, label: string, description: string, press: { name?: PressName; input?: string }, run: boolean): KeyBinding => ({
    id,
    label,
    contexts: ["approval"],
    description,
    when: { ...press, overlay: false, switcher: false, approval: true, approvalEdit: false, useHelpers: true },
    run: () => ({ kind: "helpers-run", run }),
  });
  return [
    answer("helpers-run", "Enter", "While golem asks to start helpers: runs them.", { name: "return" }, true),
    {
      id: "helpers-cheaper",
      label: "c",
      contexts: ["approval"],
      description: "While golem asks to start a large batch of helpers: starts them on a cheaper model.",
      when: { input: "c", overlay: false, switcher: false, approval: true, approvalEdit: false, useHelpers: true, useHelpersCheaper: true },
      run: () => ({ kind: "helpers-run", run: true, cheaper: true }),
    },
    answer("helpers-chat", "d", "While golem asks to start helpers: it does the work in the chat. Esc does the same.", { input: "d" }, false),
    answer("helpers-chat-esc", "Esc", "While golem asks to start helpers: it does the work in the chat.", { name: "escape" }, false),
  ];
}

function approvalKeys(): KeyBinding[] {
  const answer = (
    id: string,
    label: string,
    description: string,
    press: { name?: PressName; input?: string },
    decision: "allow" | "allow_session" | "allow_always" | "deny",
    claude?: boolean,
  ): KeyBinding => ({
    id,
    label,
    contexts: ["approval"],
    description,
    when: {
      ...press,
      overlay: false,
      switcher: false,
      approval: true,
      approvalEdit: false,
      useHelpers: false,
      ...(claude === undefined ? {} : { claude }),
    },
    run: () => ({ kind: "approve", decision }),
  });
  const scroll = (
    id: string,
    label: string,
    description: string,
    name: PressName,
    toward: ScrollToward,
    line: boolean,
  ): KeyBinding => ({
    id,
    label,
    contexts: ["approval"],
    description,
    when: { name, overlay: false, switcher: false, approval: true, approvalDiff: true, approvalEdit: false },
    run: () => ({ kind: "scroll-diff", toward, line }),
  });
  return [
    scroll("diff-line-up", "Up", "Scrolls the diff of the waiting change up a line.", "up", "up", true),
    scroll("diff-line-down", "Down", "Scrolls the diff down a line.", "down", "down", true),
    scroll("diff-page-up", "Page Up", "Scrolls the diff up a page.", "page-up", "up", false),
    scroll("diff-page-down", "Page Down", "Scrolls the diff down a page.", "page-down", "down", false),
    answer("approve-once", "a", "Allows the waiting tool call once. Enter does the same.", { input: "a" }, "allow"),
    answer("approve-enter", "Enter", "Allows the waiting tool call once.", { name: "return" }, "allow"),
    answer(
      "approve-session",
      "s",
      "Allows the call, and this tool for the rest of the session.",
      { input: "s" },
      "allow_session",
      false,
    ),
    answer(
      "approve-always",
      "w",
      "Allows the call, and writes a rule to ~/.golem/config.toml so it never asks again.",
      { input: "w" },
      "allow_always",
      false,
    ),
    answer("deny", "d", "Denies the waiting tool call. Esc does the same.", { input: "d" }, "deny"),
    {
      id: "approve-edit",
      label: "e",
      contexts: ["approval"],
      description: "Opens the call's arguments as JSON to edit, then allow once.",
      when: { input: "e", overlay: false, switcher: false, approval: true, approvalEdit: false, useHelpers: false, claude: false },
      run: () => ({ kind: "edit-args" }),
    },
    answer("deny-esc", "Esc", "Denies the waiting tool call.", { name: "escape" }, "deny"),
  ];
}

/** A Claude Code session is read-only: y and n answer its question, and c copies it to a golem chat. */
function claudeKeys(): KeyBinding[] {
  const answer = (id: string, input: string, description: string, decision: "allow" | "deny"): KeyBinding => ({
    id,
    label: input,
    contexts: ["approval"],
    description,
    when: { input, overlay: false, switcher: false, approval: true, approvalEdit: false, useHelpers: false, claude: true },
    run: () => ({ kind: "approve", decision }),
  });
  return [
    answer("claude-allow", "y", "While a Claude Code session asks: allows the call, by Claude Code's rules.", "allow"),
    answer("claude-deny", "n", "While a Claude Code session asks: denies the call.", "deny"),
    {
      id: "claude-copy",
      label: "c",
      contexts: ["composer"],
      description: "In a read-only Claude Code session: copies it to a golem chat.",
      when: { input: "c", overlay: false, switcher: false, approval: false, claude: true, draftEmpty: true, connected: true },
      run: () => ({ kind: "claude-copy" }),
    },
  ];
}

function checksKeys(): KeyBinding[] {
  const answer = (id: string, input: string, description: string, on: boolean): KeyBinding => ({
    id,
    label: input,
    contexts: ["composer"],
    description,
    when: { input, overlay: false, switcher: false, approval: false, question: true, draftEmpty: true, connected: true },
    run: () => ({ kind: "checks", on }),
  });
  return [
    answer("checks-yes", "y", "While golem asks about running checks, with no draft: runs them after its edits in this chat.", true),
    answer("checks-no", "n", "While golem asks about running checks, with no draft: not in this chat.", false),
  ];
}

function consentKeys(): KeyBinding[] {
  const answer = (
    id: string,
    description: string,
    input: string,
    choice: "session" | "once" | "local",
  ): KeyBinding => ({
    id,
    label: input,
    contexts: ["approval"],
    description,
    when: { input, overlay: false, switcher: false, consent: true },
    run: () => ({ kind: "consent", answer: choice }),
  });
  return [
    answer("consent-session", "Allows a paid model for the rest of the session.", "a", "session"),
    answer("consent-once", "Allows a paid model for this turn only.", "o", "once"),
    answer("consent-local", "Stays on a local model for this turn.", "l", "local"),
    {
      id: "consent-show",
      label: "s",
      contexts: ["approval"],
      description: "Shows or hides the brief and the diff of a helper's paid question.",
      when: { input: "s", overlay: false, switcher: false, consent: true, consentShow: true },
      run: () => ({ kind: "consent-show" }),
    },
  ];
}

/** The keys of a workflow review under the composer: y approves, r opens the draft in the editor, n rejects. */
function reviewKeys(): KeyBinding[] {
  const answer = (id: string, description: string, input: string, effect: KeyEffect): KeyBinding => ({
    id,
    label: input,
    contexts: ["approval"],
    description,
    when: { input, overlay: false, switcher: false, review: true, reviewEdit: false, draftEmpty: true },
    run: () => effect,
  });
  const edit = (id: string, label: string, description: string, name: PressName, run: ArgsKey): KeyBinding => ({
    id,
    label,
    contexts: ["approval"],
    description,
    when: { name, overlay: false, switcher: false, review: true, reviewEdit: true },
    run: () => ({ kind: "review-args", key: run }),
  });
  return [
    answer("review-approve", "While a workflow review waits: approves the draft as it is.", "y", { kind: "review", verdict: "approve" }),
    answer("review-edit", "While a workflow review waits: opens the draft to reply with edits.", "r", { kind: "review-edit" }),
    answer("review-reject", "While a workflow review waits: rejects the draft.", "n", { kind: "review", verdict: "reject" }),
    edit("review-edit-submit", "Enter", "While editing a review's draft, sends the edit.", "return", { kind: "submit" }),
    edit("review-edit-cancel", "Esc", "While editing a review's draft, goes back to the question.", "escape", { kind: "cancel" }),
  ];
}

function argsEditKeys(): KeyBinding[] {
  const key = (id: string, label: string, description: string, name: PressName, run: ArgsKey): KeyBinding => ({
    id,
    label,
    contexts: ["approval"],
    description,
    when: { name, overlay: false, switcher: false, approval: true, approvalEdit: true },
    run: () => ({ kind: "args", key: run }),
  });
  return [
    key("args-submit", "Enter", "While editing arguments, allows the call once with them.", "return", { kind: "submit" }),
    key("args-cancel", "Esc", "While editing arguments, goes back to the question.", "escape", { kind: "cancel" }),
  ];
}

function editKey(
  id: string,
  label: string,
  description: string,
  name: PressName,
  op: EditOp | "external",
): KeyBinding {
  return {
    id,
    label,
    contexts: ["composer"],
    description,
    when: { name, overlay: false, switcher: false, busy: false, connected: true },
    run: () => (op === "external" ? { kind: "edit-external" } : { kind: "edit", op }),
  };
}

function editKeys(): KeyBinding[] {
  return [
    editKey("left", "Left", "Moves the cursor left.", "left", "left"),
    editKey("right", "Right", "Moves the cursor right.", "right", "right"),
    editKey("word-left", "Alt-Left", "Moves the cursor to the previous word.", "alt-left", "word-left"),
    editKey("word-right", "Alt-Right", "Moves the cursor to the next word.", "alt-right", "word-right"),
    editKey("line-start", "Ctrl-A", "Moves the cursor to the start of the line.", "ctrl-a", "line-start"),
    editKey("line-end", "Ctrl-E", "Moves the cursor to the end of the line.", "ctrl-e", "line-end"),
    editKey("backspace", "Backspace", "Deletes the character before the cursor.", "backspace", "backspace"),
    editKey("delete", "Delete", "Deletes the character after the cursor.", "delete", "delete"),
    editKey("delete-word", "Ctrl-W", "Deletes the word before the cursor.", "ctrl-w", "delete-word"),
    editKey(
      "alt-backspace",
      "Alt-Backspace",
      "Deletes the word before the cursor.",
      "alt-backspace",
      "delete-word",
    ),
    editKey("delete-to-start", "Ctrl-U", "Deletes back to the start of the line.", "ctrl-u", "delete-to-start"),
    editKey("delete-to-end", "Ctrl-K", "Deletes forward to the end of the line.", "ctrl-k", "delete-to-end"),
    editKey("newline", "Shift-Enter", "Inserts a new line. Alt-Enter does the same.", "alt-return", "newline"),
    editKey("editor", "Ctrl-G", "Opens the draft in your editor.", "ctrl-g", "external"),
  ];
}

const EDIT_KEYS = editKeys();

export type OverlayLine = {
  text: string;
  dim: boolean;
  /** Draw in the accent colour. */
  accent?: boolean;
  /** Draw these pieces in turn, each in its own colour, in place of `text`. */
  segments?: { text: string; color?: string }[];
  /** From column `start`, draw the rest dim (`fits`), in the warning colour (`tight`), or the alert colour (`too_big`). */
  gauge?: { start: number; fit: "fits" | "tight" | "too_big" };
};

/** Grouped by context. A binding is listed once for each context it names. */
export function keyOverlayLines(keys: readonly KeyBinding[], columns: number): OverlayLine[] {
  const lines: OverlayLine[] = [];
  for (const context of KEY_CONTEXTS) {
    const group = keys.filter((key) => key.contexts.includes(context));
    if (group.length === 0) {
      continue;
    }
    lines.push({ text: fitLine(context, columns), dim: true });
    const labelWidth = group.reduce((max, key) => Math.max(max, key.label.length), 0);
    for (const key of group) {
      lines.push({
        text: fitLine(`  ${key.label.padEnd(labelWidth)}  ${key.description}`, columns),
        dim: false,
      });
    }
  }
  return lines;
}

export function pressKey(place: KeyPlace, press: Press): KeyEffect {
  const binding = KEYS.find((key) => whenMatches(key.when, place, press));
  if (binding !== undefined) {
    return binding.run(place);
  }
  if (
    place.switcher &&
    !place.switcherConfirm &&
    !place.overlay &&
    press.input.length === 1 &&
    !press.ctrl &&
    !press.meta &&
    press.name === null
  ) {
    return { kind: "switcher", key: { kind: "type", text: press.input } };
  }
  if (place.approvalEdit === true && !place.overlay) {
    return argsPress(place, press);
  }
  if (place.reviewEdit === true && !place.overlay) {
    const effect = argsPress(place, press);
    return effect.kind === "args" ? { kind: "review-args", key: effect.key } : effect;
  }
  if (
    press.input.length > 0 &&
    !press.ctrl &&
    !press.meta &&
    place.connected &&
    !place.busy &&
    !place.overlay &&
    !place.switcher &&
    place.claude !== true
  ) {
    return { kind: "insert", text: press.input };
  }
  return { kind: "ignore" };
}

/** The composer's edit keys, applied to the arguments open in the editor. */
function argsPress(place: KeyPlace, press: Press): KeyEffect {
  const editing = { ...place, busy: false, connected: true };
  const effect = EDIT_KEYS.find((key) => whenMatches(key.when, editing, press))?.run(editing);
  if (effect?.kind === "edit") {
    return { kind: "args", key: { kind: "edit", op: effect.op } };
  }
  if (press.input.length > 0 && !press.ctrl && !press.meta && press.name === null) {
    return { kind: "args", key: { kind: "insert", text: press.input } };
  }
  return { kind: "ignore" };
}

export function classifyPress(input: string, key: KeyFlags): Press {
  const press: Press = { name: null, input, ctrl: key.ctrl, meta: key.meta };
  if (key.ctrl && input === "c") {
    return { ...press, name: "ctrl-c" };
  }
  if (key.ctrl && input === "d") {
    return { ...press, name: "ctrl-d" };
  }
  if (key.ctrl && !key.meta) {
    const named = ctrlName(input);
    if (named !== null) {
      return { ...press, name: named };
    }
  }
  if (key.leftArrow) {
    return { ...press, name: key.meta ? "alt-left" : "left" };
  }
  if (key.rightArrow) {
    return { ...press, name: key.meta ? "alt-right" : "right" };
  }
  if (key.pageUp) {
    return { ...press, name: "page-up" };
  }
  if (key.pageDown) {
    return { ...press, name: "page-down" };
  }
  if (key.home) {
    return { ...press, name: "home" };
  }
  if (key.end) {
    return { ...press, name: "end" };
  }
  if (key.upArrow) {
    return key.shift ? { ...press, name: "up", shift: true } : { ...press, name: "up" };
  }
  if (key.downArrow) {
    return key.shift ? { ...press, name: "down", shift: true } : { ...press, name: "down" };
  }
  if (key.escape) {
    return { ...press, name: "escape" };
  }
  if (key.tab) {
    return key.shift ? { ...press, name: "tab", shift: true } : { ...press, name: "tab" };
  }
  if (key.return) {
    return { ...press, name: key.meta || key.shift ? "alt-return" : "return" };
  }
  if (key.backspace) {
    return { ...press, name: key.meta ? "alt-backspace" : "backspace" };
  }
  if (key.delete) {
    return { ...press, name: "delete" };
  }
  if (input === "?") {
    return { ...press, name: "question" };
  }
  return press;
}

function ctrlName(input: string): PressName | null {
  if (input === "a") {
    return "ctrl-a";
  }
  if (input === "e") {
    return "ctrl-e";
  }
  if (input === "w") {
    return "ctrl-w";
  }
  if (input === "u") {
    return "ctrl-u";
  }
  if (input === "k") {
    return "ctrl-k";
  }
  if (input === "g") {
    return "ctrl-g";
  }
  if (input === "o") {
    return "ctrl-o";
  }
  if (input === "r") {
    return "ctrl-r";
  }
  return null;
}

/** Sequences Ink names `f1` and then drops, so `useInput` never reports the key. */
const F1_SEQUENCES = new Set(["\u001bOP", "\u001b[P", "\u001b[11~", "\u001b[[A"]);

export function isF1(sequence: string): boolean {
  return F1_SEQUENCES.has(sequence);
}

/** Offset 0 is the first line. Page Up moves toward it. */
export function moveOverlayOffset(
  offset: number,
  toward: ScrollToward,
  lineCount: number,
  window: number,
): number {
  const visible = Math.max(1, window);
  const max = Math.max(0, lineCount - visible);
  const page = Math.max(1, visible - 1);
  if (toward === "start") {
    return 0;
  }
  if (toward === "end") {
    return max;
  }
  if (toward === "down") {
    return Math.min(max, offset + page);
  }
  return Math.max(0, offset - page);
}

function whenMatches(when: KeyWhen, place: KeyPlace, press: Press): boolean {
  if (when.name !== undefined && when.name !== press.name) {
    return false;
  }
  if (when.shift !== undefined && when.shift !== (press.shift === true)) {
    return false;
  }
  if (when.input !== undefined && when.input !== press.input) {
    return false;
  }
  if (when.overlay !== undefined && when.overlay !== place.overlay) {
    return false;
  }
  if (when.help !== undefined && when.help !== place.help) {
    return false;
  }
  if (when.switcher !== undefined && when.switcher !== place.switcher) {
    return false;
  }
  if (when.switcherConfirm !== undefined && when.switcherConfirm !== place.switcherConfirm) {
    return false;
  }
  if (when.switcherFiltering !== undefined && when.switcherFiltering !== place.switcherFiltering) {
    return false;
  }
  if (when.debug !== undefined && when.debug !== place.debug) {
    return false;
  }
  if (when.approval !== undefined && when.approval !== (place.approval === true)) {
    return false;
  }
  if (when.approvalDiff !== undefined && when.approvalDiff !== (place.approvalDiff === true)) {
    return false;
  }
  if (when.resultPages !== undefined && when.resultPages !== (place.resultPages === true)) {
    return false;
  }
  if (when.consent !== undefined && when.consent !== (place.consent === true)) {
    return false;
  }
  if (when.consentShow !== undefined && when.consentShow !== (place.consentShow === true)) {
    return false;
  }
  if (when.helperAsk !== undefined && when.helperAsk !== (place.helperAsk === true)) {
    return false;
  }
  if (when.useHelpersCheaper !== undefined && when.useHelpersCheaper !== (place.useHelpersCheaper === true)) {
    return false;
  }
  if (when.useHelpers !== undefined && when.useHelpers !== (place.useHelpers === true)) {
    return false;
  }
  if (when.askPages !== undefined && when.askPages !== (place.askPages === true)) {
    return false;
  }
  if (when.review !== undefined && when.review !== (place.review === true)) {
    return false;
  }
  if (when.claude !== undefined && when.claude !== (place.claude === true)) {
    return false;
  }
  if (when.reviewEdit !== undefined && when.reviewEdit !== (place.reviewEdit === true)) {
    return false;
  }
  if (when.approvalEdit !== undefined && when.approvalEdit !== (place.approvalEdit === true)) {
    return false;
  }
  if (when.question !== undefined && when.question !== (place.question === true)) {
    return false;
  }
  if (when.draftEmpty !== undefined && when.draftEmpty !== place.draftEmpty) {
    return false;
  }
  if (when.busy !== undefined && when.busy !== place.busy) {
    return false;
  }
  if (when.connected !== undefined && when.connected !== place.connected) {
    return false;
  }
  if (when.suggestions !== undefined && when.suggestions !== place.suggestions) {
    return false;
  }
  if (when.history !== undefined && when.history !== place.history) {
    return false;
  }
  return true;
}

function fitLine(text: string, columns: number): string {
  if (columns <= 0) {
    return "";
  }
  if (text.length <= columns) {
    return text;
  }
  if (columns === 1) {
    return "\u2026";
  }
  return `${text.slice(0, columns - 1)}\u2026`;
}
