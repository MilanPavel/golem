import type { GolemClient, WorkflowStatusResult } from "@golem/client";
import { QueryClient } from "@tanstack/react-query";
import { CHANGES_REFETCH_MS } from "./changes.ts";
import { foldWorkflowNotice, liveStatusKey } from "./workflow-live.ts";

export type QueryWiringClient = Pick<
  GolemClient,
  "state" | "onState" | "onEvent" | "onSessionSummary" | "onSkillsChanged" | "onAgentsChanged" | "onMemoryChanged" | "onDevicesChanged" | "onRoutinesChanged" | "onWorkflowEvent" | "onDataChanged" | "onMcpStatus" | "onPull" | "onModelServer" | "onProvidersChanged"
>;

/** Answers stay fresh until a pushed event says otherwise. Keys are `[method, ...params]`. */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { staleTime: Infinity, refetchOnWindowFocus: false, retry: 1 },
    },
  });
}

/**
 * Pushed events mark the answers they change as stale, so an active query refetches and the rest
 * wait until they are used. Returns the unsubscribe.
 */
export function keepQueriesHonest(client: QueryWiringClient, queryClient: QueryClient): () => void {
  const stale = (...queryKey: unknown[]): void => {
    void queryClient.invalidateQueries({ queryKey });
  };
  // A burst of `file.changed` events for a session marks its three keys once.
  const waiting = new Map<string, ReturnType<typeof setTimeout>>();
  const staleChanges = (sessionId: string): void => {
    if (waiting.has(sessionId)) return;
    waiting.set(
      sessionId,
      setTimeout(() => {
        waiting.delete(sessionId);
        stale("changes.list", sessionId);
        stale("changes.diff", sessionId);
        stale("file.read", sessionId);
        stale("changes.commit_info", sessionId);
      }, CHANGES_REFETCH_MS),
    );
  };
  let wasConnected = client.state.status === "connected";
  const offs = [
    client.onSkillsChanged(() => {
      stale("skill.list");
    }),
    client.onAgentsChanged(() => {
      stale("agents.list");
    }),
    client.onMemoryChanged(() => {
      stale("memory.list");
    }),
    client.onDevicesChanged(() => {
      stale("device.list");
    }),
    client.onRoutinesChanged(() => {
      stale("routine.list");
      stale("inbox.list");
      stale("routine.get");
      // A firing starts or ends a run.
      stale("run.list");
    }),
    client.onWorkflowEvent((notice) => {
      // A workflow run starts, waits or ends: its row in Runs changes. A step or an output does not need the list again.
      if (notice.kind === "run" || notice.method === "workflow.step.waiting") stale("run.list");
      // A run that starts or ends changes what the past runs say.
      if (notice.kind === "run") stale("workflow.stats");
      // The open run view follows its steps, outputs and result as the events carry them, with no second read.
      const key = liveStatusKey(notice.params.workflow_run_id);
      const cached = queryClient.getQueryData<WorkflowStatusResult>(key);
      const folded = cached === undefined ? null : foldWorkflowNotice(cached, notice);
      if (folded === null) {
        // Nothing cached, or nothing that this notice is about: a view opened later reads the run itself.
        if (cached === undefined) stale("workflow.status", notice.params.workflow_run_id);
        return;
      }
      queryClient.setQueryData(key, folded.status);
      // A review's draft, or a result too large for an event, is read with `workflow.status`.
      if (folded.stale) stale("workflow.status", notice.params.workflow_run_id);
    }),
    client.onDataChanged((change) => {
      // The list changed, or one source did: what was read of it is stale.
      stale("data.list");
      if (change.source === undefined || change.source === null) {
        stale("data.describe");
        stale("data.notes.get");
      } else {
        stale("data.describe", change.source);
        stale("data.notes.get", change.source);
      }
    }),
    client.onMcpStatus(() => {
      stale("mcp.list");
      stale("mcp.tools");
    }),
    client.onPull((update) => {
      if (update.kind === "done") {
        stale("model.list");
        stale("setup.status");
      }
    }),
    client.onProvidersChanged(() => {
      // A key stored or removed in a terminal changes which models are on offer. The prefix covers the "all" key too.
      stale("model.list");
      stale("auth.list");
      stale("setup.status");
    }),
    client.onModelServer(() => {
      stale("model.list");
      stale("setup.status");
    }),
    client.onEvent((event) => {
      if (event.type === "approval.resolved") {
        stale("config.get");
      }
      if (event.type === "file.changed") {
        staleChanges(event.session_id);
      }
      if (event.type === "session.updated") {
        stale("session.inspect", event.session_id);
      }
    }),
    client.onSessionSummary((summary) => {
      stale("session.inspect", summary.session_id);
      // A headless session that starts waiting or finishes changes its row. A chat of yours is not a run.
      if (summary.origin !== undefined && summary.origin !== "user") stale("run.list");
    }),
    client.onState((state) => {
      if (state.status !== "connected") {
        return;
      }
      if (wasConnected) {
        void queryClient.invalidateQueries();
      }
      wasConnected = true;
    }),
  ];
  return () => {
    for (const off of offs) {
      off();
    }
    for (const timer of waiting.values()) {
      clearTimeout(timer);
    }
    waiting.clear();
  };
}
