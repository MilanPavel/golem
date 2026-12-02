import { createContext, useContext, useEffect, useState } from "react";
import type { WorkflowProposeProgressEvent } from "../../../store/workflows.ts";

/** What the page gives the ask box so it can follow an ask and stop it. Without it (the gallery), an ask shows no progress and Stop only hides the sheet. */
export type AskLive = {
  /** Calls `listener` for each `workflow.propose.progress` notification. Returns the function that stops listening. */
  subscribe: (listener: (event: WorkflowProposeProgressEvent) => void) => () => void;
  /** Stops the model call of an ask (`workflow.propose.cancel`). */
  cancel: (askId: string) => void;
};

export const AskLiveContext = createContext<AskLive | null>(null);

export type AskStage = WorkflowProposeProgressEvent["stage"];

/** The stages in the order golem goes through them. */
export const STAGES: readonly AskStage[] = ["reading", "thinking", "writing", "checking"];

/** What is known of the ask that is working: the stage it is in, when each stage began (ms since the epoch) and the model's text so far. */
export type LiveAsk = { askId: string | null; stage: AskStage | null; marks: Partial<Record<AskStage, number>>; text: string };

export const NO_LIVE: LiveAsk = { askId: null, stage: null, marks: {}, text: "" };

/** Follows the ask `askId`: its stage, when each stage began, and the text so far. Notifications of other asks are ignored. */
export function useLiveAsk(askId: string | null, seed?: LiveAsk): LiveAsk {
  const live = useContext(AskLiveContext);
  const [state, setState] = useState<LiveAsk>(seed ?? NO_LIVE);
  useEffect(() => {
    if (askId === null || live === null) return;
    return live.subscribe((event) => {
      if (event.ask_id !== askId) return;
      setState((now) => {
        const same = now.askId === askId ? now : { ...NO_LIVE, askId };
        if (event.done === true) return same;
        const marks = same.marks[event.stage] === undefined ? { ...same.marks, [event.stage]: Date.now() } : same.marks;
        return { askId, stage: event.stage, marks, text: event.stage === "writing" ? (event.text ?? "") : same.text };
      });
    });
  }, [askId, live]);
  return askId !== null && state.askId === askId ? state : NO_LIVE;
}
