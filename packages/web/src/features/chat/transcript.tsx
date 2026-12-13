import { ANSWERED_ELSEWHERE, BUILD_TEXT, turnFooterLine, canTryStronger, lastQuestion, NO_STRONGER_NOTICE, STRONGER_ACTION, strongerLabel, helperLine, isDelegate, openPlan, displayToolName, groupTurns, stepCount, stepMark, summarizeSteps, turnFooter, LIVE_OUTPUT_CHARS, thinkingLine, unreadCallNotice, writingLabel, REPLY_CUT_NOTE, type ChatMessage, type ChatState, type Detail, type HelperBatch, type IsLocal, isLocalFrom, type StepMark, type ToolBlock, type WritingBlock, noticesAfter, type ChatNotice, turnSources, type TurnSource, checksOf, checksSummary, turnRoutedNote, sessionModelOf, type SessionModelRef, rewoundLine, UNDO_WAIT } from "@golem/view";
import { createContext, Fragment, memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useConfig, useDataList, usePageActions, usePageActionsOrNull, usePulls, useSession, useSessionList, useModelList, useTurnCards } from "../../store/page-context.tsx";
import type { PageActions } from "../../store/page.ts";
import type { PullsSnapshot } from "../../store/pulls.ts";
import type { SessionModel } from "../../store/session-store.ts";
import { pullShare, shortName } from "../models/index.ts";
import { ApprovalChip } from "../approval/approval-chip.tsx";
import { Button } from "../../ui/button.tsx";
import { cn } from "../../ui/cn.ts";
import type { GolemState } from "../../ui/golem-state.ts";
import { PixelGolem } from "../../ui/pixel-golem.tsx";
import { useDetail } from "./detail.ts";
import { BatchCardView } from "./helper-card.tsx";
import { openHelper } from "./helper-open.ts";
import { LookAgainContext, MessageFiles, useLookAgain } from "./message-files.tsx";
import { hasCodeBlock, UserText } from "./user-code.tsx";
import { useFooter } from "./chat-choices.ts";
import { useThinkingMode } from "./thinking-shown.ts";
import { useTimesShown } from "./times-shown.ts";
import { formatClock, shouldStick, squeezeArgs } from "./format.ts";
import type { DiffMode } from "../diff/diff-mode.ts";
import { DiffModeSwitch } from "../diff/diff-mode-switch.tsx";
import { useDiffMode } from "../diff/diff-mode.ts";
import { DiffView } from "../diff/diff-view.tsx";
import { activeComposer } from "../composer/active-composer.ts";
import { ResultTable } from "../data/result-table.tsx";
import { ChecksStrip } from "./checks-strip.tsx";
import { EditCards, isEditCard } from "./edit-card.tsx";
import { isPlanCard, PlanCard, type PlanActions } from "./plan-card.tsx";
import { Markdown } from "./markdown-view.tsx";
import { TurnSources } from "./sources-list.tsx";
import { redoTargets, useUndo } from "../workbench/undo.tsx";
import { claudeOf, originWhen } from "../sessions/claude-session.ts";
import { SourceIcon } from "../../ui/source-icon.tsx";
import { type ClaudeNotice, parseUserText } from "./claude-notice.ts";
import { Code } from "../../ui/code.tsx";

function ToolResult({ tool }: { tool: ToolBlock }) {
  switch (tool.status) {
    case "done":
      if (tool.unsuccessful === true) {
        return (
          <span className="whitespace-nowrap text-deny">
            <span aria-hidden="true">✗ </span>
            {tool.summary ?? "failed"}
          </span>
        );
      }
      return (
        <span className="whitespace-nowrap text-allow">
          <span aria-hidden="true">✓ </span>
          {tool.summary ?? "done"}
        </span>
      );
    case "failed":
      if (tool.approval?.answer?.elsewhere === true) {
        return <span className="whitespace-nowrap text-muted">{ANSWERED_ELSEWHERE}</span>;
      }
      if (tool.approval?.answer?.decision === "deny") {
        return (
          <span className="whitespace-nowrap text-deny">
            <span aria-hidden="true">✗ </span>denied
          </span>
        );
      }
      return (
        <span className="max-w-xs truncate whitespace-nowrap text-deny" title={tool.error}>
          <span aria-hidden="true">✗ </span>
          {tool.error ?? "failed"}
        </span>
      );
    case "waiting":
      return <span className="whitespace-nowrap text-wait">waiting for you</span>;
    default:
      return <span className="whitespace-nowrap text-muted">running…</span>;
  }
}

const TABLET_TEXT = "max-h-80 overflow-auto whitespace-pre-wrap wrap-anywhere";

function Label({ children }: { children: string }) {
  return <p className="mb-1 text-faint">{children}</p>;
}

/** The question a turn answers, so a table in it can suggest a name for the query it saves. */
const QuestionContext = createContext<string | null>(null);

/** The table of a `data_query` call, paging through the daemon when the page has a connection. */
function LiveResultTable({ tool, table }: { tool: ToolBlock; table: NonNullable<ToolBlock["table"]> }) {
  const actions = usePageActionsOrNull();
  if (actions === null) return <ResultTable table={table} rowsWithheld={tool.rowsWithheld === true} />;
  return <ConnectedResultTable tool={tool} table={table} actions={actions} />;
}

function ConnectedResultTable({ tool, table, actions }: { tool: ToolBlock; table: NonNullable<ToolBlock["table"]>; actions: PageActions }) {
  const question = useContext(QuestionContext);
  const list = useDataList();
  const source = list.data?.status === "ready" ? list.data.data.sources.find((each) => each.name === table.source) : undefined;
  return (
    <ResultTable
      table={table}
      rowsWithheld={tool.rowsWithheld === true}
      onPage={actions.dataResultPage}
      onExport={actions.dataExportResult}
      onInstallExtension={actions.dataInstallExtension}
      {...(source === undefined ? {} : { save: { scope: source.scope, question, onSave: (params) => actions.dataSaveQuery({ ...params, ...(source.project === undefined || source.project === null ? {} : { project: source.project }) }) } })}
    />
  );
}

function ToolOutput({ tool, mode }: { tool: ToolBlock; mode: DiffMode }) {
  switch (tool.status) {
    case "running": {
      const output = tool.output ?? "";
      return (
        <section>
          <Label>output</Label>
          {output.length >= LIVE_OUTPUT_CHARS ? <p className="mb-1 text-faint">Earlier output is not shown.</p> : null}
          {output ? <pre className={TABLET_TEXT}>{output}</pre> : <p className="text-faint">no output yet</p>}
        </section>
      );
    }
    case "done":
      return (
        <section>
          <Label>output</Label>
          {tool.table ? (
            <LiveResultTable tool={tool} table={tool.table} />
          ) : tool.preview ? (
            tool.name === "git_diff" ? <DiffView diff={tool.preview} mode={mode} /> : <pre className={TABLET_TEXT}>{tool.preview}</pre>
          ) : (
            <p className="text-faint">no output</p>
          )}
          {tool.truncated ? <p className="mt-1 text-faint">The output was cut.</p> : null}
          {tool.artifactId ? <p className="mt-1 text-faint">The whole output is saved as artifact {tool.artifactId}.</p> : null}
        </section>
      );
    case "failed":
      return (
        <section>
          <Label>error</Label>
          <pre className={cn(TABLET_TEXT, "text-deny")}>{tool.error ?? "failed"}</pre>
        </section>
      );
    default:
      return null;
  }
}

/**
 * A `delegate` call as one line about its helper. Opened, it shows the helper's tool steps, indented
 * and drawn like any step, and then the helper's answer, which is the tool's result. In Quiet it is
 * only the line.
 */
function HelperLine({ tool, defaultOpen, quiet }: { tool: ToolBlock; defaultOpen: boolean; quiet: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = useId();
  const steps = tool.child?.toolSteps ?? [];
  const helpers = tool.child?.helpers ?? [];
  const shown = open && !quiet;
  return (
    <li data-tool-status={tool.status} data-helper className="tool-line">
      <button
        type="button"
        aria-expanded={quiet ? undefined : shown}
        aria-controls={quiet ? undefined : bodyId}
        disabled={quiet}
        className="tool-line-head outline-offset-2 outline-clay focus-visible:outline-2"
        onClick={() => {
          setOpen((value) => !value);
        }}
      >
        <span aria-hidden="true" className="tool-chevron text-faint">{quiet ? "" : "›"}</span>
        <span className="font-medium text-ink">{displayToolName(tool.name)}</span>
        <span className="truncate" title={helperLine(tool)}>{helperLine(tool)}</span>
      </button>
      {helpers.length === 0 ? null : (
        <div data-helper-open className="flex flex-wrap gap-x-3 pl-5 text-xs">
          {helpers.map((ref) => (
            <button
              key={ref.id}
              type="button"
              className="cursor-pointer text-clay-ink underline underline-offset-2 outline-offset-2 outline-clay focus-visible:outline-2"
              onClick={() => {
                openHelper({ callId: tool.callId, helperId: ref.id });
              }}
            >
              {helpers.length === 1 ? "Open helper" : `Open ${ref.label === "" ? ref.agent : ref.label}`}
            </button>
          ))}
        </div>
      )}
      {shown ? (
        <div id={bodyId} className="tool-tablet">
          {steps.length > 0 ? (
            <ul aria-label="Helper steps" className="mb-2 flex list-none flex-col gap-0.5 border-l border-line py-0.5 pl-3">
              {steps.map((step) => (
                <ToolLine key={step.callId} tool={step} defaultOpen={defaultOpen} />
              ))}
            </ul>
          ) : null}
          <ToolOutput tool={tool} mode="unified" />
        </div>
      ) : null}
    </li>
  );
}

/** One tool call as a line that opens into its tablet: the arguments and the output. The answered approval is a chip after the row. */
export function ToolLine({ tool, defaultOpen = false, pending = false, detail = "normal" }: { tool: ToolBlock; defaultOpen?: boolean; pending?: boolean; detail?: Detail }) {
  return isDelegate(tool) ? (
    <HelperLine tool={tool} defaultOpen={defaultOpen} quiet={detail === "quiet"} />
  ) : (
    <StepLine tool={tool} defaultOpen={defaultOpen} pending={pending} />
  );
}

function StepLine({ tool, defaultOpen, pending }: { tool: ToolBlock; defaultOpen: boolean; pending: boolean }) {
  const args = squeezeArgs(tool.args);
  const [open, setOpen] = useState(defaultOpen);
  const tabletId = useId();
  const [diffMode, setDiffMode] = useDiffMode();
  return (
    <li data-tool-status={tool.status} className="tool-line">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={tabletId}
        className="tool-line-head outline-offset-2 outline-clay focus-visible:outline-2"
        onClick={() => {
          setOpen((value) => !value);
        }}
      >
        <span aria-hidden="true" className="tool-chevron text-faint">›</span>
        <span className="font-medium text-ink">{displayToolName(tool.name)}</span>
        <span className="truncate" title={args}>{args}</span>
        <ToolResult tool={tool} />
      </button>
      {tool.approval && !pending ? <ApprovalChip tool={tool} /> : null}
      {open ? (
        <div id={tabletId} className="tool-tablet">
          {tool.diff ? (
            <section>
              <div className="mb-1 flex items-center justify-between gap-2">
                <p className="text-faint">change</p>
                <DiffModeSwitch mode={diffMode} onChange={setDiffMode} />
              </div>
              <DiffView diff={tool.diff} mode={diffMode} />
            </section>
          ) : null}
          <section>
            <Label>arguments</Label>
            <pre className={TABLET_TEXT}>{JSON.stringify(tool.args, null, 2)}</pre>
          </section>
          <ToolOutput tool={tool} mode={diffMode} />
        </div>
      ) : null}
    </li>
  );
}

/** The line above an answer that came after thinking. It opens into the thinking text. */
export function ThinkingLine({ message, defaultOpen = false, shown }: { message: ChatMessage; defaultOpen?: boolean; shown?: boolean }) {
  const line = thinkingLine(message);
  const mode = useThinkingMode();
  const [chosen, setChosen] = useState<boolean | null>(null);
  const textId = useId();
  if (line === null || !(shown ?? mode !== "hidden")) return null;
  // Open shows the text under the line without a click; a click on the line still folds it.
  const open = chosen ?? (defaultOpen || mode === "open");
  return (
    <div
      // eslint-disable-next-line golem/no-font-mono -- a terminal-like stream of thinking
      className="tool-line font-mono text-xs leading-snug"
      data-thinking
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={textId}
        className="tool-line-head outline-offset-2 outline-clay focus-visible:outline-2"
        onClick={() => {
          setChosen(!open);
        }}
      >
        <span aria-hidden="true" className="tool-chevron text-faint">›</span>
        <span>{line}</span>
      </button>
      {open ? (
        <div id={textId} role="region" aria-label="Thinking" className="tool-tablet">
          <pre className={cn(TABLET_TEXT, "text-muted")}>{message.thinking}</pre>
        </div>
      ) : null}
    </div>
  );
}

function golemState(steps: readonly ChatMessage[]): GolemState {
  if (steps.some((step) => step.tools?.some((tool) => tool.status === "waiting"))) return "waiting";
  return steps.some((step) => step.streaming) ? "thinking" : "idle";
}

export const UserMessage = memo(function UserMessage({ message }: { message: ChatMessage }) {
  const shown = useTimesShown();
  const time = shown ? formatClock(message.at) : "";
  const { notices, text } = parseUserText(message.text);
  const tasks = notices.filter((notice) => notice.kind === "task");
  const commands = notices.filter((notice) => notice.kind === "command");
  const hasFiles = message.files !== undefined;
  // A message of only pictures has no empty bubble under them.
  const wide = hasCodeBlock(text);
  const bubble = text !== "" || message.skill !== undefined || (notices.length === 0 && !hasFiles);
  return (
    <>
      {/* A background task finishing is the system talking, so it reads like golem's own notices. */}
      {tasks.map((notice, index) => (
        <TaskNoticeLine key={index} notice={notice} />
      ))}
      {!bubble && commands.length === 0 && !hasFiles ? null : (
        <article aria-label="You" className={cn("flex min-w-0 flex-col items-end gap-1 self-end", wide ? "w-full max-w-3xl" : "max-w-xl")}>
          {commands.map((notice, index) => (
            <Code key={index} tone="muted" className="rounded-full bg-slip px-2.5 py-0.5">
              {notice.command}
            </Code>
          ))}
          {message.files === undefined ? null : <MessageFiles files={message.files} forms={message.fileForms} />}
          {!bubble ? null : (
            <div className="min-w-0 max-w-full rounded-lg rounded-br-xs bg-slip px-3.5 py-2.5 text-chat wrap-anywhere whitespace-pre-wrap">
              {message.skill ? (
                <span className="mb-1 block">
                  <span className="inline-block rounded-full bg-clay-soft px-2 py-0.5 text-meta text-clay-ink">
                    {message.skill.name}
                  </span>
                </span>
              ) : null}
              <UserText text={text} />
            </div>
          )}
          {time ? <time dateTime={message.at} className="text-meta text-muted">{time}</time> : null}
        </article>
      )}
    </>
  );
});

/** A Claude Code background task that finished, as one quiet line with its status dot. */
function TaskNoticeLine({ notice }: { notice: Extract<ClaudeNotice, { kind: "task" }> }) {
  const failed = /fail|error|kill/i.test(notice.status);
  const done = /complete|success|done/i.test(notice.status);
  return (
    <p role="note" data-notice="task" title={notice.status} className="flex items-start gap-2 text-xs text-muted">
      <span
        aria-hidden="true"
        className={cn("mt-1.25 size-1.5 shrink-0 rounded-full", failed ? "bg-deny" : done ? "bg-allow" : "bg-faint")}
      />
      <span className="min-w-0 text-pretty">{notice.summary}</span>
    </p>
  );
}

/** The tools whose results are web pages. */
const WEB_TOOLS: ReadonlySet<string> = new Set(["web_search", "web_fetch"]);

type Answering = {
  /** Overrides the `/thinking` choice, for the gallery. */
  thinkingShown?: boolean;
};

const GolemStep = memo(function GolemStep({ message, thinkingShown, sources }: { message: ChatMessage; sources?: readonly TurnSource[] } & Answering) {
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      <ThinkingLine message={message} shown={thinkingShown} />
      {message.text ? (
        <div className="prose">
          <Markdown text={message.text} streaming={message.streaming} sources={sources} />
        </div>
      ) : null}
      {message.streaming ? <span aria-hidden="true" data-cursor className="transcript-cursor" /> : null}
      {message.interrupted ? <p className="text-meta text-muted">stopped</p> : null}
      {message.cut === true ? <p className="text-sm text-muted">{REPLY_CUT_NOTE}</p> : null}
    </div>
  );
});

const MARK_CLASS: Record<StepMark, string> = {
  allow: "bg-allow",
  deny: "bg-deny",
  wait: "rotate-45 rounded-xs bg-wait",
  run: "bg-muted",
};

/**
 * The file the model is still writing, where its tool line will appear. The seconds count from the
 * first `tool.writing` of the call: the row mounts then and goes when `tool.requested` clears it.
 */
export function WritingRow({ writing }: { writing: WritingBlock }) {
  const [started] = useState(() => Date.now());
  const [now, setNow] = useState(started);
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, []);
  return (
    <p aria-live="off" data-writing className="flex items-center gap-2 text-meta leading-snug text-muted">
      <span aria-hidden="true" className="block size-1.5 shrink-0 animate-pulse rounded-full bg-wait motion-reduce:animate-none" />
      <span className="truncate">{writingLabel(writing, (now - started) / 1000)}</span>
    </p>
  );
}

/**
 * The tools of a whole turn as one line under the answer: a dot each and a summary. It opens into
 * the steps. A tool that waits for you keeps it open, and Verbose opens it with every row expanded. A tool
 * that had an approval shows how it ended as a chip; the one still waiting is asked in the dock instead.
 */
export function ActivityLine({ tools, detail, streaming = false, pendingId = null }: { tools: readonly ToolBlock[]; detail: Detail; streaming?: boolean; pendingId?: string | null }) {
  const [chosen, setChosen] = useState<boolean | null>(null);
  const listId = useId();
  if (tools.length === 0) return null;
  // Outside Quiet a finished edit is a card above the line, not a row in it.
  const rows = detail === "quiet" ? tools : tools.filter((tool) => !isEditCard(tool));
  const verbose = detail === "verbose";
  const waiting = tools.some((tool) => tool.status === "waiting");
  const open = waiting || (chosen ?? verbose);
  const running = streaming ? tools.filter((tool) => tool.status === "running").at(-1) : undefined;
  const text =
    detail === "quiet"
      ? stepCount(tools.length)
      : running !== undefined
        ? `${displayToolName(running.name)} running…`
        : summarizeSteps(tools);
  return (
    <div className="flex min-w-0 flex-col gap-1" data-activity>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        className="group -ml-1.5 inline-flex cursor-pointer items-center gap-2 self-start rounded-md px-1.5 py-0.5 text-xs text-muted outline-offset-2 outline-clay hover:bg-sunken hover:text-ink focus-visible:outline-2"
        onClick={() => {
          setChosen(!open);
        }}
      >
        <span aria-hidden="true" className="text-faint transition-transform group-aria-expanded:rotate-90 motion-reduce:transition-none">›</span>
        <span aria-hidden="true" className="inline-flex items-center gap-1">
          {tools.map((tool) => (
            <span key={tool.callId} data-mark={stepMark(tool)} className={cn("block size-1.5 rounded-full", MARK_CLASS[stepMark(tool)])} />
          ))}
        </span>
        <span>{text}</span>
      </button>
      {open && rows.length > 0 ? (
        <ul
          id={listId}
          aria-label="Tool calls"
          // eslint-disable-next-line golem/no-font-mono -- tool calls are a terminal-like stream
          className="flex list-none flex-col gap-0.5 border-l border-line py-0.5 pl-3 font-mono text-xs leading-snug"
        >
          {rows.map((tool) => (
            <ToolLine key={`${tool.callId}:${verbose}`} tool={tool} defaultOpen={verbose} pending={tool.callId === pendingId} detail={detail} />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** What golem did to keep the context small, as one muted line. The glyph is not the only signal: the words are. */
export function NoticeLine({ notice }: { notice: ChatNotice }) {
  return (
    <p role="note" data-notice={notice.action} className="flex items-center gap-2 text-xs text-muted">
      <span aria-hidden="true" className="text-faint">
        ⊖
      </span>
      <span>{notice.text}</span>
    </p>
  );
}

function TurnUndoLink({ disabled, onClick, children }: { disabled: boolean; onClick: () => void; children: string }) {
  return (
    <button
      type="button"
      disabled={disabled}
      title={disabled ? UNDO_WAIT : undefined}
      onClick={onClick}
      className="flex-none rounded-sm px-1 text-xs text-clay-ink underline outline-offset-2 outline-clay hover:text-ink focus-visible:outline-2 disabled:cursor-not-allowed disabled:no-underline disabled:opacity-50"
    >
      {children}
    </button>
  );
}

/** What a turn needs to offer undo: which runs changed files and were taken back, and the actions. */
export type TurnUndo = {
  /** By run id: the turns that changed files, with their file count and whether they were taken back. */
  turns: Readonly<Record<string, { files: number; reverted: boolean }>>;
  /** The run of the newest turn that changed files. Only it offers "Undo this turn". */
  latest: string | null;
  /** A run is active: nothing can be undone until it ends. */
  disabled: boolean;
  onUndo: (runId: string) => void;
  onRedo: (runId: string) => void;
};

/** The action at the end of the last answer's footer: send the question again one tier up. */
export type StrongerAction = { title: string; onClick: () => void };

/** One run: one golem, each model step in order, one activity line for all their tools, and one footer once the run is done. */
export function GolemTurn({
  steps,
  latest = true,
  pendingId = null,
  thinkingShown,
  detail: detailOverride,
  plan,
  checks = null,
  notices = [],
  routedNote = "",
  undo,
  stronger,
  batches,
  isLocal,
}: { batches?: ChatState["batches"]; isLocal?: IsLocal; steps: readonly ChatMessage[]; /** Only the newest turn's golem shows a live state; older ones rest. */ latest?: boolean; pendingId?: string | null; thinkingShown?: boolean; detail?: Detail; plan?: PlanActions; checks?: ReturnType<typeof checksSummary> | null; notices?: readonly ChatNotice[]; routedNote?: string; undo?: TurnUndo; stronger?: StrongerAction }) {
  const chosenDetail = useDetail();
  const detail = detailOverride ?? chosenDetail;
  const footerChoice = useFooter();
  const footer = turnFooter(steps);
  const allTools = steps.flatMap((step) => step.tools ?? []);
  const runId = [...steps].reverse().find((step) => step.runId !== undefined)?.runId;
  const turnUndo = undo === undefined || runId === undefined ? undefined : undo.turns[runId];
  const reverted = turnUndo?.reverted === true;
  const planCards = allTools.filter(isPlanCard);
  // A `delegate` call whose log has `helper.*` events is a card in the transcript, at the place of the call, not a row in the steps.
  const batchOf = (tool: ToolBlock): HelperBatch | undefined => (isDelegate(tool) ? batches?.[tool.callId] : undefined);
  const tools = allTools.filter((tool) => !isPlanCard(tool) && batchOf(tool) === undefined);
  // Links become source chips only in a turn that searched or fetched: elsewhere a link is a plain link.
  const sources: TurnSource[] | undefined = tools.some((tool) => WEB_TOOLS.has(tool.name)) ? turnSources(tools) : undefined;
  const sourcesBar =
    footer !== null && sources !== undefined && sources.length > 0 ? <TurnSources sources={sources} answer={steps.map((step) => step.text).join("\n\n")} /> : null;
  const foot = footer
    ? turnFooterLine(footer, footerChoice, { detail, routedNote })
    : [];
  return (
    <article aria-label="golem" className="flex min-w-0 flex-col gap-2.5">
      <PixelGolem state={latest ? golemState(steps) : "idle"} size="sm" />
      {steps.map((message) => (
        <Fragment key={message.id}>
          <GolemStep message={message} thinkingShown={thinkingShown} sources={sources} />
          {(message.tools ?? []).map((tool) => {
            const batch = batchOf(tool);
            return batch === undefined ? null : (
              <BatchCardView key={tool.callId} callId={tool.callId} batch={batch} refs={tool.child?.helpers ?? []} detail={detail} {...(isLocal === undefined ? {} : { isLocal })} />
            );
          })}
          {noticesAfter(notices, message.id, detail === "quiet").map((notice) => (
            <NoticeLine key={notice.id} notice={notice} />
          ))}
        </Fragment>
      ))}
      {planCards.map((tool) => (
        <PlanCard key={tool.callId} tool={tool} plan={plan} />
      ))}
      {detail === "quiet" ? null : reverted ? (
        <div data-reverted="true" className="opacity-60">
          <EditCards tools={tools.filter(isEditCard)} />
        </div>
      ) : (
        <EditCards tools={tools.filter(isEditCard)} />
      )}
      {undo !== undefined && runId !== undefined && turnUndo !== undefined && !reverted && undo.latest === runId ? (
        <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
          <div className="min-w-0 flex-1">
            <ActivityLine tools={tools} detail={detail} streaming={steps.some((step) => step.streaming)} pendingId={pendingId} />
          </div>
          {sourcesBar}
          <TurnUndoLink disabled={undo.disabled} onClick={() => undo.onUndo(runId)}>
            Undo this turn
          </TurnUndoLink>
        </div>
      ) : sourcesBar === null ? (
        <ActivityLine tools={tools} detail={detail} streaming={steps.some((step) => step.streaming)} pendingId={pendingId} />
      ) : (
        <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
          <div className="min-w-0 flex-1">
            <ActivityLine tools={tools} detail={detail} streaming={steps.some((step) => step.streaming)} pendingId={pendingId} />
          </div>
          {sourcesBar}
        </div>
      )}
      {undo !== undefined && runId !== undefined && turnUndo !== undefined && reverted ? (
        <p data-rewound className="flex flex-wrap items-center gap-x-1 text-meta text-muted">
          <span>{rewoundLine(turnUndo.files)}</span>
          <span aria-hidden="true">·</span>
          <TurnUndoLink disabled={undo.disabled} onClick={() => undo.onRedo(runId)}>
            Redo
          </TurnUndoLink>
        </p>
      ) : null}
      {steps.map((step) => (step.writing == null ? null : <WritingRow key={step.id} writing={step.writing} />))}
      {checks === null ? null : <ChecksStrip {...checks} />}
      {foot.length > 0 || stronger !== undefined ? (
        <p className="text-meta text-faint">
          {foot.join(" · ")}
          {stronger === undefined ? null : (
            <>
              {foot.length > 0 ? " · " : ""}
              <button type="button" title={stronger.title} onClick={stronger.onClick} className="text-clay-ink hover:underline">
                {STRONGER_ACTION}
              </button>
            </>
          )}
        </p>
      ) : null}
    </article>
  );
}

/** What the transcript draws of the chat. `approval` names the call whose approval waits in the dock. */
export type TranscriptChat = Pick<ChatState, "messages" | "error" | "notice"> & Partial<Pick<ChatState, "approval" | "unreadCall" | "plan" | "checks" | "busy" | "runId" | "notices" | "route" | "batches">>;

/** How a turn's checks went, or null when its run ran none. It is being fixed while that run goes on. */
function turnChecks(chat: TranscriptChat, steps: readonly ChatMessage[]): ReturnType<typeof checksSummary> | null {
  if (chat.checks === undefined) return null;
  const runId = [...steps].reverse().find((step) => step.runId !== undefined)?.runId;
  const turn = checksOf(chat.checks, runId);
  return turn === null ? null : checksSummary(turn, chat.busy === true && chat.runId === runId);
}

/** The text of the user turn right before turn `index`, or null when the turn does not follow one. */
function questionBefore(turns: ReturnType<typeof groupTurns>, index: number): string | null {
  const before = turns[index - 1];
  return before?.kind === "user" ? before.message.text : null;
}

/** The messages and the closing error or notice. Pure: the page's stores are not read here. */
export function TranscriptMessages({ chat, thinkingShown, detail, waiting = null, plan, session = null, undo, stronger, isLocal }: { isLocal?: IsLocal; session?: SessionModelRef | null; chat: TranscriptChat; thinkingShown?: boolean; detail?: Detail; waiting?: string | null; plan?: Omit<PlanActions, "open">; undo?: TurnUndo; stronger?: StrongerAction }) {
  const pendingId = chat.approval?.callId ?? null;
  const planActions: PlanActions | undefined =
    plan === undefined || chat.plan === undefined ? undefined : { ...plan, open: openPlan(chat.plan)?.callId ?? null };
  const chosenDetail = useDetail();
  const quiet = (detail ?? chosenDetail) === "quiet";
  const notices = chat.notices ?? [];
  const notice = chat.notice ?? (chat.unreadCall === true ? unreadCallNotice("web") : null);
  if (chat.messages.length === 0 && !chat.error && !notice) {
    return <p className="text-sm text-faint">No messages yet.</p>;
  }
  return (
    <>
      {noticesAfter(notices, null, quiet).map((item) => (
        <NoticeLine key={item.id} notice={item} />
      ))}
      {groupTurns(chat.messages).map((turn, index, turns) =>
        turn.kind === "user" ? (
          <Fragment key={turn.id}>
            <UserMessage message={turn.message} />
            {noticesAfter(notices, turn.id, quiet).map((item) => (
              <NoticeLine key={item.id} notice={item} />
            ))}
          </Fragment>
        ) : (
          <QuestionContext.Provider key={turn.id} value={questionBefore(turns, index)}>
          <GolemTurn
            steps={turn.steps}
            latest={index === turns.length - 1}
            pendingId={pendingId}
            thinkingShown={thinkingShown}
            detail={detail ?? chosenDetail}
            plan={planActions}
            {...(chat.batches === undefined ? {} : { batches: chat.batches })}
            {...(isLocal === undefined ? {} : { isLocal })}
            checks={turnChecks(chat, turn.steps)}
            notices={notices}
            routedNote={turnRoutedNote(turn.steps, chat.route, session)}
            {...(undo === undefined ? {} : { undo })}
            {...(stronger === undefined || index !== turns.length - 1 ? {} : { stronger })}
          />
          </QuestionContext.Provider>
        ),
      )}
      {waiting === null ? null : <p role="status" className="text-meta text-muted">{waiting}</p>}
      {chat.error ? <p role="alert" className="text-sm text-deny">{chat.error}</p> : null}
      {notice ? <p role="status" className="text-sm text-muted">{notice}</p> : null}
    </>
  );
}

/**
 * The scrolling column. While you are at the bottom it follows the text; once you scroll up it
 * stays where you are and offers a way back down.
 */
export function TranscriptColumn({ chat, className, header, waiting = null, plan, session = null, undo, stronger, detail, thinkingShown, isLocal }: { header?: ReactNode; isLocal?: IsLocal; detail?: Detail; thinkingShown?: boolean; session?: SessionModelRef | null; chat: TranscriptChat; className?: string; waiting?: string | null; plan?: Omit<PlanActions, "open">; undo?: TurnUndo; stronger?: StrongerAction }) {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  const [atBottom, setAtBottom] = useState(true);

  const toBottom = useCallback(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);

  const onScroll = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const near = shouldStick(el.scrollTop, el.scrollHeight, el.clientHeight);
    stuck.current = near;
    setAtBottom(near);
  }, []);

  // New text, a new message, or a code block that grew: keep the end in view if it was in view.
  useLayoutEffect(() => {
    if (stuck.current) toBottom();
  }, [chat, toBottom]);

  useLayoutEffect(() => {
    const el = content.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      if (stuck.current) toBottom();
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, [toBottom]);

  return (
    <div className={cn("relative flex min-h-0 flex-1 flex-col", className)}>
      <div ref={scroller} onScroll={onScroll} className="relative min-h-0 flex-1 overflow-y-auto" data-transcript-scroller>
        <div ref={content} className="mx-auto flex max-w-column flex-col gap-8 px-5 py-7">
          {header}
          <TranscriptMessages chat={chat} waiting={waiting} plan={plan} session={session} {...(isLocal === undefined ? {} : { isLocal })} {...(detail === undefined ? {} : { detail })} {...(thinkingShown === undefined ? {} : { thinkingShown })} {...(undo === undefined ? {} : { undo })} {...(stronger === undefined ? {} : { stronger })} />
        </div>
      </div>
      {atBottom ? null : (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
          <Button
            size="sm"
            className="pointer-events-auto shadow-soft"
            onClick={() => {
              stuck.current = true;
              toBottom();
              setAtBottom(true);
            }}
          >
            Jump to latest
          </Button>
        </div>
      )}
    </div>
  );
}

/** `waiting for qwen3:8b · 12%` while a message waits on the download of the session's model, else null. */
export function waitingLine(busy: boolean, model: SessionModel | null, pulls: PullsSnapshot): string | null {
  if (!busy || model === null || model.provider === null || model.name === null) return null;
  const ref = `${model.provider}/${model.name}`;
  const entry = pulls.active.get(ref);
  if (entry === undefined) return null;
  const share = pullShare(entry, null);
  return `waiting for ${shortName(ref)}${share === null ? "" : ` · ${Math.round(share * 100)}%`}`;
}

/** Above the first message of a session another tool owns: where it was read from. */
export function OriginNote({ text }: { text: string }) {
  return (
    <p data-origin-note className="flex items-center gap-2 text-sm text-faint">
      <SourceIcon source="claude-code" />
      {text}
    </p>
  );
}

/** A session's transcript, read from the page's session store. The approval that waits is in the dock. */
export function Transcript({ id }: { id: string }) {
  const chat = useSession(id, (view) => view.chat);
  const model = useSession(id, (view) => view.model);
  const pulls = usePulls();
  // The tier of the session's model comes from the listing, read only once a turn has been routed.
  const models = useModelList(chat.route.last !== null || Object.keys(chat.batches).length > 0);
  const isLocal = isLocalFrom(models.data?.models);
  const session = sessionModelOf({ profile: model?.profile ?? null, provider: model?.provider ?? null, name: model?.name ?? null }, models.data?.models);
  const actions = usePageActions();
  const plan = {
    // "Build it" takes plan first off, then sends the build message like any other.
    onBuild: async () => {
      await actions.setPlan(id, false);
      await activeComposer()?.run(BUILD_TEXT);
    },
    onChange: () => activeComposer()?.focus(),
  };
  const summary = useSessionList().find((session) => session.session_id === id);
  const claude = claudeOf(summary);
  const cards = useTurnCards(id);
  const undo = useUndo(id);
  const look = useLookAgain(useCallback((fileId: string) => actions.lookAgain(id, fileId), [actions, id]));
  const turnUndo: TurnUndo = {
    turns: Object.fromEntries(cards.map((card) => [card.runId, { files: card.files.length, reverted: card.reverted }])),
    latest: cards[0]?.runId ?? null,
    disabled: undo.disabled,
    onUndo: (runId) => {
      undo.rewind(cards, runId);
    },
    onRedo: (runId) => {
      const card = cards.find((item) => item.runId === runId);
      if (card !== undefined) undo.ask(redoTargets(card));
    },
  };
  const cwd = useSession(id, (view) => view.cwd);
  const routed = chat.route.last !== null;
  const config = useConfig(cwd, id, routed);
  const [failure, setFailure] = useState<string | null>(null);
  const question = lastQuestion(chat.messages);
  const title = strongerLabel(models.data?.models ?? [], config.data?.routing, chat.route.last);
  const offered = canTryStronger({ mode: chat.route.mode, idle: !chat.busy, models: models.data?.models ?? [], routing: config.data?.routing, last: chat.route.last });
  const stronger: StrongerAction | undefined =
    offered && question !== null && title !== null
      ? {
          title,
          onClick: () => {
            setFailure(null);
            actions.sendStronger(id, question).catch((error: unknown) => {
              setFailure(error instanceof Error && error.message !== "" ? error.message : NO_STRONGER_NOTICE);
            });
          },
        }
      : undefined;
  return (
    <LookAgainContext.Provider value={look}>
      <TranscriptColumn chat={failure === null ? chat : { ...chat, error: failure }} waiting={waitingLine(chat.busy, model, pulls)} plan={plan} session={session} isLocal={isLocal} {...(claude === null ? { undo: turnUndo } : {})} {...(claude === null || summary === undefined ? {} : { header: <OriginNote text={`Read from Claude Code · ${originWhen(claude, summary.created_at, summary.updated_at)}`} /> })} {...(stronger === undefined ? {} : { stronger })} />
      {undo.dialogs}
    </LookAgainContext.Provider>
  );
}
