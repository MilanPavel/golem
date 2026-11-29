import type { EvalDataMeasurement, EvalDataSummary, EvalsDataPlanResult } from "../../store/evals.ts";
import { dataRunningId, foldDataEval, foldLive, type DataWho, type MeasureLive } from "@golem/view";
import { useCallback, useEffect, useRef, useState } from "react";
import { actionErrorText } from "../../store/errors.ts";
import { usePageActions } from "../../store/page-context.tsx";

/** What the Data side of the Measure tab knows, and the things it can do. */
export type MeasureData = {
  plan: EvalsDataPlanResult | null;
  list: readonly EvalDataSummary[] | null;
  /** The id of the measurement that is open, or null for the list. */
  open: string | null;
  measurement: EvalDataMeasurement | null;
  live: MeasureLive | null;
  error: string | null;
  busy: boolean;
  /** True while a data measurement runs, from any client. */
  running: boolean;
  models: Readonly<Record<string, string>>;
  who: DataWho;
  refresh: () => void;
  chooseModel: (arm: string, model: string) => void;
  chooseWho: (who: DataWho) => void;
  start: (arms: string[], allowTight: boolean, ownRisk?: boolean) => Promise<void>;
  stop: (id: string) => Promise<void>;
  resume: (id: string, allowTight: boolean, ownRisk?: boolean) => Promise<void>;
  pin: (id: string, pinned: boolean) => Promise<void>;
  openRun: (id: string) => void;
  toList: () => void;
  remove: (id: string) => Promise<void>;
};

const LOST = "Could not reach golem.";

/** Settings › Agents › Measure › Data: reads `evals.data.plan` and `evals.data.list`, follows `eval.*`, and does what the buttons say. */
export function useMeasureData(): MeasureData {
  const { evals } = usePageActions();
  const [plan, setPlan] = useState<EvalsDataPlanResult | null>(null);
  const [list, setList] = useState<readonly EvalDataSummary[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [measurement, setMeasurement] = useState<EvalDataMeasurement | null>(null);
  const [live, setLive] = useState<MeasureLive | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [models, setModels] = useState<Readonly<Record<string, string>>>({});
  const [who, setWho] = useState<DataWho>("chat");
  const openRef = useRef<string | null>(null);
  const modelsRef = useRef(models);
  const whoRef = useRef(who);
  const alive = useRef(true);
  useEffect(() => {
    openRef.current = open;
    modelsRef.current = models;
    whoRef.current = who;
  }, [open, models, who]);

  const guard = useCallback(async (work: () => Promise<void>, fallback: string): Promise<void> => {
    try {
      await work();
      if (alive.current) setError(null);
    } catch (failure) {
      if (alive.current) setError(actionErrorText(failure, fallback));
    }
  }, []);

  const loadPlan = useCallback(async (): Promise<void> => {
    const chosen = modelsRef.current;
    const result = await evals.evalsDataPlan(undefined, Object.keys(chosen).length === 0 ? undefined : { ...chosen }, whoRef.current);
    if (alive.current) setPlan(result);
  }, [evals]);
  const loadList = useCallback(async (): Promise<void> => {
    const result = await evals.evalsDataList();
    if (alive.current) setList(result.measurements ?? []);
  }, [evals]);
  const loadOne = useCallback(
    async (id: string): Promise<void> => {
      const result = await evals.evalsDataGet(id);
      if (alive.current && openRef.current === id) setMeasurement(result.measurement);
    },
    [evals],
  );

  const refresh = useCallback(() => {
    void guard(async () => {
      await Promise.all([loadPlan(), loadList()]);
    }, LOST);
  }, [guard, loadPlan, loadList]);

  useEffect(() => {
    alive.current = true;
    Promise.all([loadPlan(), loadList()]).catch((failure: unknown) => {
      if (alive.current) setError(actionErrorText(failure, LOST));
    });
    const off = evals.onEval((update) => {
      setLive((now) => foldLive(now, update));
      const id = update.kind === "started" ? update.started.id : update.kind === "progress" ? update.progress.id : update.ended.id;
      if (openRef.current === id) {
        setMeasurement((now) => foldDataEval(now, update));
        // The scores and the comparison of a run that ended come from the daemon.
        const settled = update.kind !== "progress" || update.progress.state !== "running";
        if (settled) void guard(() => loadOne(id), LOST);
      }
      if (update.kind !== "progress") {
        void guard(async () => {
          await Promise.all([loadList(), loadPlan()]);
        }, LOST);
      }
    });
    return () => {
      alive.current = false;
      off();
    };
  }, [evals, guard, loadList, loadOne, loadPlan]);

  const openRun = useCallback(
    (id: string) => {
      setOpen(id);
      openRef.current = id;
      setMeasurement(null);
      void guard(() => loadOne(id), "Could not read this measurement.");
    },
    [guard, loadOne],
  );
  const toList = useCallback(() => {
    setOpen(null);
    openRef.current = null;
    setMeasurement(null);
    setError(null);
    refresh();
  }, [refresh]);

  const run = useCallback(
    async (work: () => Promise<void>, fallback: string): Promise<void> => {
      setBusy(true);
      try {
        await guard(work, fallback);
      } finally {
        if (alive.current) setBusy(false);
      }
    },
    [guard],
  );

  const chooseModel = useCallback(
    (arm: string, model: string) => {
      const next = { ...modelsRef.current, [arm]: model };
      modelsRef.current = next;
      setModels(next);
      void guard(loadPlan, LOST);
    },
    [guard, loadPlan],
  );
  const chooseWho = useCallback(
    (next: DataWho) => {
      whoRef.current = next;
      setWho(next);
      void guard(loadPlan, LOST);
    },
    [guard, loadPlan],
  );

  const running = dataRunningId(list ?? []) !== null || plan?.running != null;
  return {
    plan,
    list,
    open,
    measurement,
    live,
    error,
    busy,
    running,
    models,
    who,
    refresh,
    chooseModel,
    chooseWho,
    start: (arms, allowTight, ownRisk = false) =>
      run(async () => {
        const chosen = Object.fromEntries(Object.entries(modelsRef.current).filter(([arm]) => arms.includes(arm)));
        const [first, ...rest] = arms;
        if (first === undefined) throw new Error("Choose an arm first.");
        const { id } = await evals.evalsDataStart({ arms: [first, ...rest], who: whoRef.current, allow_tight: allowTight, ...(ownRisk ? { own_risk: true } : {}), ...(Object.keys(chosen).length === 0 ? {} : { models: chosen }) });
        openRun(id);
        await Promise.all([loadList(), loadPlan()]);
      }, "Could not start the measurement."),
    stop: (id) =>
      run(async () => {
        await evals.evalsStop(id);
      }, "Could not stop the measurement."),
    resume: (id, allowTight, ownRisk = false) =>
      run(async () => {
        await (ownRisk ? evals.evalsResume(id, allowTight, true) : evals.evalsResume(id, allowTight));
        await Promise.all([loadOne(id), loadList(), loadPlan()]);
      }, "Could not run the rest."),
    pin: (id, pinned) =>
      run(async () => {
        await evals.evalsDataPin(id, pinned);
        await Promise.all([loadOne(id), loadList()]);
      }, "Could not pin the measurement."),
    openRun,
    toList,
    remove: (id) =>
      run(async () => {
        await evals.evalsDelete(id);
        setOpen(null);
        openRef.current = null;
        setMeasurement(null);
        await Promise.all([loadList(), loadPlan()]);
      }, "Could not delete the measurement."),
  };
}
