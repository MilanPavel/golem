import type { TraceMessage, TraceModelSpan } from "@golem/client";

import { CHARS_PER_TOKEN, formatTokens } from "./context.ts";

/** What one file became in a model call, as the daemon records it. */
export type CallInputLike = NonNullable<TraceModelSpan["inputs"]>[number];

/** One picture or file of a model call, ready to draw. `tokens` is null when the call did not record it. */
export type InputRow = {
  file: string;
  /** The file's name, or a plain word when no message of the session names it. */
  name: string;
  form: CallInputLike["form"] | null;
  by: string | null;
  tokens: number | null;
  /** `Picture. Sent as a picture.`, the line the context panel shows under the name. */
  detail: string;
  /** `1,180 tokens`, or an empty string when there is no count. */
  tokensText: string;
  /** True for an older picture the model could see, sent as words to fit the window. */
  aged: boolean;
};

const FALLBACK_NAME = "A picture or file";

/** The line under a file's name: what it is and what the model got. */
export function inputDetail(form: CallInputLike["form"] | null, by: string | null, aged = false): string {
  if (aged && form !== null && form !== "picture") {
    const words = form === "description" ? (by === null ? "its description" : `its description by ${by}`) : form === "text" ? (by === null ? "its words" : `the words found in it by ${by}`) : "a short note";
    return `Picture. An older picture, sent as ${words} to fit the window.`;
  }
  switch (form) {
    case "picture":
      return "Picture. Sent as a picture.";
    case "description":
      return by === null ? "Picture. Sent as a description." : `Picture. Sent as a description by ${by}.`;
    case "text":
      return by === null ? "File. Sent as text." : `Picture. Sent as the words found in it by ${by}.`;
    case "note":
      return "Picture. Sent as a note: the model cannot see it.";
    case null:
      return "Size estimated.";
  }
}

/** `1,180 tokens`, `1 token`. */
export function inputTokensText(tokens: number): string {
  return `${tokens.toLocaleString("en-US")} ${tokens === 1 ? "token" : "tokens"}`;
}

/** The short word the trace row shows after the name: `picture`, `description by gemma3:12b`, `text`, `note`. */
export function inputFormText(form: CallInputLike["form"] | null, by: string | null, aged = false): string {
  if (form === null) return "estimated";
  const word = (form === "description" || form === "text") && by !== null ? `${form} by ${by}` : form;
  return aged ? `${word}, old` : word;
}

/**
 * The pictures and files of one model call, in the order the call got them.
 *
 * With the call's own `inputs` each row has the form the model got and the tokens that form added.
 * Without them (a call that has not ended, or one from an older log) the files of the messages sent
 * are listed instead, with a share of each message's picture size, and no form.
 */
export function inputRows(
  inputs: readonly CallInputLike[] | null | undefined,
  messages: readonly Pick<TraceMessage, "files" | "picture_chars">[],
  names: ReadonlyMap<string, string>,
): InputRow[] {
  const nameOf = (id: string): string => names.get(id) ?? FALLBACK_NAME;
  if (inputs !== undefined && inputs !== null && inputs.length > 0) {
    return inputs.map((input) => {
      const by = input.by ?? null;
      return {
        file: input.file,
        name: nameOf(input.file),
        form: input.form,
        by,
        tokens: input.tokens,
        detail: inputDetail(input.form, by, input.aged === true),
        tokensText: inputTokensText(input.tokens),
        aged: input.aged === true,
      };
    });
  }
  return messages.flatMap((message) => {
    const files = message.files ?? [];
    if (files.length === 0) return [];
    const each = Math.round((message.picture_chars ?? 0) / files.length / CHARS_PER_TOKEN);
    return files.map((file) => ({
      file,
      name: nameOf(file),
      form: null,
      by: null,
      tokens: each > 0 ? each : null,
      detail: inputDetail(null, null),
      tokensText: each > 0 ? `about ${inputTokensText(each)}` : "",
      aged: false,
    }));
  });
}

/** The tokens the pictures and files of a call add, or null when none is listed or none has a count. */
export function inputsTotal(rows: readonly InputRow[]): number | null {
  const counted = rows.filter((row) => row.tokens !== null);
  return counted.length === 0 ? null : counted.reduce((sum, row) => sum + (row.tokens ?? 0), 0);
}

/** `3 pictures and files · 2.4K tokens`, the heading of the list. */
export function inputsHeading(rows: readonly InputRow[]): string {
  const total = inputsTotal(rows);
  const count = rows.length === 1 ? "1 picture or file" : `${rows.length} pictures and files`;
  return total === null ? count : `${count} · ${formatTokens(total)} tokens`;
}

/**
 * The words under a picture in the transcript: what the model got of it. `null` while no call has ended,
 * so the row shows the size instead. A model's name is its short ref as the daemon wrote it.
 */
export function fileCaption(form: { form: CallInputLike["form"]; by: string | null; model: string | null; aged?: boolean } | undefined): string | null {
  if (form === undefined) return null;
  if (form.aged === true) return "sent as words now";
  switch (form.form) {
    case "picture":
      return form.model === null ? "seen by the model" : `seen by ${form.model}`;
    case "description":
      return form.by === null ? "described by the reader" : `described by ${form.by}`;
    case "text":
      return form.by === null ? "read as text" : `words read by ${form.by}`;
    case "note":
      return form.model === null ? "the model could not read it" : `${form.model} could not read it`;
  }
}
