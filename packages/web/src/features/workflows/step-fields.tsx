import { useId, useState, type ReactNode } from "react";
import type { WorkflowOutlineStep, WorkflowStepArg } from "../../store/workflows.ts";
import { Code } from "../../ui/code.tsx";
import { cn } from "../../ui/cn.ts";
import { fieldClass } from "../../ui/input.tsx";
import { suggestedKey } from "./text.ts";

/** The old wish words (`golem.agents.model.WISHES`). They still work in a file that has them, and are no longer offered. */
export const WISHES = ["cheapest", "same", "stronger", "local", "budget", "frontier"] as const;

type FieldKind = "text" | "area" | "agent" | "model" | "money";
type FieldSpec = { label: string; arg: string; kind: FieldKind };

/** The fields of each kind of step: the argument each one writes. A code step has none. `key=` is the Saved row, `SavedRow`. */
export function fieldsOf(kind: string): readonly FieldSpec[] {
  if (kind === "agent") {
    return [
      { label: "Brief", arg: "brief", kind: "area" },
      { label: "Agent", arg: "type", kind: "agent" },
      { label: "Model", arg: "model", kind: "model" },
      { label: "Budget", arg: "budget", kind: "money" },
    ];
  }
  if (kind === "llm" || kind === "skill") return [{ label: "Model", arg: "model", kind: "model" }];
  return [];
}

export type StepFieldsProps = {
  step: WorkflowOutlineStep;
  /** Sets one argument; a null value takes it out of the call. Rejects with the reason it was refused. */
  onEdit: (name: string, value: string | null) => Promise<void>;
  /** The agent types to pick from. */
  agents?: readonly string[];
  /** The names of the models you have set up, as the chat's model picker shows them. */
  models?: readonly string[];
  /** Opens the agent file of a type. Without it, no link. */
  onOpenAgent?: (name: string) => void;
  /** Puts the caret on a line of the code, for a value the code computes. */
  onJump?: (line: number) => void;
  /** A field that was refused, to show its reason (the gallery and tests start here). */
  refused?: { name: string; message: string } | null;
};

function argOf(step: WorkflowOutlineStep, name: string): WorkflowStepArg | undefined {
  return (step.args ?? []).find((arg) => arg.name === name);
}

/** One row of an open step's facts: a quiet word, then what it says. The rows sit in a `dl` that has the two columns. */
export function Fact({ label, id, children }: { label: string; id?: string | null; children: ReactNode }) {
  return (
    <>
      <dt className="pt-1 text-meta text-faint">{id === undefined || id === null ? label : <label htmlFor={id}>{label}</label>}</dt>
      <dd className="col-span-3 m-0 flex min-w-0 flex-col gap-1 text-meta text-ink-soft wrap-anywhere">{children}</dd>
    </>
  );
}

const small = "px-2 py-1 text-meta";

/**
 * What a model field says under it: which model the step would use, and when that model is not set up here, so.
 * Setting a model adds `model="…"` to the call; the step then uses it whatever the workflow's model is.
 */
export function modelNote(step: WorkflowOutlineStep, arg: WorkflowStepArg | undefined, busy: boolean): string {
  if (busy) return "Writing…";
  const now = step.model_now ?? null;
  const where = arg === undefined ? "" : ` Written on line ${arg.line}.`;
  if (now === null) return `No model is chosen, and golem has no default model yet.${where}`;
  if (step.model_ready === false) return `${now} is not set up on this machine, so this step would stop.${where}`;
  return arg === undefined ? `Now ${now}. Choosing another writes model= on this step.` : `Now ${now}.${where}`;
}

function Control({ spec, step, value, id, busy, agents, models, onCommit }: { spec: FieldSpec; step: WorkflowOutlineStep; value: string | null; id: string; busy: boolean; agents: readonly string[]; models: readonly string[]; onCommit: (value: string | null) => void }) {
  const describedBy = `${id}-note`;
  if (spec.kind === "agent" || spec.kind === "model") {
    const options = spec.kind === "agent" ? agents : models;
    const extra = value !== null && !options.includes(value);
    return (
      <select
        id={id}
        aria-describedby={describedBy}
        className={cn(fieldClass, small)}
        value={value ?? ""}
        disabled={busy}
        onChange={(event) => {
          if (event.target.value !== "") onCommit(event.target.value);
          else if (spec.kind === "model") onCommit(null);
        }}
      >
        {spec.kind === "model" ? <option value="">The workflow&apos;s model</option> : value === null ? <option value="">Choose…</option> : null}
        {extra ? <option value={value}>{spec.kind === "model" && (WISHES as readonly string[]).includes(value) ? `${value} (old word)` : value}</option> : null}
        {options.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
    );
  }
  // Each field is written once, when you leave it or press Enter. A new value remounts it.
  const commit = (text: string) => {
    if (text !== (value ?? "")) onCommit(text);
  };
  const common = {
    id,
    "aria-describedby": describedBy,
    disabled: busy,
    defaultValue: value ?? "",
    placeholder: spec.kind === "money" ? "$0.50" : "not set",
    onBlur: (event: { currentTarget: { value: string } }) => commit(event.currentTarget.value),
  };
  const key = `${step.id}:${spec.arg}:${value ?? ""}`;
  if (spec.kind === "area") {
    return (
      <textarea
        key={key}
        rows={3}
        className={cn(fieldClass, small, "resize-y")}
        {...common}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) commit(event.currentTarget.value);
        }}
      />
    );
  }
  return (
    <input
      key={key}
      type="text"
      className={cn(fieldClass, small, spec.kind === "money" || spec.arg === "key" ? "field-literal" : undefined)}
      {...common}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit(event.currentTarget.value);
      }}
    />
  );
}

/**
 * `key=`, as a sentence: "Yes" when the step has a key, with what that means, or "No". A key written as text can be taken out and a
 * missing one added from here. A key the code computes, and a step that repeats (each round needs its own key), are set in the code.
 */
export function SavedRow({ step, onEdit, onJump, refused = null }: { step: WorkflowOutlineStep; onEdit?: (name: string, value: string | null) => Promise<void>; onJump?: (line: number) => void; refused?: { name: string; message: string } | null }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(refused !== null && refused.name === "key" ? refused.message : null);
  const arg = argOf(step, "key");
  const on = arg !== undefined || Boolean(step.key);
  const computed = arg !== undefined && !arg.literal;
  const repeats = !on && Boolean(step.for_each);

  async function set(value: string | null): Promise<void> {
    if (onEdit === undefined) return;
    setBusy(true);
    setError(null);
    try {
      await onEdit("key", value);
    } catch (reason) {
      setError(reason instanceof Error && reason.message !== "" ? reason.message : "The field was not changed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Fact label="Saved">
      {on ? (
        <>
          <p className="m-0 font-medium text-allow">Yes</p>
          <p className="m-0 text-muted">If the run stops and starts again, golem uses the saved answer and does not pay for this call a second time.</p>
          {computed && arg !== undefined ? (
            <p className="m-0 text-muted">
              {onJump === undefined ? (
                `Set in code, line ${arg.line}`
              ) : (
                <button type="button" onClick={() => onJump(arg.line)} className="text-clay-ink underline underline-offset-2 outline-offset-2 outline-clay focus-visible:outline-2">
                  Set in code, line {arg.line}
                </button>
              )}
            </p>
          ) : onEdit !== undefined && arg !== undefined ? (
            <button type="button" disabled={busy} onClick={() => void set(null)} className="self-start text-xs text-muted underline underline-offset-2 outline-offset-2 outline-clay hover:text-ink focus-visible:outline-2">
              {busy ? "Writing…" : `Stop saving it (takes key= out of line ${arg.line})`}
            </button>
          ) : null}
        </>
      ) : (
        <>
          <p className="m-0">No</p>
          {repeats ? (
            <p className="m-0 text-muted">This step repeats, so each round needs its own key. Write it in the code.</p>
          ) : onEdit === undefined ? null : (
            <button type="button" disabled={busy} onClick={() => void set(suggestedKey(step))} className="self-start text-xs text-clay-ink underline underline-offset-2 outline-offset-2 outline-clay focus-visible:outline-2">
              {busy ? "Writing…" : "Save this answer (adds key= to the call)"}
            </button>
          )}
        </>
      )}
      {error === null ? null : (
        <span role="alert" className="text-xs text-deny">
          {error}
        </span>
      )}
    </Fact>
  );
}

/**
 * The editable rows of an open step, in the facts list of `StepDetails`. Each one is one argument of the step's call: changing it writes exactly
 * that argument in the code, and nothing else. A value the code computes is shown as its source, "set in code".
 */
export function StepFields({ step, onEdit, agents = [], models = [], onOpenAgent, onJump, refused = null }: StepFieldsProps) {
  const base = useId();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ name: string; message: string } | null>(refused);
  const specs = fieldsOf(step.kind);

  async function commit(name: string, value: string | null): Promise<void> {
    setBusy(name);
    setError(null);
    try {
      await onEdit(name, value);
    } catch (reason) {
      setError({ name, message: reason instanceof Error && reason.message !== "" ? reason.message : "The field was not changed." });
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      {specs.map((spec) => {
        const arg = argOf(step, spec.arg);
        const id = `${base}-${spec.arg}`;
        const mine = error !== null && error.name === spec.arg ? error.message : null;
        const computed = arg !== undefined && !arg.literal;
        return (
          <Fact key={spec.arg} label={spec.label} id={computed ? null : id}>
            {computed ? (
              <>
                <Code tone="muted" className="block max-h-24 overflow-auto rounded-md border border-line bg-surface px-2 py-1 whitespace-pre-wrap">
                  {arg.source}
                </Code>
                <span id={`${id}-note`} className="flex items-baseline gap-1 text-xs text-faint">
                  <span>The code computes this, so it is set in code.</span>
                  {onJump === undefined ? null : (
                    <button type="button" onClick={() => onJump(arg.line)} aria-label={`Set ${spec.label.toLowerCase()} in code, line ${arg.line}`} className="shrink-0 text-ink underline underline-offset-2 outline-offset-2 outline-clay focus-visible:outline-2">
                      set in code ↗
                    </button>
                  )}
                </span>
              </>
            ) : (
              <>
                <Control spec={spec} step={step} id={id} value={arg === undefined ? null : (arg.value ?? arg.source)} busy={busy === spec.arg} agents={agents} models={models} onCommit={(value) => void commit(spec.arg, value)} />
                <span id={`${id}-note`} className={cn("text-xs wrap-anywhere", mine === null ? "text-muted" : "text-deny")} role={mine === null ? undefined : "alert"}>
                  {mine ?? (spec.kind === "model" ? modelNote(step, arg, busy === spec.arg) : arg === undefined ? "Not written in the code. Setting it adds it." : busy === spec.arg ? "Writing…" : `Writes line ${arg.line} of the code.`)}
                </span>
              </>
            )}
            {spec.kind === "agent" && onOpenAgent !== undefined && arg !== undefined && arg.literal && arg.value ? (
              <button type="button" onClick={() => onOpenAgent(arg.value ?? "")} className="self-start text-xs text-muted underline underline-offset-2 outline-offset-2 outline-clay hover:text-ink focus-visible:outline-2">
                {`agents/${arg.value}.md ↗`}
              </button>
            ) : null}
          </Fact>
        );
      })}
    </>
  );
}
