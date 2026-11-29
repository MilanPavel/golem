/**
 * The Inbox: everything the sessions wait for, with the words each item shows. Pure, so the web
 * and the terminal say the same thing. The input is typed by its shape, as the wire's session
 * summary has it, so this file does not depend on the generated types.
 */

import { reviewDraftText, reviewTitle } from "./workflow-run.ts";
import { helperCardOf, helperEstimateOf, type HelperEstimate, type HelperEstimateFields } from "./use-helpers.ts";

/** What a session waits for, as its summary carries it. */
export interface InboxPending extends HelperEstimateFields {
  /** `batch` is the card that confirms a batch of helpers ("Use helpers: Ask me first"). `review` is a workflow run waiting for an answer (`ask`, `preview`); `inboxItems` skips it, as it skips a kind it does not know; `reviewItemsOf` lists it. */
  kind: "approval" | "consent" | "batch" | "review";
  ask?: string | null;
  preview?: string | null;
  /** For a `review`: the run and the step key that `workflow.review.answer` names. */
  workflow_run_id?: string | null;
  key?: string | null;
  since: string;
  call_id?: string | null;
  name?: string | null;
  subject?: string | null;
  source?: string | null;
  added?: number | null;
  removed?: number | null;
  alternatives?: number | null;
  /** The helper that asks, for an item in a lead's `pending_items`. */
  helper?: { session_id: string; agent: string; label?: string | null; index: number } | null;
  /** How many helpers ask this same question; the item is listed once. */
  count?: number | null;
  /** For a helper's paid question: what goes to the paid model, and what does not. */
  sent?: readonly string[] | null;
  not_sent?: readonly string[] | null;
  /** For a helper's paid question: its brief, and the artifact that holds its diff. */
  brief?: string | null;
  diff_artifact_id?: string | null;
  /** For a `batch`: how many helpers it starts, and their agent type names. */
  helper_count?: number | null;
  agents?: readonly string[] | null;
}

/** The part of a session summary the Inbox reads. */
export interface InboxSession {
  session_id: string;
  title?: string | null;
  status: string;
  pending?: InboxPending | null;
  /** Everything the session waits for, a lead's helpers included. An older daemon leaves it out. */
  pending_items?: InboxPending[] | null;
  /** Set for a helper session: its lead's id. An older daemon leaves it out. */
  parent_session_id?: string | null;
}

/** The items of a summary: `pending_items` when the daemon sends it, else `[pending]`, else none. */
export function pendingItemsOf(session: Pick<InboxSession, "pending" | "pending_items">): InboxPending[] {
  if (session.pending_items !== undefined && session.pending_items !== null && session.pending_items.length > 0) {
    return session.pending_items;
  }
  return session.pending === undefined || session.pending === null ? [] : [session.pending];
}

/** One question that waits for the user. `age` is text only; ticking it live is the panel's job. */
export interface InboxItem {
  sessionId: string;
  sessionTitle: string;
  kind: "approval" | "consent" | "batch";
  /** The tool call to answer (the `delegate` call for a batch); null for a consent. */
  callId: string | null;
  headline: string;
  /** The rule that asked; null for a consent and a batch. */
  source: string | null;
  /** The time the question was asked, as the daemon wrote it. */
  since: string;
  age: string;
  added: number | null;
  removed: number | null;
  /** The helper that asks, for an item in a lead's list; null for the session's own item. */
  helper: InboxHelper | null;
  /** How many helpers ask this same question (1 for an item of one asker). */
  count: number;
  /** Where the answer goes: the helper's session for a helper's item, else `sessionId`. */
  answerSessionId: string;
  /** For a paid question: what goes to the paid model ("the brief"); empty when the daemon does not say. */
  sent: string[];
  /** For a paid question: what does not go ("this chat"). */
  notSent: string[];
  /** For a helper's paid question: its brief, to show behind "Show"; null when none. */
  brief: string | null;
  /** For a helper's paid question: the artifact that holds its diff; null when none. */
  diffArtifactId: string | null;
  /** For a batch: one agent type name per helper it starts; empty otherwise. */
  agents: string[];
  /** For a batch with an estimate (a paid model, above the amount you set); null otherwise. */
  estimate: HelperEstimate | null;
}

/** The helper behind an item, with the words that name it. */
export interface InboxHelper {
  sessionId: string;
  agent: string;
  label: string | null;
  index: number;
  /** `worker · upgrade httpx`, or just the agent when there is no label. */
  name: string;
}

/** One lead and what it and its helpers wait for. */
export interface InboxGroup {
  sessionId: string;
  sessionTitle: string;
  /** The items, oldest first. */
  items: InboxItem[];
  /** How many askers wait: an item counts once per helper that asks it. */
  waiting: number;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const SUBJECT_LIMIT = 80;
const UNTITLED = "Untitled";

/** How long ago: `now` under a minute, then `4m`, `2h`, `3d`. Empty when the time is unreadable. */
function ageText(since: string, now: number): string {
  const then = Date.parse(since);
  if (Number.isNaN(then)) {
    return "";
  }
  const age = now - then;
  if (age < MINUTE) return "now";
  if (age < HOUR) return `${Math.floor(age / MINUTE)}m`;
  if (age < DAY) return `${Math.floor(age / HOUR)}h`;
  return `${Math.floor(age / DAY)}d`;
}

/** The subject as one line, cut at 80 characters; `{}` and `[]` name nothing. */
function oneLine(subject: string | null | undefined): string {
  if (subject === null || subject === undefined) return "";
  const line = subject.replace(/\s+/g, " ").trim();
  const bare = line.replace(/\s/g, "");
  if (bare === "{}" || bare === "[]") return "";
  return line.length > SUBJECT_LIMIT ? `${line.slice(0, SUBJECT_LIMIT)}…` : line;
}

/** The last part of a path. */
function fileName(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  const name = trimmed.slice(trimmed.lastIndexOf("/") + 1);
  return name === "" ? path : name;
}

function headline(pending: InboxPending): string {
  if (pending.kind === "consent") {
    return "Use a paid model for this message?";
  }
  if (pending.kind === "batch") {
    return helperCardOf({ helperCount: pending.helper_count, agents: pending.agents, estimate: helperEstimateOf(pending) }).head;
  }
  const name = pending.name ?? "";
  const subject = oneLine(pending.subject);
  const added = pending.added ?? null;
  const removed = pending.removed ?? null;
  if (name === "edit_file" && subject !== "") {
    const counts = added !== null && removed !== null ? ` +${added} −${removed}` : "";
    return `Edit \`${fileName(subject)}\`${counts}`;
  }
  if (name === "write_file" && subject !== "") {
    return `Write \`${fileName(subject)}\`${added !== null ? ` +${added}` : ""}`;
  }
  if (name === "shell" && subject !== "") {
    return `Run \`${subject}\``;
  }
  const tool = name === "" ? "a tool" : `\`${name}\``;
  return subject === "" ? `Use ${tool}` : `Use ${tool} on \`${subject}\``;
}

function helperOf(pending: InboxPending): InboxHelper | null {
  const helper = pending.helper;
  if (helper === null || helper === undefined) return null;
  const label = helper.label?.trim() ? helper.label.trim() : null;
  return {
    sessionId: helper.session_id,
    agent: helper.agent,
    label,
    index: helper.index,
    name: label === null ? helper.agent : `${helper.agent} \u00b7 ${label}`,
  };
}

/** `2 helpers` for a count of 2 or more, else null. */
export function inboxHelperCountWords(count: number): string | null {
  return count >= 2 ? `${count} helpers` : null;
}

/** `5 helpers ask this` for a count of 2 or more, else null. */
export function inboxHelperAskWords(count: number): string | null {
  return count >= 2 ? `${count} helpers ask this` : null;
}

function compareItems(a: InboxItem, b: InboxItem): number {
  const ta = Date.parse(a.since);
  const tb = Date.parse(b.since);
  if (ta !== tb && !Number.isNaN(ta) && !Number.isNaN(tb)) return ta - tb;
  if (a.since !== b.since) return a.since < b.since ? -1 : 1;
  return a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0;
}

/**
 * The items that wait, oldest first by `since` (ties by session id), one for each pending item: a lead's own
 * and its helpers'. Closed sessions are left out, and so is a helper session whose lead is listed, because
 * the lead's `pending_items` already has its item.
 */
export function inboxItems(sessions: readonly InboxSession[], now: number): InboxItem[] {
  const ids = new Set(sessions.map((session) => session.session_id));
  const items: InboxItem[] = [];
  for (const session of sessions) {
    if (session.status === "closed") continue;
    const lead = session.parent_session_id;
    if (lead !== undefined && lead !== null && ids.has(lead)) continue;
    for (const pending of pendingItemsOf(session)) {
      if (pending.kind !== "approval" && pending.kind !== "consent" && pending.kind !== "batch") continue;
      const approval = pending.kind === "approval";
      const batch = pending.kind === "batch";
      const helper = helperOf(pending);
      items.push({
        sessionId: session.session_id,
        sessionTitle: session.title?.trim() ? session.title : UNTITLED,
        kind: pending.kind,
        callId: approval || batch ? (pending.call_id ?? null) : null,
        headline: headline(pending),
        source: approval ? (pending.source ?? null) : null,
        since: pending.since,
        age: ageText(pending.since, now),
        added: approval ? (pending.added ?? null) : null,
        removed: approval ? (pending.removed ?? null) : null,
        helper,
        count: Math.max(1, pending.count ?? 1),
        answerSessionId: helper === null ? session.session_id : helper.sessionId,
        sent: approval || batch ? [] : [...(pending.sent ?? [])],
        notSent: approval || batch ? [] : [...(pending.not_sent ?? [])],
        brief: approval || batch ? null : (pending.brief ?? null),
        diffArtifactId: approval || batch ? null : (pending.diff_artifact_id ?? null),
        agents: batch ? [...(pending.agents ?? [])] : [],
        estimate: batch ? helperEstimateOf(pending) : null,
      });
    }
  }
  return items.sort(compareItems);
}

/** The items of `inboxItems` by lead, the lead with the oldest item first. */
export function inboxGroups(sessions: readonly InboxSession[], now: number): InboxGroup[] {
  const groups = new Map<string, InboxGroup>();
  for (const item of inboxItems(sessions, now)) {
    const group = groups.get(item.sessionId);
    if (group === undefined) {
      groups.set(item.sessionId, { sessionId: item.sessionId, sessionTitle: item.sessionTitle, items: [item], waiting: item.count });
    } else {
      group.items.push(item);
      group.waiting += item.count;
    }
  }
  return [...groups.values()];
}

/**
 * How many askers need you, for the rail badge and "N need you": one for each item, and for a question
 * several helpers ask, one for each helper (the count). Each helper is a session that waits.
 */
export function inboxCount(items: readonly Pick<InboxItem, "count">[]): number {
  return items.reduce((sum, item) => sum + item.count, 0);
}

/** A workflow review that waits for an answer: what it asks, the start of its draft, and what answers it. */
export interface ReviewItem {
  /** The session that holds the review; null for a run that has no session yet (answered from the Inbox, opened on its run page). */
  sessionId: string | null;
  /** What the card is headed with: the session's title, or the run's. */
  title: string;
  workflowRunId: string;
  key: string;
  ask: string;
  /** The first characters of the draft (the item carries no more); empty when there is none. */
  preview: string;
  since: string;
  age: string;
}

/** The reviews that wait in a session's summary, oldest first. An item without its run id or key cannot be answered and is left out. */
export function reviewItemsOf(session: InboxSession, now: number): ReviewItem[] {
  if (session.status === "closed") return [];
  const items: ReviewItem[] = [];
  for (const pending of pendingItemsOf(session)) {
    if (pending.kind !== "review") continue;
    const runId = pending.workflow_run_id;
    const key = pending.key;
    if (runId === undefined || runId === null || key === undefined || key === null) continue;
    items.push({
      sessionId: session.session_id,
      title: session.title?.trim() ? session.title : UNTITLED,
      workflowRunId: runId,
      key,
      ask: oneLine(pending.ask) || "Review",
      preview: pending.preview ?? "",
      since: pending.since,
      age: ageText(pending.since, now),
    });
  }
  return items.sort((a, b) => (a.since < b.since ? -1 : a.since > b.since ? 1 : 0));
}

const RUN_PREVIEW = 200;

/** A workflow run as the Runs list has it: the part the Inbox reads. */
export interface InboxRun {
  workflow_run_id?: string | null;
  session_id?: string | null;
  status: string;
}

/** A run with the reviews `workflow.status` lists for it (those that wait, with their drafts). */
export interface InboxRunReviews {
  run: { workflow_run_id: string; name: string; title?: string | null; status: string; session_id?: string | null };
  reviews?: readonly { key: string; ask: string; draft?: unknown; created_at: string; answered?: boolean }[] | null;
}

/**
 * The ids of the runs that wait and have no session. A run that has one shows its reviews in the
 * session's `pending_items`, so only these need `workflow.status` to be read for the Inbox.
 */
export function sessionlessWaitingRunIds(runs: readonly InboxRun[]): string[] {
  const ids: string[] = [];
  for (const run of runs) {
    const id = run.workflow_run_id;
    if (run.status !== "waiting" || id === undefined || id === null || id === "") continue;
    if (run.session_id !== undefined && run.session_id !== null) continue;
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** The reviews that wait in the runs read with `workflow.status`, oldest first. A run that is not waiting, or that has a session, is left out. */
export function runReviewItemsOf(entries: readonly InboxRunReviews[], now: number): ReviewItem[] {
  const items: ReviewItem[] = [];
  for (const { run, reviews } of entries) {
    if (run.status !== "waiting" || (run.session_id !== undefined && run.session_id !== null)) continue;
    for (const review of reviews ?? []) {
      if (review.answered === true) continue;
      const draft = reviewDraftText(review.draft);
      items.push({
        sessionId: null,
        title: run.title?.trim() ? run.title : run.name,
        workflowRunId: run.workflow_run_id,
        key: review.key,
        ask: oneLine(reviewTitle(review)) || "Review",
        preview: draft.length > RUN_PREVIEW ? `${draft.slice(0, RUN_PREVIEW)}…` : draft,
        since: review.created_at,
        age: ageText(review.created_at, now),
      });
    }
  }
  return items.sort((a, b) => (a.since < b.since ? -1 : a.since > b.since ? 1 : 0));
}

/** The id of a review in the busy and error maps. */
export function reviewKey(item: Pick<ReviewItem, "workflowRunId" | "key">): string {
  return `${item.workflowRunId}:${item.key}`;
}

/**
 * Every review that waits for the Inbox, oldest first: the sessions' own and those of runs without a
 * session. A review shows once, whichever way it was found.
 */
export function inboxReviews(sessions: readonly InboxSession[], runs: readonly InboxRunReviews[], now: number): ReviewItem[] {
  const seen = new Set<string>();
  const items: ReviewItem[] = [];
  for (const item of [...sessions.flatMap((session) => reviewItemsOf(session, now)), ...runReviewItemsOf(runs, now)]) {
    const id = reviewKey(item);
    if (seen.has(id)) continue;
    seen.add(id);
    items.push(item);
  }
  return items.sort((a, b) => (a.since < b.since ? -1 : a.since > b.since ? 1 : 0));
}
