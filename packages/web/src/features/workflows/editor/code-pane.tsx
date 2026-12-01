import type { ReactNode } from "react";
import type { WorkflowEntryInfo } from "../../../store/workflows.ts";
import { CodeEditor } from "../../settings/config/code-editor.tsx";

type CodeEditorProps = Parameters<typeof CodeEditor>[0];

/** The code editor of a workflow. A dot in the margin is where a step starts. */
export function CodePane({ workflow, readOnly, ...editor }: { workflow: WorkflowEntryInfo; readOnly: boolean } & Omit<CodeEditorProps, "label" | "language" | "readOnly" | "markKind" | "className">) {
  return <CodeEditor {...editor} label={`Code of ${workflow.name}`} language="python" readOnly={readOnly} markKind="step" className="lg:min-h-0" />;
}

/** The line under the code: whether the checks pass, the language, the line the caret is on, and why the code cannot be edited when it cannot. */
export function CodeFoot({ status, line, readOnlyNote }: { status: ReactNode; line: number; readOnlyNote: string | null }) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 text-xs text-faint">
      <span role="status" className="flex items-center gap-2">
        {status}
      </span>
      <span>Python</span>
      <span>line {line}</span>
      <span className="min-w-0 flex-1" />
      {readOnlyNote === null ? null : <span>{readOnlyNote}</span>}
    </div>
  );
}
