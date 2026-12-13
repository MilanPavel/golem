import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import type { DraftFile } from "../../store/drafts.ts";
import type { FileOutlookResult } from "../../store/page.ts";
import { useNavigate, usePageActionsOrNull } from "../../store/page-context.tsx";
import { settingsPath } from "../../store/router.ts";
import type { CommandNotice } from "./notice-line.tsx";

/** A model ref or profile as the line names it: `ollama/qwen3:8b` reads `qwen3:8b`. */
export function modelShown(name: string): string {
  return name.slice(name.lastIndexOf("/") + 1);
}

export type NoticeHandlers = {
  /** "Use X for this turn": the next send runs on `model`. */
  useForTurn: (model: string) => void;
  /** "This turn runs on X" is taken back. */
  undoTurn: () => void;
  /** "Get a vision model": opens the page of models. */
  getModel: () => void;
};

/**
 * The line under the composer before a send, for the pictures of the draft: what the model of the next turn will get.
 * Null when it simply sees them (or when nothing is known yet). The four cases of the plan:
 * a model that cannot see with a reader to describe the picture, the same in a local-only folder, no model here that
 * can read pictures, and the one-turn model already chosen. A line informs; it never stops a send.
 */
export function pictureNotice(outlook: FileOutlookResult | null, turnModel: string | null, handlers: NoticeHandlers): CommandNotice | null {
  if (outlook === null) return null;
  const files = outlook.files ?? [];
  if (files.length === 0) return null;
  if (turnModel !== null) {
    return { text: `This turn runs on ${modelShown(turnModel)}, which can see pictures.`, actions: [{ label: "Undo", onClick: handlers.undoTurn }] };
  }
  if (files.every((file) => file.form === "picture")) return null;
  const many = files.length > 1;
  const it = many ? "them" : "it";
  const model = modelShown(outlook.model);
  const described = files.filter((file) => file.form === "description");
  const vision = outlook.vision ?? null;
  const use = vision === null ? [] : [{ label: `Use ${modelShown(vision)} for this turn`, onClick: () => handlers.useForTurn(vision) }];
  if (described.length > 0) {
    const reader = modelShown(described[0]?.by ?? outlook.reader ?? "a vision model");
    const first = files[0]?.name ?? "The picture";
    const text =
      outlook.local_only === true && outlook.folder != null
        ? `${outlook.folder} is local only. ${many ? "The pictures stay" : `${first} stays`} on this Mac. ${reader} will describe ${it}.`
        : `${model} can't see pictures. ${reader} will describe ${it} first.`;
    return { text, actions: use };
  }
  if (files.some((file) => file.form === "text")) {
    // The system's text recognition is not run to answer, so whether the picture has words is not known.
    return {
      text: `No model on this Mac can see pictures. The words in ${it} will be read; the rest is lost.`,
      actions: [{ label: "Get a vision model", onClick: handlers.getModel }, { label: "Send anyway" }],
    };
  }
  return {
    text: "No model on this Mac can read pictures.",
    actions: [{ label: "Get a vision model", onClick: handlers.getModel }, { label: "Send anyway" }],
  };
}

/** What a text file that goes as a note will get, as the daemon says it in `by`. */
const FILE_WHY: Record<string, string> = {
  pages: "is too long to send whole; the model will read it in pages",
  "not-text": "could not be read as text; the model will only be told it was sent",
  gone: "is no longer available",
};

/** The line for the text files of a draft that go as a note. Null when every one goes in the message as text. */
export function fileNotice(outlook: FileOutlookResult | null, pictureIds: ReadonlySet<string>): CommandNotice | null {
  const notes = (outlook?.files ?? []).filter((file) => !pictureIds.has(file.file_id) && file.form === "note");
  if (notes.length === 0) return null;
  return { text: notes.map((file) => `${file.name} ${FILE_WHY[file.by ?? ""] ?? "will go as a note"}.`).join(" ") };
}

/** The outlook of the draft's uploaded files, the line it makes, and the model chosen for the one turn. */
export function usePictureNotice(sessionId: string, files: readonly DraftFile[], cwd: string | null, model: string | null) {
  const actions = usePageActionsOrNull();
  const navigate = useNavigate();
  const ids = files.flatMap((file) => (file.status === "done" && file.fileId !== null ? [file.fileId] : []));
  const key = ids.join(",");
  const [chosen, setChosen] = useState<string | null>(null);
  const turn = useRef<string | null>(null);
  // The send reads the choice from the ref, so it sees it without waiting for a render.
  useEffect(() => {
    turn.current = chosen;
  }, [chosen]);
  const outlook = useQuery({
    queryKey: ["file-outlook", sessionId, key, cwd, model],
    queryFn: () => {
      if (actions === null) throw new Error("no page");
      return cwd === null ? actions.outlookFiles(sessionId, ids) : actions.outlookFiles(sessionId, ids, cwd);
    },
    enabled: actions !== null && ids.length > 0,
    retry: false,
  });
  /** The model the send runs on, once: it is forgotten as the message goes. Until then "Undo" takes it back. */
  const take = useCallback((): string | undefined => {
    const now = turn.current;
    if (now === null) return undefined;
    turn.current = null;
    setChosen(null);
    return now;
  }, []);
  const data = ids.length === 0 || outlook.data === undefined ? null : outlook.data;
  // A picture has a size in pixels; a text file does not. Only the pictures decide the vision line.
  const pictureIds = new Set(files.flatMap((file) => (file.dimensions !== null && file.fileId !== null ? [file.fileId] : [])));
  const pictures = data === null ? null : { ...data, files: (data.files ?? []).filter((file) => pictureIds.has(file.file_id)) };
  const aboutFiles = fileNotice(data, pictureIds);
  const aboutPictures = pictureNotice(pictures, chosen, {
    useForTurn: setChosen,
    undoTurn: () => setChosen(null),
    getModel: () => navigate(settingsPath("models")),
  });
  const notice = aboutPictures === null ? aboutFiles : aboutFiles === null ? aboutPictures : { ...aboutPictures, text: `${aboutPictures.text} ${aboutFiles.text}` };
  return { notice, take };
}
