import type { EvalDataMeasurement, EvalPlanArm } from "../../store/evals.ts";
import { armLabel, armRows, armsText, dataLiveRows, dataProgressView, dataResult, dataStoppedView, resumePlan, wayLabel, whenText, type DataCell, type DataPanel, type DataRow, type DataWayView, type MeasureLive } from "@golem/view";
import { Fragment, useId, useState } from "react";
import { Badge } from "../../ui/badge.tsx";
import { Button } from "../../ui/button.tsx";
import { cn } from "../../ui/cn.ts";
import { Code } from "../../ui/code.tsx";

const CARD = "flex flex-col gap-3 rounded-lg border border-line bg-surface px-4 py-3";
const TH = "px-2 py-1 text-left text-meta font-medium text-muted";
const TD = "px-2 py-1 align-top text-sm text-ink";

const MARK_TONE: Record<DataCell["state"], string> = { right: "text-allow", wrong: "text-deny", running: "text-wait", pending: "text-faint", not_run: "text-faint" };
const MARK_WORD: Record<DataCell["state"], string> = { right: "right", wrong: "wrong", running: "running", pending: "waiting", not_run: "not asked" };

function Failure({ error }: { error: string | null }) {
  return error === null ? null : (
    <p role="alert" className="text-sm text-deny">
      {error}
    </p>
  );
}

function Tiles({ way, showWay }: { way: DataWayView; showWay: boolean }) {
  return (
    <div className="flex flex-col gap-1">
      {showWay ? <span className="text-meta text-muted">Answered by {way.label}</span> : null}
      <ul aria-label={showWay ? `Numbers, ${way.label}` : "Numbers"} className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {way.tiles.map((tile) => (
          <li key={tile.label} className="flex flex-col rounded-md border border-line bg-bg px-3 py-2">
            <span className="text-lg font-medium tabular-nums text-ink">{tile.value}</span>
            <span className="text-meta text-muted">{tile.label}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const COMPARE_BG = { bad: "bg-deny-soft text-deny", ok: "bg-allow-soft text-allow", dim: "bg-sunken text-muted" } as const;

function Compare({ way, showWay }: { way: DataWayView; showWay: boolean }) {
  const compare = way.compare;
  if (compare === null) return null;
  return (
    <p className={cn("rounded-md px-3 py-2 text-sm", COMPARE_BG[compare.tone])} role="status" data-compare={compare.tone}>
      <b className="font-medium">{compare.title}</b>
      {showWay ? ` (${way.label})` : ""} {compare.detail}
    </p>
  );
}

function Categories({ way, showWay }: { way: DataWayView; showWay: boolean }) {
  return (
    <ul aria-label={showWay ? `Categories, ${way.label}` : "Categories"} className="grid grid-cols-1 gap-x-8 gap-y-1.5 text-xs sm:grid-cols-2">
      {way.categories.map((category) => (
        <li key={category.name} className="flex items-center gap-2">
          <span className="w-32 shrink-0 text-ink">{category.name}</span>
          <span role="img" aria-label={`${category.right} of ${category.total} right`} className="h-1.5 flex-1 overflow-hidden rounded-full bg-line-strong">
            <span className={cn("block h-full", category.right === category.total ? "bg-allow" : "bg-clay")} style={{ width: `${Math.round(category.share * 100)}%` }} />
          </span>
          <span className="w-8 text-right tabular-nums text-muted">
            {category.right}/{category.total}
          </span>
        </li>
      ))}
    </ul>
  );
}

function RowDetail({ row, id }: { row: DataRow; id: string }) {
  const detail = row.detail;
  return (
    <div id={id} className="flex flex-col gap-2 py-1 text-sm">
      <p className="text-ink">
        <span className="text-meta text-muted">The question: </span>&ldquo;{detail.question}&rdquo;
      </p>
      <p className="text-ink">
        <span className="text-meta text-muted">Expected: </span>
        {detail.expected}
      </p>
      {detail.checkSql === "" ? null : (
        <div>
          <span className="text-meta text-muted">The check query:</span>
          <pre className="mt-0.5 max-h-40 overflow-auto whitespace-pre-wrap rounded-md border border-line bg-bg px-3 py-2 text-xs text-ink">{detail.checkSql}</pre>
        </div>
      )}
      {detail.ways.map((way) => (
        <div key={way.way} className="flex flex-col gap-1">
          <span className="text-meta text-muted">Answer from {way.label}:</span>
          {way.answer === null ? <p className="text-meta text-faint">No answer was kept for this run.</p> : <pre className="max-h-60 overflow-auto whitespace-pre-wrap rounded-md border border-line bg-bg px-3 py-2 text-xs text-ink">{way.answer}</pre>}
          {way.queries.length === 0 ? null : (
            <ol aria-label={`Queries, ${way.label}`} className="flex flex-col gap-1">
              {way.queries.map((query, at) => (
                <li key={`${query.sql}-${at}`} className="flex flex-col gap-0.5">
                  <Code tone="muted" className="whitespace-pre-wrap text-xs">{query.sql}</Code>
                  <span className={cn("text-meta", query.failed ? "text-deny" : "text-muted")}>{query.failed ? `Error: ${query.result}` : query.result}</span>
                </li>
              ))}
            </ol>
          )}
        </div>
      ))}
    </div>
  );
}

/** The table of questions: a mark, the question, what was expected, and what each way said. A row opens to its detail. */
function QuestionsTable({ panel, wayLabels, firstOpen }: { panel: DataPanel; wayLabels: readonly string[]; firstOpen: boolean }) {
  const many = wayLabels.length > 1;
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(firstOpen ? panel.rows.filter((row) => row.wrong).slice(0, 1).map((row) => row.key) : []));
  const base = useId();
  const toggle = (key: string): void => {
    setOpen((before) => {
      const next = new Set(before);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  const span = 2 + wayLabels.length * 3;
  return (
    <div className="overflow-x-auto">
      <table aria-label={`Questions, ${panel.title}`} className="w-full border-collapse">
        <thead>
          <tr className="border-b border-line">
            <th scope="col" className={TH}>
              Question
            </th>
            <th scope="col" className={TH}>
              Expected
            </th>
            {wayLabels.map((label) => (
              <Fragment key={label}>
                <th scope="col" className={TH}>
                  {many ? `Said by ${label}` : "Answer said"}
                </th>
                <th scope="col" className={cn(TH, "text-right")}>
                  Queries
                </th>
                <th scope="col" className={cn(TH, "text-right")}>
                  Time
                </th>
              </Fragment>
            ))}
          </tr>
        </thead>
        <tbody>
          {panel.rows.map((row) => {
            const shown = open.has(row.key);
            const id = `${base}-${row.key.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
            return (
              <Fragment key={row.key}>
                <tr className={cn("border-b border-line", row.wrong && "bg-deny-soft")}>
                  <td className={TD}>
                    <button type="button" aria-expanded={shown} aria-controls={shown ? id : undefined} onClick={() => toggle(row.key)} className="text-left outline-offset-2 outline-clay hover:underline focus-visible:outline-2">
                      <span aria-hidden="true" className="text-muted">
                        {shown ? "▾ " : "▸ "}
                      </span>
                      <span className="text-meta text-muted">{row.category} · </span>
                      {row.text}
                    </button>
                  </td>
                  <td className={cn(TD, "tabular-nums")}>{row.expected}</td>
                  {row.cells.map((cell) => (
                    <Fragment key={cell.way}>
                      <td className={TD}>
                        <span aria-hidden="true" className={cn("mr-1", MARK_TONE[cell.state])}>
                          {cell.mark}
                        </span>
                        <span className="sr-only">{MARK_WORD[cell.state]}: </span>
                        {cell.said}
                      </td>
                      <td className={cn(TD, "text-right tabular-nums")}>{cell.queries}</td>
                      <td className={cn(TD, "text-right tabular-nums")}>{cell.time}</td>
                    </Fragment>
                  ))}
                </tr>
                {shown ? (
                  <tr className="border-b border-line bg-sunken">
                    <td colSpan={span} className="px-2 py-1">
                      <RowDetail row={row} id={id} />
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function BackRow({ measurement, onBack, now }: { measurement: EvalDataMeasurement; onBack: () => void; now?: Date }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button kind="ghost" size="sm" onClick={onBack}>
        ‹ All measurements
      </Button>
      <span className="text-sm text-muted">
        {whenText(measurement.started_at, now ?? new Date())} · {armsText(measurement.arms)}
      </span>
    </div>
  );
}

function Running({ measurement, live, error, busy, onStop }: { measurement: EvalDataMeasurement; live: MeasureLive | null; error: string | null; busy: boolean; onStop: () => void }) {
  const view = dataProgressView(measurement, live);
  const percent = Math.round(view.share * 100);
  const rows = dataLiveRows(measurement).slice(-6);
  return (
    <div className={CARD}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <b className="text-sm font-medium text-ink">{view.title}</b>
        <span className="text-sm text-muted">{view.what}</span>
        <span className="flex-1" />
        <span className="text-sm text-muted">{view.time}</span>
        <Button kind="danger" size="sm" disabled={busy} onClick={onStop}>
          Stop
        </Button>
      </div>
      <div role="progressbar" aria-label="Progress of the measurement" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="h-1.5 w-full overflow-hidden rounded-full bg-line-strong">
        <div className="h-full rounded-full bg-clay" style={{ width: `${percent}%` }} />
      </div>
      {view.memory === null ? null : <p className="text-meta text-muted">Memory {view.memory}</p>}
      <Failure error={error} />
      {rows.length === 0 ? null : (
        <ul aria-label="Questions so far" className="flex flex-col gap-0.5 text-sm">
          {rows.map((row) => (
            <li key={row.key} className="flex items-center gap-2">
              <span aria-hidden="true" className={MARK_TONE[row.state]}>
                {row.mark}
              </span>
              <span className="sr-only">{MARK_WORD[row.state]}: </span>
              <span className="text-ink">{row.name}</span>
              <span className="text-meta text-muted">
                {wayLabel(row.way)} · {armLabel(row.arm)} · {row.text}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="text-meta text-muted">Going back, or leaving Settings, does not stop the run. It goes on in the golem service, and the Measure tab shows a dot until it ends.</p>
    </div>
  );
}

function Stopped({ measurement, plan, error, busy, onResume, onDelete }: { measurement: EvalDataMeasurement; plan: readonly EvalPlanArm[]; error: string | null; busy: boolean; onResume: (allowTight: boolean, ownRisk: boolean) => void; onDelete: () => void }) {
  const view = dataStoppedView(measurement);
  const [saved, setSaved] = useState(false);
  const left = new Set(measurement.runs.filter((run) => run.end === "not_run" || run.end === "pending").map((run) => run.arm));
  const again = resumePlan(armRows(plan.filter((arm) => left.has(arm.name))), saved);
  const ready = view.resume !== null && again.ready;
  return (
    <div className={CARD}>
      <p className="rounded-md bg-wait-soft px-3 py-2 text-sm text-wait" role="status">
        <b className="font-medium">{view.title}</b> {view.detail}
      </p>
      {again.warning === null ? null : (
        <p className="rounded-md bg-wait-soft px-3 py-2 text-sm text-wait" role="status">
          <b className="font-medium">Warning.</b> {again.warning}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {again.needsSaved ? (
          <label className="flex items-center gap-2 text-sm text-ink">
            <input type="checkbox" checked={saved} onChange={(event) => setSaved(event.target.checked)} className="accent-clay" />
            <span>{again.confirm}</span>
          </label>
        ) : null}
        <span className="flex-1" />
        <Button kind="danger" disabled={busy} onClick={onDelete}>
          Delete this measurement
        </Button>
        {view.resume === null ? null : (
          <Button kind="primary" disabled={!ready || busy} onClick={() => onResume(again.allowTight, again.ownRisk)}>
            {view.resume}
          </Button>
        )}
      </div>
      <Failure error={error} />
    </div>
  );
}

function Done({ measurement, error, busy, firstOpen, now, onPin, onClose, onDelete }: { measurement: EvalDataMeasurement; error: string | null; busy: boolean; firstOpen: boolean; now?: Date; onPin: (pinned: boolean) => void; onClose: () => void; onDelete: () => void }) {
  const result = dataResult(measurement, now);
  return (
    <div className={CARD}>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <b className="font-medium text-ink">{result.when}</b>
        <Badge>{result.who}</Badge>
        {result.pinned ? <Badge tone="clay">baseline</Badge> : null}
        <span className="ml-auto text-xs text-faint">{result.footer}</span>
      </div>
      {result.panels.map((panel) => (
        <div key={panel.arm} className="flex flex-col gap-3">
          <Badge className="self-start">{panel.title}</Badge>
          {panel.ways.map((way) => (
            <Fragment key={way.way}>
              <Tiles way={way} showWay={panel.ways.length > 1} />
              <Compare way={way} showWay={panel.ways.length > 1} />
              <Categories way={way} showWay={panel.ways.length > 1} />
            </Fragment>
          ))}
          <QuestionsTable panel={panel} wayLabels={panel.ways.map((way) => way.label)} firstOpen={firstOpen} />
        </div>
      ))}
      <Failure error={error} />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="flex-1 text-sm text-muted">Nothing to apply: this measurement is a report. Pin it and later ones compare with it.</span>
        <Button kind="danger" disabled={busy} onClick={onDelete}>
          Delete
        </Button>
        <Button disabled={busy} onClick={onClose}>
          Close
        </Button>
        <Button kind={result.pinned ? "secondary" : "primary"} disabled={busy} onClick={() => onPin(!result.pinned)}>
          {result.pinned ? "Unpin the baseline" : "Pin as baseline"}
        </Button>
      </div>
    </div>
  );
}

/** One data measurement, opened from the list: running, stopped or done. */
export function MeasureDataRunView({
  measurement,
  live,
  plan,
  error,
  busy = false,
  now,
  onBack,
  onStop,
  onResume,
  onPin,
  onDelete,
  firstOpen = false,
}: {
  measurement: EvalDataMeasurement | null;
  live: MeasureLive | null;
  plan: readonly EvalPlanArm[];
  error: string | null;
  busy?: boolean;
  now?: Date;
  onBack: () => void;
  onStop: () => void;
  onResume: (allowTight: boolean, ownRisk: boolean) => void;
  onPin: (pinned: boolean) => void;
  onDelete: () => void;
  /** The first wrong row shown open, for the gallery. */
  firstOpen?: boolean;
}) {
  const heading = useId();
  if (measurement === null) {
    return (
      <div className="flex max-w-column flex-col gap-3">
        <div>
          <Button kind="ghost" size="sm" onClick={onBack}>
            ‹ All measurements
          </Button>
        </div>
        {error === null ? <p className="text-sm text-muted">asking the daemon…</p> : <Failure error={error} />}
      </div>
    );
  }
  return (
    <section aria-labelledby={heading} className="flex max-w-column flex-col gap-3">
      <h3 id={heading} className="sr-only">
        Data measurement
      </h3>
      <BackRow measurement={measurement} onBack={onBack} now={now} />
      {measurement.state === "running" ? <Running measurement={measurement} live={live} error={error} busy={busy} onStop={onStop} /> : null}
      {measurement.state === "stopped" ? <Stopped measurement={measurement} plan={plan} error={error} busy={busy} onResume={onResume} onDelete={onDelete} /> : null}
      {measurement.state === "done" ? <Done measurement={measurement} error={error} busy={busy} firstOpen={firstOpen} now={now} onPin={onPin} onClose={onBack} onDelete={onDelete} /> : null}
    </section>
  );
}
