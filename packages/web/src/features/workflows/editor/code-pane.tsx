import type { WorkflowEntryInfo } from "../../../store/workflows.ts";
import { CodeEditor } from "../../settings/config/code-editor.tsx";

type CodeEditorProps = Parameters<typeof CodeEditor>[0];

/** The code editor of a workflow, and the sentence under it. */
export function CodePane({ workflow, readOnly, ...editor }: { workflow: WorkflowEntryInfo; readOnly: boolean } & Omit<CodeEditorProps, "label" | "language" | "readOnly" | "markKind" | "className">) {
  return (
    <div className="flex min-h-96 min-w-0 flex-1 flex-col gap-2 lg:min-h-0">
      <CodeEditor {...editor} label={`Code of ${workflow.name}`} language="python" readOnly={readOnly} markKind="step" className="lg:min-h-0" />
      <p className="text-meta text-faint">
        {readOnly
          ? workflow.state === "ok"
            ? "Read only. Edit the file in your own editor."
            : "Read only. The project is not trusted. Trust it in Settings to edit."
          : "A number in the margin is the step that starts on that line. Save writes the file; ⌘S does the same."}
      </p>
    </div>
  );
}
