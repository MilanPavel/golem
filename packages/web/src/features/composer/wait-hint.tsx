import { waitHint } from "@golem/view";
import { useConfig, useModelList, useSession } from "../../store/page-context.tsx";
import type { SessionView } from "../../store/session-store.ts";

/** The line above the composer. Empty text draws nothing. */
export function WaitHintView({ text, pulse = false }: { text: string; /** A quiet dot that pulses: something is starting. */ pulse?: boolean }) {
  if (text === "") return null;
  return (
    <p role={pulse ? "status" : undefined} className="flex items-center gap-1.5 px-1 text-meta text-muted">
      {pulse ? <span aria-hidden="true" className="size-1.5 shrink-0 animate-pulse rounded-full bg-clay" /> : null}
      {text}
    </p>
  );
}

const selectMode = ({ chat }: SessionView) => chat.route.mode;
const selectCwd = (view: SessionView) => view.cwd;
const selectModel = (view: SessionView) => view.model;
const selectUsed = (view: SessionView) => view.context.last?.used ?? null;

/**
 * When the session's local model will be slow to a first token, say so, and on `auto` name the budget
 * model that would not be. Only a local model reads the listing for it.
 */
export function WaitHint({ sessionId }: { sessionId: string }) {
  const model = useSession(sessionId, selectModel);
  const mode = useSession(sessionId, selectMode);
  const cwd = useSession(sessionId, selectCwd);
  const used = useSession(sessionId, selectUsed);
  const local = model?.provider === "ollama" && used !== null;
  const models = useModelList(local);
  const config = useConfig(cwd, sessionId, local);
  if (!local || models.data === undefined) return null;
  const session = models.data.models.find(
    (item) => item.ref === `${model.provider}/${model.name}` || (item.profiles ?? []).includes(model.profile),
  );
  return <WaitHintView text={waitHint({ mode, session, models: models.data.models, routing: config.data?.routing, inputTokens: used })} />;
}

/** Whether oMLX is installed but not running, from `model.list`'s setup: the next turn on an oMLX model starts it. */
export function omlxStarting(listing: { setup: { engines?: readonly { id: string; installed: boolean; running: boolean }[] | null } } | null | undefined): boolean {
  const engine = listing?.setup.engines?.find((item) => item.id === "omlx");
  return engine !== undefined && engine.installed && !engine.running;
}

/** "Starting oMLX…" while a turn on an oMLX model waits for the engine golem starts for it. */
export function EngineStartHint({ sessionId, busy }: { sessionId: string; busy: boolean }) {
  const model = useSession(sessionId, selectModel);
  const on = model?.provider === "omlx" && busy;
  const models = useModelList(on);
  if (!on || !omlxStarting(models.data)) return null;
  return <WaitHintView text="Starting oMLX…" pulse />;
}
