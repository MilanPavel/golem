import {
  applySuggestion,
  collapsePaste,
  expandPastes,
  moveSuggestion,
  noPastes,
  prunePastes,
  suggest,
  type Pastes,
  type SuggestCommand,
} from "@golem/view";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import type { DraftFile } from "../../store/drafts.ts";
import type { DraftFiles } from "../../store/page-context.tsx";
import { cn } from "../../ui/cn.ts";
import { useSendKey } from "../chat/chat-choices.ts";
import { SendIcon, StopIcon } from "../../ui/icons.tsx";
import { FileChips } from "./file-chips.tsx";
import { NoticeLine, type CommandNotice } from "./notice-line.tsx";
import { recall, type History, type Recall } from "./history.ts";
import { registerComposer } from "./active-composer.ts";
import { SuggestionList } from "./suggestion-list.tsx";
import { blockAtCaret, codeBlocks, codeFromClipboard, enterBelongsToBlock, insertCodeBlock } from "./code-blocks.ts";
import { isLargePaste } from "../../store/draft-files.ts";
import { MessageBox, type MessageBoxHandle } from "./message-box.tsx";
import { PlusMenu, type PlusMenuData } from "./plus-menu.tsx";
import { hasMod } from "../../ui/platform.ts";
import { useDesktopDrop } from "./desktop-drop.ts";
import { useDictation } from "./dictation.ts";
import { DictationButton, DictationLine } from "./dictation-button.tsx";

export const BUSY_HINT = "golem is answering. Press Esc to stop it.";
export const FILE_FAILED_HINT = "A picture did not upload. Retry it or remove it, then send.";
export const FILES_WAIT_LABEL = "Send when the pictures are uploaded";

export type ComposerProps = {
  /** "large" is the centred composer of the empty screen. */
  size?: "dock" | "large";
  text: string;
  onTextChange: (text: string) => void;
  pastes: Pastes;
  onPastesChange: (pastes: Pastes) => void;
  history: History;
  /**
   * Sends the text, long pastes already expanded. A rejection puts the text back. Resolving with
   * "handled" means the text was a command, which history does not keep; "busy" means a run holds
   * it back, so the draft stays and the hint says why.
   */
  onSend: (text: string, files?: readonly string[]) => Promise<unknown>;
  /** The pictures of the draft. Without them the composer takes none. They go with the message as the ids of their uploads. */
  draftFiles?: DraftFiles;
  /** The slash commands. With them, `/` at the start of the draft suggests them. */
  commands?: readonly SuggestCommand[];
  /** What `@` can name, such as the data sources. With them, a word that starts with `@` at the end of the draft suggests them. */
  mentions?: readonly string[];
  /** The person changed the draft: typed, pasted, or recalled an older text. */
  onEdit?: () => void;
  /** "at-once" clears the draft when it is sent; "on-success" keeps it on screen until the send worked. */
  clear?: "at-once" | "on-success";
  /** A send is in flight and the composer waits for it. */
  pending?: boolean;
  /** A run is in progress: the send button becomes Stop, and Enter sends nothing. */
  busy?: boolean;
  onStop?: () => void;
  /** Why nothing can be sent, such as no connection. It becomes the placeholder. */
  disabledReason?: string | null;
  placeholder?: string;
  label?: string;
  autoFocus?: boolean;
  describedBy?: string;
  /** The send button's name. Review notes make it "Send with notes". */
  sendLabel?: string;
  /** An empty text may be sent, as when review notes go alone. */
  allowEmpty?: boolean;
  /** The command palette runs its commands in this composer, and fills its draft. */
  forPalette?: boolean;
  /** The chips at the left of the row inside the box: model, folder, and later the branch. */
  barLeft?: ReactNode;
  /** The chips at the right of the row, before Send: context and mode. */
  barRight?: ReactNode;
  /** A strip just above the box, such as the review notes. */
  strip?: ReactNode;
  /** What will happen to the pictures of the draft, as a line under the box. It never stops a send; an action without a handler sends. */
  pictureNotice?: CommandNotice | null;
  /** What the + menu lists beyond the picker: the skills and the data sources. */
  plusMenu?: PlusMenuData;
};

const blockExtensions = [codeBlocks()];

/** A slash command is not held back by a run in progress, but `//` is a message. */
function isCommandLine(text: string): boolean {
  const line = text.trimStart();
  return line.startsWith("/") && !line.startsWith("//");
}

function atEdge(box: MessageBoxHandle, value: string, edge: "start" | "end", recalling: boolean): boolean {
  const { from, to } = box.selection();
  if (from !== to) {
    return false;
  }
  const single = !value.includes("\n");
  if (edge === "start") {
    return from === 0 || (recalling && single);
  }
  return from === value.length || (recalling && single);
}

/** The message box: a card that turns clay when focused, with the send button inside. */
export function Composer({
  size = "dock",
  text,
  onTextChange,
  pastes,
  onPastesChange,
  history,
  onSend,
  draftFiles,
  commands,
  mentions,
  onEdit,
  clear = "at-once",
  pending = false,
  busy = false,
  onStop,
  disabledReason = null,
  placeholder = "Message golem",
  label = "Message",
  autoFocus = false,
  describedBy,
  forPalette = false,
  sendLabel = "Send",
  allowEmpty = false,
  barLeft = null,
  barRight = null,
  strip = null,
  pictureNotice = null,
  plusMenu,
}: ComposerProps) {
  const field = useRef<MessageBoxHandle>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [fileHint, setFileHint] = useState<string | null>(null);
  const [waitingForFiles, setWaitingForFiles] = useState(false);
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const sendKey = useSendKey();
  const recalled = useRef<Recall | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const [dismissed, setDismissed] = useState<string | null>(null);
  // The + menu's Commands… over a draft that has text: the list opens without the draft becoming a command.
  const [keep, setKeep] = useState<string | null>(null);
  const keeping = keep !== null && keep === text && text !== "";
  const [pick, setPick] = useState<{ draft: string; index: number }>({ draft: "", index: 0 });
  const listId = useId();
  const optionId = (index: number) => `${listId}-option-${index}`;
  const caret = useRef<number | "start" | "end" | null>(null);
  const live = useRef({ text, pastes });
  const disabled = disabledReason !== null;

  useEffect(() => {
    live.current = { text, pastes };
  });

  // In the desktop app a dropped file comes as paths, and the daemon on this Mac reads each one.
  useDesktopDrop({
    accepting: draftFiles !== undefined && !disabled,
    setDragging,
    taken: () => setFileHint(null),
    addPaths: (paths) => draftFiles?.addPaths(paths),
  });

  // In the desktop app on a Mac the microphone button speaks into the draft at the caret.
  const dictation = useDictation({
    text: () => live.current.text,
    caret: () => field.current?.selection().to ?? live.current.text.length,
    write: (next, at) => {
      if (at !== null) caret.current = at;
      onEdit?.();
      onTextChange(next);
    },
  });

  const latest = useRef({ onSend, onTextChange, onEdit, onPastesChange, history });
  useEffect(() => {
    latest.current = { onSend, onTextChange, onEdit, onPastesChange, history };
  });

  useEffect(() => {
    if (!forPalette) return;
    return registerComposer({
      run: (line) => latest.current.onSend(line),
      insert: (value) => {
        // The new line replaces the draft, so the old one goes to history: ↑ brings it back.
        const old = expandPastes(live.current.text, live.current.pastes);
        if (old.trim() !== "" && old !== value) latest.current.history.add(old);
        caret.current = "end";
        recalled.current = null;
        setBrowsing(false);
        latest.current.onEdit?.();
        latest.current.onPastesChange(noPastes);
        latest.current.onTextChange(value);
        field.current?.focus();
      },
      focus: () => field.current?.focus(),
    });
  }, [forPalette]);

  useEffect(() => {
    if (autoFocus) {
      field.current?.focus();
    }
  }, [autoFocus]);

  useLayoutEffect(() => {
    const box = field.current;
    if (!box) {
      return;
    }
    if (caret.current !== null) {
      const at = caret.current === "start" ? 0 : caret.current === "end" ? text.length : caret.current;
      box.setCaret(at);
      caret.current = null;
    }
  }, [text]);

  const items = useMemo(
    () =>
      busy || browsing || pending || disabled || dismissed === text
        ? []
        : keeping
          ? // Picking a command writes `/name ` in front of the kept text, as the Skills row does.
            suggest("/", commands ?? []).map((item) => ({ ...item, completion: item.completion + text, partial: true }))
          : suggest(text, commands ?? [], mentions ?? []),
    [commands, mentions, busy, browsing, pending, disabled, dismissed, text, keeping],
  );
  const open = items.length > 0;
  const selected = pick.draft === text ? Math.min(pick.index, items.length - 1) : 0;
  const activeOption = open ? optionId(selected) : undefined;

  // The same text for the same count, so typing that keeps the count announces nothing.
  const count = open ? `${items.length} ${items.length === 1 ? "suggestion" : "suggestions"}` : "";

  useEffect(() => {
    if (activeOption !== undefined) {
      document.getElementById(activeOption)?.scrollIntoView?.({ block: "nearest" });
    }
  }, [activeOption]);

  function recalling(next: Recall | null): void {
    recalled.current = next;
    setBrowsing(next !== null);
  }

  /** Puts a suggestion's completion in the draft, with the caret at its end. */
  function complete(index: number, key: "tab" | "enter"): void {
    const result = applySuggestion(text, items, index, key);
    if (result.submit) {
      void submit();
    } else if (result.draft !== text) {
      caret.current = keeping ? result.draft.length - text.length : "end";
      setKeep(null);
      recalling(null);
      onEdit?.();
      onTextChange(result.draft);
    }
  }

  async function submit(): Promise<void> {
    const raw = text;
    const sent = expandPastes(raw, pastes);
    const hasFiles = draftFiles !== undefined && draftFiles.files.length > 0 && !isCommandLine(sent);
    if ((sent.trim() === "" && !allowEmpty && !hasFiles) || pending || disabled || waitingForFiles) {
      return;
    }
    // The pictures that go with this message: the send waits for their uploads, and holds back if one failed.
    let carried: readonly DraftFile[] = [];
    if (draftFiles !== undefined && hasFiles) {
      setFileHint(null);
      if (draftFiles.files.some((file) => file.status === "uploading")) setWaitingForFiles(true);
      carried = await draftFiles.settled();
      setWaitingForFiles(false);
      if (carried.some((file) => file.status === "failed")) {
        setFileHint(FILE_FAILED_HINT);
        return;
      }
      if (sent.trim() === "" && !allowEmpty && carried.length === 0) return;
    }
    const carriedIds = carried.map((file) => file.id);
    const fileIds = carried.flatMap((file) => (file.fileId === null ? [] : [file.fileId]));
    const savedPastes = pastes;
    recalling(null);
    setHint(null);
    if (clear === "at-once") {
      onTextChange("");
      onPastesChange(noPastes);
      draftFiles?.setAside(carriedIds);
    }
    const restore = (): void => {
      if (clear === "at-once") {
        draftFiles?.restore(carried);
        const now = live.current.text;
        if (now === "") {
          onTextChange(raw);
          onPastesChange(savedPastes);
        } else {
          onTextChange(`${sent}\n${now}`);
        }
      }
    };
    try {
      const result = await onSend(sent, fileIds.length > 0 ? fileIds : undefined);
      if (result === "busy") {
        restore();
        setHint(BUSY_HINT);
        return;
      }
      if (result !== "handled") {
        history.add(sent);
      }
      if (clear === "on-success") {
        onTextChange("");
        onPastesChange(noPastes);
        for (const file of carried) draftFiles?.remove(file.id);
      } else {
        draftFiles?.release(carried);
      }
    } catch {
      history.add(sent);
      restore();
    }
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.isComposing || event.keyCode === 229) {
      return;
    }
    // ⌘U (Ctrl+U) opens the picker from the box, without the menu.
    if (draftFiles !== undefined && !disabled && event.key.toLowerCase() === "u" && hasMod(event) && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      picker.current?.click();
      return;
    }
    // In a code block ↵ adds a line, and ``` then ↵ starts one; only ⌘↵ sends from there.
    if (event.key === "Enter" && !open && !event.metaKey && !event.ctrlKey && enterBelongsToBlock(field.current?.view() ?? null)) {
      return;
    }
    // ↵ sends and ⇧↵ adds a line, or ⌘↵ sends and ↵ adds a line, as Settings › Chat says.
    const sends = sendKey === "mod" ? event.metaKey || event.ctrlKey : !event.shiftKey;
    if (event.key === "Enter" && (sends || (open && !event.shiftKey))) {
      event.preventDefault();
      if (open) {
        complete(selected, "enter");
      } else if (busy && !isCommandLine(text)) {
        setHint(BUSY_HINT);
      } else {
        void submit();
      }
      return;
    }
    if (open && event.key === "Escape") {
      event.preventDefault();
      setDismissed(text);
      return;
    }
    if (event.key === "Escape" && busy && onStop) {
      event.preventDefault();
      onStop();
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      return;
    }
    if (open && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault();
      setPick({ draft: text, index: moveSuggestion(selected, event.key === "ArrowUp" ? "up" : "down", items.length) });
      return;
    }
    if (open && event.key === "Tab") {
      event.preventDefault();
      complete(selected, "tab");
      return;
    }
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      const older = event.key === "ArrowUp";
      if (field.current === null || !atEdge(field.current, text, older ? "start" : "end", recalled.current !== null)) {
        return;
      }
      const step = recall(history.entries(), recalled.current, older ? "older" : "newer", text);
      if (step === null) {
        return;
      }
      event.preventDefault();
      recalling(step.at);
      caret.current = older ? "start" : "end";
      onEdit?.();
      onTextChange(step.text);
      onPastesChange(noPastes);
    }
  }

  /** Every file picked, dropped or pasted: a picture is shrunk, a text or code file goes as it is, and the daemon says why when it cannot read one. */
  function pictures(list: FileList | null | undefined): File[] {
    return list === null || list === undefined ? [] : [...list];
  }

  function onDrop(event: DragEvent<HTMLDivElement>): void {
    setDragging(false);
    if (draftFiles === undefined || disabled) return;
    const dropped = pictures(event.dataTransfer.files);
    if (dropped.length === 0) return;
    event.preventDefault();
    setFileHint(null);
    draftFiles.add(dropped);
  }

  function onPaste(event: ClipboardEvent): void {
    const data = event.clipboardData;
    if (data === null) {
      return;
    }
    const images = draftFiles === undefined ? [] : pictures(data.files);
    if (draftFiles !== undefined && images.length > 0) {
      event.preventDefault();
      setFileHint(null);
      draftFiles.add(images);
      return;
    }
    const pasted = data.getData("text/plain");
    if (pasted === "") {
      return;
    }
    // A large paste is a tile above the text, a text file for the model; the pencil on it gives the text back.
    const normal = pasted.replace(/\r\n?/g, "\n");
    if (draftFiles !== undefined && !disabled && !pending && isLargePaste(normal)) {
      const code = codeFromClipboard(data);
      event.preventDefault();
      setFileHint(null);
      draftFiles.addPasted(code === null ? normal : code.code, code?.language);
      return;
    }
    // Code from an editor becomes a block in the box, not a token.
    if (codeFromClipboard(data) !== null) {
      return;
    }
    const result = collapsePaste(pastes, pasted);
    if (result.pastes === pastes) {
      return;
    }
    event.preventDefault();
    const { from: start, to: end } = field.current?.selection() ?? { from: text.length, to: text.length };
    const next = text.slice(0, start) + result.insert + text.slice(end);
    caret.current = start + result.insert.length;
    recalling(null);
    onEdit?.();
    onPastesChange(result.pastes);
    onTextChange(next);
  }

  /** The pencil on a pasted tile: the text goes back into the box at the caret, a code editor's paste as a code block, and the tile goes. It is not pasted again, so the large-paste rule does not see it. */
  function editPasted(file: DraftFile): void {
    if (file.text === undefined || disabled || pending) return;
    draftFiles?.remove(file.id);
    const { from, to } = field.current?.selection() ?? { from: text.length, to: text.length };
    const view = field.current?.view() ?? null;
    const inBlock = view !== null && blockAtCaret(view.state) !== null;
    const code = file.text.replace(/\n+$/, "");
    if (file.fence !== undefined && !inBlock) {
      const result = insertCodeBlock(text, from, to, code, file.fence);
      caret.current = result.caret;
      onTextChange(result.text);
    } else {
      caret.current = from + file.text.length;
      onTextChange(text.slice(0, from) + file.text + text.slice(to));
    }
    recalling(null);
    onEdit?.();
    field.current?.focus();
  }

  /** Writes `prefix` at the start of the draft, so the slash list or a skill command reads it. A draft that already starts with `/` is replaced. */
  function writeAtStart(prefix: string): void {
    const rest = text.startsWith("/") ? "" : text;
    caret.current = prefix.length;
    recalling(null);
    setDismissed(null);
    onEdit?.();
    onTextChange(prefix + rest);
    field.current?.focus();
  }

  /** Opens the command list. An empty draft gets `/`; a draft with text keeps it, and the list writes the command in front of it. */
  function openCommands(): void {
    setDismissed(null);
    if (text === "") {
      writeAtStart("/");
    } else if (!text.startsWith("/")) {
      setKeep(text);
    }
    field.current?.focus();
  }

  /** Writes `@name ` where the caret is. */
  function insertMention(name: string): void {
    const { from, to } = field.current?.selection() ?? { from: text.length, to: text.length };
    const before = text.slice(0, from);
    const spaced = before === "" || /\s$/.test(before) ? "" : " ";
    const insert = `${spaced}@${name} `;
    caret.current = from + insert.length;
    recalling(null);
    onEdit?.();
    onTextChange(before + insert + text.slice(to));
    field.current?.focus();
  }

  const large = size === "large";
  const stopping = busy && onStop !== undefined;
  const hasPictures = draftFiles !== undefined && draftFiles.files.length > 0;
  const uploading = draftFiles !== undefined && draftFiles.files.some((file) => file.status === "uploading");
  return (
    <div className="relative flex flex-col gap-1.5">
      {open ? (
        <SuggestionList
          id={listId}
          optionId={optionId}
          label={text.startsWith("/") || keeping ? "Commands" : "Data sources"}
          items={items}
          selected={selected}
          onPick={(index) => complete(index, "tab")}
        />
      ) : null}
      {commands === undefined && mentions === undefined ? null : (
        <div aria-live="polite" className="sr-only">
          {count}
        </div>
      )}
      {strip}
      <div className="@container/comp min-w-0">
        <div
          data-composer={size}
          className={cn(
            "flex flex-col gap-2.5 rounded-xl border border-line-strong bg-surface py-3 pr-3 pl-4 text-left shadow-soft focus-within:border-clay",
            dragging && "border-clay",
            disabled && "opacity-70",
          )}
          onDragOver={(event) => {
            if (draftFiles === undefined || disabled || !event.dataTransfer.types.includes("Files")) return;
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
        >
          {draftFiles === undefined ? null : <FileChips files={draftFiles.files} onRemove={draftFiles.remove} onRetry={draftFiles.retry} onEditText={editPasted} />}
          <MessageBox
            ref={field}
            value={text}
            disabled={disabled}
            readOnly={pending}
            label={label}
            attributes={{
              "aria-busy": pending ? "true" : undefined,
              "aria-describedby": describedBy,
              ...(commands === undefined && mentions === undefined
                ? {}
                : {
                    "aria-autocomplete": "list",
                    "aria-controls": open ? listId : undefined,
                    "aria-activedescendant": activeOption,
                  }),
            }}
            placeholder={disabledReason ?? placeholder}
            // Three lines in a chat (two on a phone), four on the empty screen; it grows to a limit, then scrolls.
            className={cn("w-full text-base leading-normal text-ink", large ? "min-h-24" : "min-h-12 sm:min-h-18")}
            onChange={(value) => {
              recalling(null);
              setHint(null);
              onEdit?.();
              onTextChange(value);
              const kept = prunePastes(value, pastes);
              if (kept !== pastes) {
                onPastesChange(kept);
              }
            }}
            extensions={blockExtensions}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
          />
          <div data-composer-bar="" className="-ml-2 flex flex-nowrap items-center gap-0.5">
            {draftFiles === undefined ? null : (
              <>
                <input
                  ref={picker}
                  type="file"
                  multiple
                  hidden
                  aria-label="Choose pictures"
                  onChange={(event) => {
                    const chosen = pictures(event.target.files);
                    event.target.value = "";
                    if (chosen.length > 0) {
                      setFileHint(null);
                      draftFiles.add(chosen);
                    }
                  }}
                />
                <PlusMenu
                  disabled={disabled}
                  data={plusMenu}
                  onPicker={() => picker.current?.click()}
                  onPickSkill={(name) => writeAtStart(`/skill run ${name} `)}
                  onPickSource={insertMention}
                  onCommands={commands === undefined ? undefined : openCommands}
                  onClosed={() => field.current?.focus()}
                />
              </>
            )}
            <div className="-m-1 flex min-w-0 flex-1 flex-nowrap items-center gap-0.5 overflow-hidden p-1">{barLeft}</div>
            <div className="ml-auto flex shrink-0 flex-nowrap items-center gap-0.5">
              {barRight}
              {dictation.enabled ? <DictationButton state={dictation.state} disabled={disabled || pending} onToggle={dictation.toggle} /> : null}
              {stopping ? (
                <button
                  type="button"
                  aria-label="Stop"
                  onClick={onStop}
                  className="grid size-9 place-items-center rounded-md bg-ink text-bg outline-offset-2 outline-clay hover:brightness-110 focus-visible:outline-2"
                >
                  <StopIcon />
                </button>
              ) : (
                <button
                  type="button"
                  aria-label={uploading ? FILES_WAIT_LABEL : sendLabel}
                  title={uploading ? FILES_WAIT_LABEL : undefined}
                  disabled={disabled || pending || busy || (text.trim() === "" && !allowEmpty && !hasPictures)}
                  onClick={() => void submit()}
                  className="grid size-9 place-items-center rounded-md border border-clay bg-clay text-on-clay outline-offset-2 outline-clay hover:brightness-105 focus-visible:outline-2 disabled:pointer-events-none disabled:opacity-50"
                >
                  <SendIcon />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
      {pictureNotice === null ? null : <NoticeLine notice={pictureNotice} onSend={() => void submit()} />}
      {fileHint !== null || waitingForFiles ? (
        <p role="status" className="px-1 text-xs text-muted">
          {waitingForFiles ? "Sending as soon as the pictures are uploaded." : fileHint}
        </p>
      ) : null}
      {dictation.enabled ? <DictationLine state={dictation.state} failure={dictation.failure} /> : null}
      {busy && hint !== null ? (
        <p role="status" className="px-1 text-xs text-muted">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
