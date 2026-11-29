import { useEffect, useId, useState } from "react";
import {
  SNAPSHOT_INTRO,
  SNAPSHOT_LIVE_NOTE,
  SNAPSHOT_OFFLINE_NOTE,
  SNAPSHOT_PRIVACY_NOTE,
  SNAPSHOT_READING,
  SNAPSHOT_REFRESH_CHOICES,
  snapshotDeleteQuestion,
  snapshotEstimate,
  snapshotLine,
  snapshotProgress,
  snapshotSummary,
  snapshotTableNote,
  type UrlRefresh,
} from "@golem/view";
import { cn } from "../../ui/cn.ts";
import { Button } from "../../ui/button.tsx";
import { Code } from "../../ui/code.tsx";
import { dataErrorText, type DataSnapshotPlanResult, type DataSource } from "../../store/data.ts";
import { SnapshotBar } from "./download-bar.tsx";

/** What the Snapshot section and the header line do. Each rejects with the daemon's reason. */
export type SnapshotActions = {
  /** The tables that could be copied, each with its estimate. */
  onPlan: () => Promise<DataSnapshotPlanResult>;
  /** Copies tables. `null` takes those of the last snapshot again. It returns at once; the bar moves with the list. */
  onTake: (tables: readonly string[] | null) => Promise<void>;
  /** Deletes the copies. The source reads the server again. */
  onDelete: () => Promise<void>;
  /** Switches what the source reads: the copies (true) or the server (false). */
  onSwitch: (on: boolean) => Promise<void>;
  /** Stops the copy that is running. What the source had stays. */
  onCancel: () => Promise<void>;
};

export type PlanState = { status: "loading" } | { status: "ready"; plan: DataSnapshotPlanResult } | { status: "error"; message: string };

/** Runs `work` and reports a refusal in words. */
function useAttempt(): { busy: boolean; error: string | null; attempt: (work: () => Promise<void>, fallback: string) => void } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return {
    busy,
    error,
    attempt(work, fallback) {
      setError(null);
      setBusy(true);
      work().then(
        () => setBusy(false),
        (failure: unknown) => {
          setError(dataErrorText(failure, fallback));
          setBusy(false);
        },
      );
    },
  };
}

/**
 * The line under the header of a source that reads a snapshot: how old it is, and a button for a newer one.
 * While one is taken it is a bar with Cancel. A failed take says so in deny and names the snapshot that is shown.
 */
export function SnapshotStatus({ source, actions }: { source: DataSource; actions?: SnapshotActions | undefined }) {
  const { busy, error, attempt } = useAttempt();
  if (source.kind !== "postgres" && source.kind !== "mysql") return null;
  const line = snapshotLine(source);
  const taking = source.snapshot?.taking_total !== null && source.snapshot?.taking_total !== undefined;
  const failed = source.snapshot?.error;
  if (line === null && !taking && (failed === null || failed === undefined)) return null;
  return (
    <div data-snapshot-status="" className="flex flex-col gap-1">
      {taking ? (
        <SnapshotBar source={source} {...(actions === undefined ? {} : { onCancel: () => attempt(actions.onCancel, "Could not stop the snapshot.") })} />
      ) : line === null ? null : (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-muted">
          <span>{line}</span>
          {actions === undefined ? null : (
            <Button size="sm" kind="secondary" disabled={busy} onClick={() => attempt(() => actions.onTake(null), "Could not start the snapshot.")}>
              <span aria-hidden="true">↻</span> Take again
            </Button>
          )}
        </p>
      )}
      {failed === null || failed === undefined || failed === "" ? null : (
        <p role="status" className="text-meta text-deny">
          {failed}
        </p>
      )}
      {error === null ? null : (
        <p role="alert" className="text-meta text-deny">
          {error}
        </p>
      )}
    </div>
  );
}

/** The tables to pick from, with what each takes and, for one that is too big, why it cannot be ticked. */
function Checklist({ plan, ticked, onToggle, disabled }: { plan: DataSnapshotPlanResult; ticked: ReadonlySet<string>; onToggle: (name: string) => void; disabled: boolean }) {
  const headingId = useId();
  if (plan.tables.length === 0) return <p className="text-sm text-muted">This database has no tables to copy.</p>;
  return (
    <fieldset aria-labelledby={headingId} className="flex flex-col gap-1.5 text-sm">
      <legend id={headingId} className="sr-only">
        Tables to copy
      </legend>
      {plan.tables.map((table) => (
        <label key={table.name} className={cn("flex items-baseline gap-2", table.fits ? "" : "text-muted")}>
          <input type="checkbox" checked={ticked.has(table.name)} disabled={disabled || !table.fits} onChange={() => onToggle(table.name)} />
          <Code>{table.name}</Code>
          <span className="text-faint">· {snapshotTableNote(table)}</span>
        </label>
      ))}
    </fieldset>
  );
}

/** Settings › Snapshot: pick tables, take the snapshot, and switch the source between Live and Snapshot. */
export function SnapshotSection({ source, actions, onRefreshSetting, initialPlan, initialConfirming = false }: { source: DataSource; actions: SnapshotActions; onRefreshSetting?: ((refresh: UrlRefresh) => Promise<void>) | undefined; initialPlan?: PlanState; initialConfirming?: boolean }) {
  const refreshId = useId();
  const [state, setState] = useState<PlanState>(initialPlan ?? { status: "loading" });
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => (initialPlan?.status === "ready" ? firstTicks(source, initialPlan.plan) : new Set()));
  const [confirming, setConfirming] = useState(initialConfirming);
  const { busy, error, attempt } = useAttempt();
  const known = source.snapshot;
  const taking = known?.taking_total !== null && known?.taking_total !== undefined;
  const has = known?.taken_at !== null && known?.taken_at !== undefined;
  const on = known?.on === true;

  useEffect(() => {
    if (initialPlan !== undefined) return;
    let current = true;
    actions.onPlan().then(
      (plan) => {
        if (!current) return;
        setState({ status: "ready", plan });
        setTicked(firstTicks(source, plan));
      },
      (failure: unknown) => {
        if (current) setState({ status: "error", message: dataErrorText(failure, "Could not read the tables.") });
      },
    );
    return () => {
      current = false;
    };
    // The plan is read once for a source, not on every change of the page.
  }, [source.name]); // eslint-disable-line react-hooks/exhaustive-deps

  function toggle(name: string): void {
    setTicked((now) => {
      const next = new Set(now);
      if (!next.delete(name)) next.add(name);
      return next;
    });
  }

  return (
    <section data-snapshot="" className="flex flex-col gap-3">
      <h2 className="text-meta font-medium text-faint">
        Snapshot
      </h2>
      <p className="text-sm text-muted">{SNAPSHOT_INTRO}</p>
      {state.status === "loading" ? <p className="text-sm text-muted">Looking at the tables.</p> : null}
      {state.status === "error" ? (
        <p role="alert" className="text-sm text-deny">
          {state.message}
          {has && on ? ` ${SNAPSHOT_OFFLINE_NOTE}` : ""}
        </p>
      ) : null}
      {state.status === "ready" ? (
        <>
          <Checklist plan={state.plan} ticked={ticked} onToggle={toggle} disabled={taking} />
          <div className="flex flex-wrap items-center gap-3">
            {taking ? (
              <span role="status" className="text-sm text-muted">
                Taking the snapshot · {snapshotProgress(source.snapshot)?.text}
              </span>
            ) : (
              <>
                <Button kind="primary" disabled={busy || ticked.size === 0} onClick={() => attempt(() => actions.onTake([...ticked]), "Could not start the snapshot.")}>
                  Take snapshot
                </Button>
                <span className="text-meta text-faint">{snapshotEstimate(state.plan.tables, ticked)}</span>
              </>
            )}
          </div>
        </>
      ) : null}
      {has ? (
        <div data-snapshot-reading="" className="flex flex-col gap-2 rounded-md bg-sunken p-3 text-sm">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <b className="font-medium">Reading</b>
            <div role="radiogroup" aria-label="Reading" className="flex overflow-hidden rounded-md border border-line-strong">
              {SNAPSHOT_READING.map((choice) => {
                const picked = (choice.value === "snapshot") === on;
                return (
                  <button
                    key={choice.value}
                    type="button"
                    role="radio"
                    aria-checked={picked}
                    disabled={busy}
                    onClick={() => (picked ? undefined : attempt(() => actions.onSwitch(choice.value === "snapshot"), "Could not switch what the source reads."))}
                    className={cn("px-2.5 py-0.5 outline-offset-2 outline-clay focus-visible:outline-2 disabled:opacity-60", picked ? "bg-surface text-ink" : "text-muted hover:text-ink")}
                  >
                    {choice.label}
                  </button>
                );
              })}
            </div>
            <span className="text-meta text-faint">{snapshotSummary(known)}</span>
          </div>
          {confirming ? (
            <div role="alertdialog" aria-label="Delete the snapshot" className="flex flex-wrap items-center gap-2">
              <span className="text-muted">{snapshotDeleteQuestion(source)}</span>
              <Button
                size="sm"
                kind="danger"
                disabled={busy}
                onClick={() => {
                  setConfirming(false);
                  attempt(actions.onDelete, "Could not delete the snapshot.");
                }}
              >
                Delete snapshot
              </Button>
              <Button size="sm" kind="ghost" onClick={() => setConfirming(false)}>
                Keep it
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" kind="secondary" disabled={busy || taking} onClick={() => attempt(() => actions.onTake(null), "Could not start the snapshot.")}>
                <span aria-hidden="true">↻</span> Take again
              </Button>
              <Button size="sm" kind="ghost" className="text-deny" disabled={busy || taking} onClick={() => setConfirming(true)}>
                Delete snapshot
              </Button>
            </div>
          )}
        </div>
      ) : null}
      {has && onRefreshSetting !== undefined ? (
        <div className="flex flex-col gap-1">
          <span id={refreshId} className="text-sm text-muted">
            Take it again
          </span>
          <div role="radiogroup" aria-labelledby={refreshId} className="flex flex-wrap gap-2">
            {SNAPSHOT_REFRESH_CHOICES.map((choice) => {
              const picked = (source.refresh ?? "manual") === choice.value;
              return (
                <button
                  key={choice.value}
                  type="button"
                  role="radio"
                  aria-checked={picked}
                  disabled={busy}
                  onClick={() => (picked ? undefined : attempt(() => onRefreshSetting(choice.value), "Could not change this."))}
                  className={cn(
                    "rounded-lg border px-3 py-1.5 text-left text-sm outline-offset-2 outline-clay focus-visible:outline-2 disabled:opacity-60",
                    picked ? "border-clay bg-clay-soft" : "border-line bg-surface hover:border-line-strong",
                  )}
                >
                  {choice.label}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
      {known?.error === null || known?.error === undefined || known.error === "" ? null : (
        <p role="status" className="text-meta text-deny">
          {known.error}
        </p>
      )}
      {error === null ? null : (
        <p role="alert" className="text-sm text-deny">
          {error}
        </p>
      )}
      <p className="text-meta text-muted">{SNAPSHOT_PRIVACY_NOTE}</p>
      <p className="text-meta text-muted">{SNAPSHOT_LIVE_NOTE}</p>
    </section>
  );
}

/** What is ticked when the section opens: the tables of the last snapshot, else every table that fits. */
function firstTicks(source: DataSource, plan: DataSnapshotPlanResult): ReadonlySet<string> {
  const before = new Set(source.snapshot?.tables ?? []);
  const fits = plan.tables.filter((table) => table.fits);
  const chosen = before.size > 0 ? fits.filter((table) => before.has(table.name)) : fits;
  return new Set(chosen.map((table) => table.name));
}
