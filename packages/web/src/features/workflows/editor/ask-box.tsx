import { Badge } from "../../../ui/badge.tsx";
import { Button } from "../../../ui/button.tsx";
import { Code } from "../../../ui/code.tsx";
import { Input } from "../../../ui/input.tsx";
import { cn } from "../../../ui/cn.ts";
import type { WorkflowOutlineStep, WorkflowProposeResult } from "../../../store/workflows.ts";
import { lineDiff, type StepChange } from "../text.ts";

/** The proposal as a line diff against the text in the editor: green lines are added, red are removed, long runs of unchanged lines fold. */
export function DiffView({ before, after, name }: { before: string; after: string; name: string }) {
  const { rows } = lineDiff(before, after);
  return (
    <div className="flex min-h-96 min-w-0 flex-1 flex-col gap-2 lg:min-h-0">
      <h2 className="text-meta font-medium text-faint">Diff, {name}</h2>
      <ol aria-label="Diff" className="min-h-0 flex-1 overflow-auto rounded-lg border border-line bg-surface py-1 text-code">
        {rows.map((row, at) => (
          <li key={at} className={cn("flex gap-2 whitespace-pre px-2", row.kind === "add" && "bg-allow-soft text-allow", row.kind === "del" && "bg-deny-soft text-deny", row.kind === "skip" && "text-faint")}>
            <span aria-hidden="true" className="w-8 shrink-0 text-right text-faint">
              {row.line ?? ""}
            </span>
            {row.kind === "skip" ? (
              <span>
                {row.skipped} unchanged {row.skipped === 1 ? "line" : "lines"}
              </span>
            ) : (
              <>
                <span aria-hidden="true" className="w-3 shrink-0">
                  {row.kind === "add" ? "+" : row.kind === "del" ? "−" : ""}
                </span>
                <span className="sr-only">{row.kind === "add" ? "Added: " : row.kind === "del" ? "Removed: " : ""}</span>
                <Code tone="inherit">{row.text}</Code>
              </>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}

/** Text with each "step N" turned into a button that selects that step, when the workflow has one. */
export function AnswerText({ text, steps, onPick }: { text: string; steps: readonly WorkflowOutlineStep[]; onPick: (step: WorkflowOutlineStep) => void }) {
  return (
    <p className="whitespace-pre-wrap text-sm leading-relaxed wrap-anywhere">
      {text.split(/(\bstep \d+\b)/i).map((part, at) => {
        const found = /^step (\d+)$/i.exec(part);
        const step = found === null ? undefined : steps[Number(found[1]) - 1];
        if (step === undefined) return part;
        return (
          <button key={at} type="button" onClick={() => onPick(step)} className="rounded-sm bg-clay-soft px-1 font-medium text-clay-ink underline-offset-2 outline-offset-2 outline-clay hover:underline focus-visible:outline-2">
            {part}
          </button>
        );
      })}
    </p>
  );
}

type ReplyProps = {
  asked: string | null;
  proposal: WorkflowProposeResult;
  /** An answer changes nothing: no Apply. */
  answerOnly: boolean;
  steps: readonly WorkflowOutlineStep[];
  changes: readonly { change: StepChange; title: string }[];
  summary: string;
  onPick: (step: WorkflowOutlineStep) => void;
  onApply: () => void;
  onSeeCode: () => void;
  onChange: () => void;
  onClose: () => void;
};

/** What golem said to the ask, just above the ask box: an answer (nothing is changed) or a change (not saved yet). */
export function AskReply({ asked, proposal, answerOnly, steps, changes, summary, onPick, onApply, onSeeCode, onChange, onClose }: ReplyProps) {
  return (
    <div role="group" aria-label={answerOnly ? "Answer" : "Proposal"} className={cn("flex shrink-0 flex-col rounded-lg border bg-bg", answerOnly ? "border-line" : "border-allow")}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-line px-3 py-2">
        {asked === null ? null : (
          <>
            <span className="text-meta text-faint">You asked</span>
            <span className="min-w-0 text-sm font-medium wrap-anywhere">{asked}</span>
          </>
        )}
        <Badge tone={answerOnly ? "neutral" : "wait"}>{answerOnly ? "Answer · nothing is changed" : "Change · not saved yet"}</Badge>
        <span className="min-w-0 flex-1" />
        <Button size="sm" aria-label="Close" onClick={onClose}>
          ✕
        </Button>
      </div>
      <div className="flex max-h-72 flex-col gap-2 overflow-y-auto px-3 py-2">
        {answerOnly ? (
          <>
            <AnswerText text={proposal.answer ?? proposal.note} steps={steps} onPick={onPick} />
            <p className="text-meta text-faint">Click a step to see it. Ask more below.</p>
          </>
        ) : (
          <>
            {changes.length === 0 ? null : (
              <ul aria-label="What changes" className="flex list-disc flex-col gap-1 pl-5 text-sm">
                {changes.map((one, at) => (
                  <li key={at}>
                    <span className={one.change === "new" ? "text-allow" : "text-clay-ink"}>{one.change === "new" ? "New" : "Changed"}</span> · <b>{one.title}</b>
                  </li>
                ))}
              </ul>
            )}
            {proposal.note === "" ? null : (
              <p className="text-sm wrap-anywhere">
                <b>golem:</b> {proposal.note}
              </p>
            )}
            <p className="text-meta text-faint">{summary}</p>
            <div className="flex flex-wrap gap-2">
              <Button kind="primary" size="sm" onClick={onApply}>
                Apply
              </Button>
              <Button size="sm" onClick={onSeeCode}>
                See the code change
              </Button>
              <Button size="sm" onClick={onChange}>
                Change it…
              </Button>
              <Button size="sm" onClick={onClose}>
                Discard
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** The ask box under the editor: chips, one line, and a button. With a proposal on the screen the same box refines it. */
export function AskBox({ value, onChange, onAsk, chips, refining, working, inputRef }: { value: string; onChange: (value: string) => void; onAsk: (sentence?: string) => void; chips: readonly string[]; refining: boolean; working: boolean; inputRef: React.RefObject<HTMLInputElement | null> }) {
  return (
    <form
      className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-bg p-2"
      onSubmit={(event) => {
        event.preventDefault();
        onAsk();
      }}
    >
      <span className="text-meta text-faint">{refining ? "refine" : "ask golem"} ⌘K</span>
      {refining
        ? null
        : chips.map((chip) => (
            <button key={chip} type="button" disabled={working} onClick={() => onAsk(chip)} className="rounded-full border border-line bg-surface px-2.5 py-1 text-meta text-muted outline-offset-2 outline-clay hover:text-ink focus-visible:outline-2">
              {chip}
            </button>
          ))}
      <Input ref={inputRef} aria-label={refining ? "One more sentence on the proposal" : "Ask golem to change this workflow"} placeholder={refining ? "One more sentence on top of this proposal" : "Ask a question, or say what to change"} value={value} disabled={working} onChange={(event) => onChange(event.target.value)} className="min-w-48 flex-1" />
      <Button kind="primary" size="sm" type="submit" disabled={working || value.trim() === ""}>
        {refining ? "Refine" : "Ask"}
      </Button>
    </form>
  );
}
