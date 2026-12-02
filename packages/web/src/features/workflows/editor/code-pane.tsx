import type { ReactNode } from "react";
import type { WorkflowEntryInfo, WorkflowOutlineStep } from "../../../store/workflows.ts";
import { CodeEditor } from "../../settings/config/code-editor.tsx";
import { stepStart } from "../text.ts";
import { kindWords, stepTone } from "./flow-pane.tsx";

type CodeEditorProps = Parameters<typeof CodeEditor>[0];

const TONES = { model: "clay", finish: "allow", fail: "deny", plain: "plain" } as const;

/**
 * The code editor of a workflow. A dot in the margin is where a step starts: clay for a model call, green for Finish,
 * red for Give up. With `names`, a narrow column at the right of the code says which step starts on which line; a click
 * on a name picks the step. (The names sit beside the text, not in rows between its lines, which would move the lines
 * the textarea and the highlighted copy under it share.)
 */
export function CodePane({
  workflow,
  readOnly,
  steps = [],
  names = false,
  onPickStep,
  ...editor
}: {
  workflow: WorkflowEntryInfo;
  readOnly: boolean;
  steps?: readonly WorkflowOutlineStep[];
  /** Shows each step's name and kind beside the line where it starts. */
  names?: boolean;
  onPickStep?: (step: WorkflowOutlineStep) => void;
} & Omit<CodeEditorProps, "label" | "language" | "readOnly" | "markKind" | "className" | "markTones" | "notes">) {
  const tones = new Map<number, (typeof TONES)[keyof typeof TONES]>();
  const notes: { line: number; text: string; label: string; onPick: () => void }[] = [];
  for (const step of steps) {
    const line = stepStart(step);
    if (line === null || tones.has(line)) continue;
    tones.set(line, TONES[stepTone(step)]);
    const kind = kindWords(step.kind, step.end);
    notes.push({ line, text: `${step.title} · ${kind}`, label: `Step ${step.title}, ${kind}, line ${line}. Show it in the flow and the code`, onPick: () => onPickStep?.(step) });
  }
  return <CodeEditor {...editor} label={`Code of ${workflow.name}`} language="python" readOnly={readOnly} markKind="step" markTones={tones} notes={names ? notes : undefined} className="lg:min-h-0" />;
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
