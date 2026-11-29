import { dataRunningId, lastDataLine, runningId } from "@golem/view";
import { useState } from "react";
import { Button } from "../../ui/button.tsx";
import { KindSwitch, MeasureDataListView, type MeasureKind } from "./measure-data-list.tsx";
import { MeasureDataRunView } from "./measure-data-run.tsx";
import type { MeasureData } from "./measure-data-state.ts";
import { MeasureListView } from "./measure-list.tsx";
import { MeasureRunView } from "./measure-run.tsx";
import type { Measure } from "./measure-state.ts";

/** The Measure tab: a switch between the helper measurement and the data measurement. */
export function MeasureTab({ measure, data }: { measure: Measure; data?: MeasureData }) {
  const [kind, setKind] = useState<MeasureKind>("helpers");
  if (data === undefined) return <HelpersTab measure={measure} />;
  const open = kind === "data" ? data.open !== null : measure.open !== null;
  return (
    <div className="flex flex-col gap-3">
      {open ? null : <KindSwitch kind={kind} onKind={setKind} last={lastDataLine(data.list ?? [])} />}
      {kind === "data" ? <DataTab data={data} /> : <HelpersTab measure={measure} />}
    </div>
  );
}

function DataTab({ data: d }: { data: MeasureData }) {
  if (d.open !== null) {
    return (
      <MeasureDataRunView
        measurement={d.measurement}
        live={d.live}
        plan={d.plan?.arms ?? []}
        error={d.error}
        busy={d.busy}
        onBack={d.toList}
        onStop={() => void d.stop(d.open ?? "")}
        onResume={(allowTight, ownRisk) => void d.resume(d.open ?? "", allowTight, ownRisk)}
        onPin={(pinned) => void d.pin(d.open ?? "", pinned)}
        onDelete={() => void d.remove(d.open ?? "")}
      />
    );
  }
  if (d.plan === null || d.list === null) {
    if (d.error === null) return <p className="text-body text-muted">asking the daemon…</p>;
    return (
      <div className="flex flex-col items-start gap-2">
        <p role="alert" className="text-sm text-deny">
          {d.error}
        </p>
        <Button size="sm" onClick={d.refresh}>
          Retry
        </Button>
      </div>
    );
  }
  return (
    <MeasureDataListView
      arms={d.plan.arms}
      questions={d.plan.questions ?? []}
      history={d.list}
      running={d.plan.running ?? dataRunningId(d.list)}
      models={d.models}
      who={d.who}
      error={d.error}
      busy={d.busy}
      onModel={d.chooseModel}
      onWho={d.chooseWho}
      onStart={(arms, allowTight, ownRisk) => void d.start(arms, allowTight, ownRisk)}
      onCheck={d.refresh}
      onOpen={d.openRun}
    />
  );
}

/** The helper measurement, from what `useMeasure` keeps: the list, or one measurement opened from it. */
function HelpersTab({ measure: m }: { measure: Measure }) {
  if (m.open !== null) {
    return (
      <MeasureRunView
        measurement={m.measurement}
        live={m.live}
        plan={m.plan?.arms ?? []}
        error={m.error}
        busy={m.busy}
        onBack={m.toList}
        onStop={() => void m.stop(m.open ?? "")}
        onResume={(allowTight, ownRisk) => void m.resume(m.open ?? "", allowTight, ownRisk)}
        onApply={() => void m.apply(m.open ?? "")}
        onDelete={() => void m.remove(m.open ?? "")}
      />
    );
  }
  if (m.plan === null || m.list === null) {
    if (m.error === null) return <p className="text-body text-muted">asking the daemon…</p>;
    return (
      <div className="flex flex-col items-start gap-2">
        <p role="alert" className="text-sm text-deny">
          {m.error}
        </p>
        <Button size="sm" onClick={m.refresh}>
          Retry
        </Button>
      </div>
    );
  }
  return (
    <MeasureListView
      arms={m.plan.arms}
      asks={m.plan.asks ?? []}
      history={m.list}
      running={m.plan.running ?? runningId(m.list)}
      models={m.models}
      error={m.error}
      busy={m.busy}
      onModel={m.chooseModel}
      onStart={(arms, allowTight, ownRisk) => void m.start(arms, allowTight, ownRisk)}
      onCheck={m.refresh}
      onOpen={m.openRun}
    />
  );
}
