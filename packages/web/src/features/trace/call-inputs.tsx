import { inputFormText, inputsHeading, type ChatMessage, type InputRow } from "@golem/view";
import { FileThumb } from "../chat/index.ts";

/** A picture or file the session holds, as a message names it. */
export type FileInfo = NonNullable<ChatMessage["files"]>[number];

/**
 * What the pictures and files of a model call became: for each one its small picture, its name, the
 * form the model got (the picture, a description, the text, a note) and the tokens that form added.
 */
export function CallInputs({ rows, files }: { rows: readonly InputRow[]; files: ReadonlyMap<string, FileInfo> }) {
  if (rows.length === 0) return null;
  return (
    <section aria-label="Pictures and files in this call" className="flex flex-col gap-2 border-b border-line px-4 py-3">
      <h3 className="text-meta text-muted">{inputsHeading(rows)}</h3>
      <ul className="flex flex-col gap-1.5">
        {rows.map((row, index) => {
          const info = files.get(row.file);
          return (
            <li key={`${row.file}:${index}`} className="flex items-center gap-2 text-meta">
              {info === undefined ? null : <FileThumb file={info} />}
              <span className="min-w-0 truncate text-ink">{row.name}</span>
              <span className="text-muted">{inputFormText(row.form, row.by, row.aged)}</span>
              <span className="ml-auto text-ink tabular-nums">{row.tokensText}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
