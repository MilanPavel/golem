import { DATA_PRIVACY_NOTE, DATA_WAIT_NOTE, WHO_CHOICES, armRows, dataIntro, dataList, memoryWarning, questionLines, startPlan, whoNote, type DataWho } from "@golem/view";
import type { EvalDataQuestion, EvalDataSummary, EvalPlanArm } from "../../store/evals.ts";
import { useId, useState } from "react";
import { Button } from "../../ui/button.tsx";
import { cn } from "../../ui/cn.ts";
import { Code } from "../../ui/code.tsx";
import { ArmItem, HistoryRow } from "./measure-list.tsx";

export type MeasureKind = "helpers" | "data";

const SEGMENT = "px-2.5 py-0.5 text-xs outline-offset-2 outline-clay focus-visible:outline-2";

/** The switch at the top of the Measure tab, and what the last data measurement said. */
export function KindSwitch({ kind, onKind, last }: { kind: MeasureKind; onKind: (kind: MeasureKind) => void; last?: string | null }) {
  return (
    <div className="flex max-w-column flex-wrap items-center gap-3">
      <span role="group" aria-label="Kind of measurement" className="flex overflow-hidden rounded-md border border-line-strong">
        {(["helpers", "data"] as const).map((each) => (
          <button key={each} type="button" aria-pressed={kind === each} onClick={() => onKind(each)} className={cn(SEGMENT, kind === each ? "bg-surface font-medium text-ink" : "text-muted hover:bg-sunken")}>
            {each === "helpers" ? "Helpers" : "Data"}
          </button>
        ))}
      </span>
      {kind === "data" && last != null ? <span className="ml-auto text-xs text-faint">{last}</span> : null}
    </div>
  );
}

/** Who answers: the chat, the analyst helper, or both. */
export function WhoSwitch({ who, onWho }: { who: DataWho; onWho: (who: DataWho) => void }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted">Who answers</span>
        <span role="group" aria-label="Who answers" className="flex overflow-hidden rounded-md border border-line-strong">
          {WHO_CHOICES.map((choice) => (
            <button key={choice.value} type="button" aria-pressed={who === choice.value} onClick={() => onWho(choice.value)} className={cn(SEGMENT, who === choice.value ? "bg-surface font-medium text-ink" : "text-muted hover:bg-sunken")}>
              {choice.label}
            </button>
          ))}
        </span>
      </div>
      <p className="text-meta text-muted">{whoNote(who)}</p>
    </div>
  );
}

/** The questions of the set, to read before anything starts: category, question, what the answer is, and why it is there. */
export function QuestionsList({ questions, label, open = false }: { questions: readonly EvalDataQuestion[]; label: string; open?: boolean }) {
  const lines = questionLines(questions);
  return (
    <details open={open} className="rounded-md border border-line bg-bg px-3 py-2">
      <summary className="cursor-pointer text-sm text-ink outline-offset-2 outline-clay focus-visible:outline-2">{label}</summary>
      <ul aria-label="Questions" className="mt-2 flex flex-col gap-3">
        {lines.map((line) => (
          <li key={line.name} className="flex flex-col gap-0.5">
            <Code tone="muted" className="text-xs">{line.category}</Code>
            <span className="text-sm text-ink">&ldquo;{line.text}&rdquo;</span>
            <span className="text-meta text-muted">The answer is {line.expects}.</span>
            {line.why === "" ? null : <span className="text-meta text-muted">{line.why}</span>}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** The list of the Data side: a new measurement (arms, who answers, the questions), then the earlier ones. */
export function MeasureDataListView({
  arms,
  questions = [],
  questionsOpen = false,
  history,
  running,
  models = {},
  who,
  ticked: firstTicked = [],
  saved: firstSaved = false,
  error,
  busy = false,
  now,
  onModel,
  onWho,
  onStart,
  onCheck,
  onOpen,
}: {
  arms: readonly EvalPlanArm[];
  questions?: readonly EvalDataQuestion[];
  questionsOpen?: boolean;
  history: readonly EvalDataSummary[];
  running: string | null;
  models?: Readonly<Record<string, string>>;
  who: DataWho;
  ticked?: readonly string[];
  saved?: boolean;
  error: string | null;
  busy?: boolean;
  now?: Date;
  onModel?: (arm: string, model: string) => void;
  onWho: (who: DataWho) => void;
  onStart: (arms: string[], allowTight: boolean, ownRisk: boolean) => void;
  onCheck: () => void;
  onOpen: (id: string) => void;
}) {
  const rows = armRows(arms);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set(firstTicked));
  const [saved, setSaved] = useState(firstSaved);
  const chosen = new Set([...ticked].filter((name) => rows.find((row) => row.name === name)?.canTick === true));
  const plan = startPlan(rows, chosen, saved, running !== null);
  const lines = dataList(history, now);
  const current = lines.find((row) => row.running);
  const warning = memoryWarning(rows);
  const boxId = useId();
  return (
    <div className="flex max-w-column flex-col gap-4">
      <section aria-labelledby={`${boxId}-new`} className="flex flex-col gap-3 rounded-lg border border-line bg-surface px-4 py-3">
        <h3 id={`${boxId}-new`} className="text-sm font-medium text-ink">
          New measurement
        </h3>
        <p className="text-sm text-muted">{dataIntro(questions.length === 0 ? 30 : questions.length)}</p>
        {current === undefined ? null : (
          <p className="rounded-md bg-wait-soft px-3 py-2 text-sm text-wait" role="status">
            <b className="font-medium">A measurement is running: {current.note}.</b> One runs at a time.{" "}
            <button type="button" className="underline outline-offset-2 outline-clay focus-visible:outline-2" onClick={() => onOpen(current.id)}>
              Open it
            </button>
          </p>
        )}
        {warning === null ? null : (
          <p className="rounded-md bg-wait-soft px-3 py-2 text-sm text-wait" role="status">
            <b className="font-medium">Warning.</b> {warning}
          </p>
        )}
        {rows.length === 0 ? <p className="text-sm text-muted">There is nothing to measure yet.</p> : null}
        <ul aria-label="Arms of the measurement" className="flex flex-col">
          {rows.map((row) => (
            <ArmItem
              key={row.name}
              row={row}
              checked={chosen.has(row.name)}
              model={models[row.name]}
              onModel={(model) => onModel?.(row.name, model)}
              onTick={(on) => {
                setTicked((before) => {
                  const next = new Set(before);
                  if (on) next.add(row.name);
                  else next.delete(row.name);
                  return next;
                });
              }}
            />
          ))}
        </ul>
        <WhoSwitch who={who} onWho={onWho} />
        {questions.length === 0 ? null : <QuestionsList questions={questions} label={`See the ${questions.length} questions`} open={questionsOpen} />}
        {error === null ? null : (
          <p role="alert" className="text-sm text-deny">
            {error}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line pt-3">
          {plan.needsSaved ? (
            <label className="flex items-center gap-2 text-sm text-ink">
              <input type="checkbox" checked={saved} onChange={(event) => setSaved(event.target.checked)} className="accent-clay" />
              <span>{plan.confirm}</span>
            </label>
          ) : null}
          <Button size="sm" onClick={onCheck}>
            Check memory again
          </Button>
          <span className="flex-1 text-sm text-muted" data-measure-line="">
            {plan.line}
          </span>
          <Button kind="primary" disabled={!plan.canStart || busy} onClick={() => onStart(plan.arms, plan.allowTight, plan.ownRisk)}>
            Start
          </Button>
        </div>
        <p className="text-meta text-muted">{DATA_PRIVACY_NOTE}</p>
        <p className="text-meta text-muted">{DATA_WAIT_NOTE}</p>
      </section>
      <section aria-labelledby={`${boxId}-old`} className="flex flex-col gap-2 rounded-lg border border-line bg-surface px-4 py-3">
        <div>
          <h3 id={`${boxId}-old`} className="text-sm font-medium text-ink">
            Measurements
          </h3>
          <p className="text-meta text-muted">Kept on this Mac. Open one to see its table.</p>
        </div>
        {lines.length === 0 ? (
          <p className="text-sm text-muted">No measurements yet.</p>
        ) : (
          <ul aria-label="Measurements" className="flex flex-col">
            {lines.map((row) => (
              <HistoryRow key={row.id} row={row} onOpen={onOpen} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
