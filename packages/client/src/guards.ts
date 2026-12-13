import type { ChangesRevertResult } from "../../protocol/gen/changes-revert-result.ts";
import type { KeychainWait } from "../../protocol/gen/keychain-wait.ts";
import type { McpCatalogResult } from "../../protocol/gen/mcp-catalog-result.ts";
import type { McpServerDetail } from "../../protocol/gen/mcp-server-detail.ts";
import type { ConfigRawGetResult } from "../../protocol/gen/config-raw-get-result.ts";
import type { ConfigRawResult } from "../../protocol/gen/config-raw-result.ts";
import type { McpImportApplyResult } from "../../protocol/gen/mcp-import-apply-result.ts";
import type { McpImportScanResult } from "../../protocol/gen/mcp-import-scan-result.ts";
import type { McpCallResult } from "../../protocol/gen/mcp-call-result.ts";
import type { McpLogsResult } from "../../protocol/gen/mcp-logs-result.ts";
import type { McpServerLog } from "../../protocol/gen/mcp-server-log.ts";
import type { McpTestProgress } from "../../protocol/gen/mcp-test-progress.ts";
import type { McpTestResult } from "../../protocol/gen/mcp-test-result.ts";
import type { RuntimeInstallDone } from "../../protocol/gen/runtime-install-done.ts";
import type { OllamaInstallDone } from "../../protocol/gen/ollama-install-done.ts";
import type { ChangesCommitInfoResult } from "../../protocol/gen/changes-commit-info-result.ts";
import type { ChangesCommitResult } from "../../protocol/gen/changes-commit-result.ts";
import type { ChangesListResult } from "../../protocol/gen/changes-list-result.ts";
import type { FileListResult } from "../../protocol/gen/file-list-result.ts";
import type { FileReadResult } from "../../protocol/gen/file-read-result.ts";
import type { FileBeginResult } from "../../protocol/gen/file-begin-result.ts";
import type { FileChunkResult } from "../../protocol/gen/file-chunk-result.ts";
import type { FileCommitResult } from "../../protocol/gen/file-commit-result.ts";
import type { FileFetchResult } from "../../protocol/gen/file-fetch-result.ts";
import type { FileInfo } from "../../protocol/gen/file-info.ts";
import type { FileOutlookResult } from "../../protocol/gen/file-outlook-result.ts";
import type { FileUsageResult } from "../../protocol/gen/file-usage-result.ts";
import type { DirEntry, FsListDirsResult } from "../../protocol/gen/fs-list-dirs-result.ts";
import type { FsChooseFolderResult } from "../../protocol/gen/fs-choose-folder-result.ts";
import type { GitBranchesResult } from "../../protocol/gen/git-branches-result.ts";
import type { FsRevealResult } from "../../protocol/gen/fs-reveal-result.ts";
import type { GitInfoResult, GitWorktree } from "../../protocol/gen/git-info-result.ts";
import type { SetupRow, SetupStatusResult } from "../../protocol/gen/setup-status-result.ts";
import type { McpListResult } from "../../protocol/gen/mcp-list-result.ts";
import type { McpLoginDone } from "../../protocol/gen/mcp-login-done.ts";
import type { McpLoginResult } from "../../protocol/gen/mcp-login-result.ts";
import type { McpServer } from "../../protocol/gen/mcp-server.ts";
import type { ModelServerStatus } from "../../protocol/gen/model-server-status.ts";
import type { ModelOptionsGetResult } from "../../protocol/gen/model-options-get-result.ts";
import type { ModelOptionsSaved } from "../../protocol/gen/model-options-saved.ts";
import type { ModelOptionsSetResult } from "../../protocol/gen/model-options-set-result.ts";
import type { PermissionsSetModeResult } from "../../protocol/gen/permissions-set-mode-result.ts";
import type { SessionCompactResult } from "../../protocol/gen/session-compact-result.ts";
import type { SessionSetChecksResult } from "../../protocol/gen/session-set-checks-result.ts";
import type { SessionSetRouteResult } from "../../protocol/gen/session-set-route-result.ts";
import type { SessionSetPlanResult } from "../../protocol/gen/session-set-plan-result.ts";
import type { SessionSetModeResult } from "../../protocol/gen/session-set-mode-result.ts";
import type { SessionSetOptionsResult } from "../../protocol/gen/session-set-options-result.ts";
import type { ListedSkill, SkillListResult } from "../../protocol/gen/skill-list-result.ts";
import type { AgentsListResult } from "../../protocol/gen/agents-list-result.ts";
import type { AgentsCopyResult } from "../../protocol/gen/agents-copy-result.ts";
import type { AgentsDeleteResult } from "../../protocol/gen/agents-delete-result.ts";
import type { AgentsKeepResult } from "../../protocol/gen/agents-keep-result.ts";
import type { AgentsSaveResult } from "../../protocol/gen/agents-save-result.ts";
import type { AgentsSetLimitsResult } from "../../protocol/gen/agents-set-limits-result.ts";
import type { AgentsSetWishResult } from "../../protocol/gen/agents-set-wish-result.ts";
import type { MemoryDeleteResult } from "../../protocol/gen/memory-delete-result.ts";
import type { MemoryExportResult } from "../../protocol/gen/memory-export-result.ts";
import type { MemoryGetResult } from "../../protocol/gen/memory-get-result.ts";
import type { MemoryListResult } from "../../protocol/gen/memory-list-result.ts";
import type { MemorySettingsResult } from "../../protocol/gen/memory-settings-result.ts";
import type { MemoryUpdateResult } from "../../protocol/gen/memory-update-result.ts";
import type { MemoryWriteResult } from "../../protocol/gen/memory-write-result.ts";
import type { DeviceInfo } from "../../protocol/gen/device-info.ts";
import type { DeviceListResult } from "../../protocol/gen/device-list-result.ts";
import type { DevicePairBeginResult } from "../../protocol/gen/device-pair-begin-result.ts";
import type { DevicePairChanged } from "../../protocol/gen/device-pair-changed.ts";
import type { DevicePairConfirmResult } from "../../protocol/gen/device-pair-confirm-result.ts";
import type { DeviceRenameResult } from "../../protocol/gen/device-rename-result.ts";
import type { DeviceRevokeResult } from "../../protocol/gen/device-revoke-result.ts";
import type { EvalEnded } from "../../protocol/gen/eval-ended.ts";
import type { EvalProgress } from "../../protocol/gen/eval-progress.ts";
import type { EvalStarted } from "../../protocol/gen/eval-started.ts";
import type { EvalsApplyResult } from "../../protocol/gen/evals-apply-result.ts";
import type { EvalsDataPlanResult } from "../../protocol/gen/evals-data-plan-result.ts";
import type { EvalsDataListResult } from "../../protocol/gen/evals-data-list-result.ts";
import type { EvalsDataGetResult } from "../../protocol/gen/evals-data-get-result.ts";
import type { EvalsDataPinResult } from "../../protocol/gen/evals-data-pin-result.ts";
import type { EvalsDeleteResult } from "../../protocol/gen/evals-delete-result.ts";
import type { EvalsGetResult } from "../../protocol/gen/evals-get-result.ts";
import type { EvalsListResult } from "../../protocol/gen/evals-list-result.ts";
import type { EvalsPlanResult } from "../../protocol/gen/evals-plan-result.ts";
import type { EvalsResumeResult } from "../../protocol/gen/evals-resume-result.ts";
import type { EvalsStartResult } from "../../protocol/gen/evals-start-result.ts";
import type { EvalsStopResult } from "../../protocol/gen/evals-stop-result.ts";
import type { MemoryChanged } from "../../protocol/gen/memory-changed.ts";
import type { ProvidersChanged } from "../../protocol/gen/providers-changed.ts";
import type { DataAddResult } from "../../protocol/gen/data-add-result.ts";
import type { DataChanged } from "../../protocol/gen/data-changed.ts";
import type { DataExportResult } from "../../protocol/gen/data-export-result.ts";
import type { DataDownloadCancelResult } from "../../protocol/gen/data-download-cancel-result.ts";
import type { DataRefreshResult } from "../../protocol/gen/data-refresh-result.ts";
import type { DataSnapshotDeleteResult } from "../../protocol/gen/data-snapshot-delete-result.ts";
import type { DataSnapshotPlanResult } from "../../protocol/gen/data-snapshot-plan-result.ts";
import type { DataSnapshotTakeResult } from "../../protocol/gen/data-snapshot-take-result.ts";
import type { DataUrlCheckResult } from "../../protocol/gen/data-url-check-result.ts";
import type { DataExtensionInstallResult } from "../../protocol/gen/data-extension-install-result.ts";
import type { DataCancelResult } from "../../protocol/gen/data-cancel-result.ts";
import type { DataBrowseKeepResult } from "../../protocol/gen/data-browse-keep-result.ts";
import type { DataBrowseResult } from "../../protocol/gen/data-browse-result.ts";
import type { DataDescribeResult } from "../../protocol/gen/data-describe-result.ts";
import type { DataProfileResult } from "../../protocol/gen/data-profile-result.ts";
import type { DataResult } from "../../protocol/gen/data-result.ts";
import type { DataInspectResult } from "../../protocol/gen/data-inspect-result.ts";
import type { DataListResult } from "../../protocol/gen/data-list-result.ts";
import type { DataNotesDraftResult } from "../../protocol/gen/data-notes-draft-result.ts";
import type { DataNotesGetResult } from "../../protocol/gen/data-notes-get-result.ts";
import type { DataNotesSetResult } from "../../protocol/gen/data-notes-set-result.ts";
import type { DataQueriesRemoveResult } from "../../protocol/gen/data-queries-remove-result.ts";
import type { DataQueriesSaveResult } from "../../protocol/gen/data-queries-save-result.ts";
import type { DataRemoveResult } from "../../protocol/gen/data-remove-result.ts";
import type { DataSource } from "../../protocol/gen/data-source.ts";
import type { DataUpdateResult } from "../../protocol/gen/data-update-result.ts";
import type { RoutineGetResult } from "../../protocol/gen/routine-get-result.ts";
import type { RoutineInfo, RoutineListResult } from "../../protocol/gen/routine-list-result.ts";
import type { RoutinePreviewResult } from "../../protocol/gen/routine-preview-result.ts";
import type { RoutineRemoveResult } from "../../protocol/gen/routine-remove-result.ts";
import type { InboxDoneResult } from "../../protocol/gen/inbox-done-result.ts";
import type { InboxListResult } from "../../protocol/gen/inbox-list-result.ts";
import type { RoutineRunResult } from "../../protocol/gen/routine-run-result.ts";
import type { WorkflowCancelResult } from "../../protocol/gen/workflow-cancel-result.ts";
import type { WorkflowReadOutputResult } from "../../protocol/gen/workflow-read-output-result.ts";
import type { WorkflowResumeResult } from "../../protocol/gen/workflow-resume-result.ts";
import type { WorkflowReviewAnswerResult } from "../../protocol/gen/workflow-review-answer-result.ts";
import type { WorkflowCheckResult } from "../../protocol/gen/workflow-check-result.ts";
import type { WorkflowProposeResult } from "../../protocol/gen/workflow-propose-result.ts";
import type { WorkflowProposeProgressEvent } from "../../protocol/gen/workflow-propose-progress-event.ts";
import type { WorkflowProposeCancelResult } from "../../protocol/gen/workflow-propose-cancel-result.ts";
import type { WorkflowGetResult } from "../../protocol/gen/workflow-get-result.ts";
import type { WorkflowEditStepResult } from "../../protocol/gen/workflow-edit-step-result.ts";
import type { WorkflowSaveResult } from "../../protocol/gen/workflow-save-result.ts";
import type { WorkflowCreateResult } from "../../protocol/gen/workflow-create-result.ts";
import type { WorkflowDraftResult } from "../../protocol/gen/workflow-draft-result.ts";
import type { WorkflowListResult } from "../../protocol/gen/workflow-list-result.ts";
import type { WorkflowStartersResult } from "../../protocol/gen/workflow-starters-result.ts";
import type { WorkflowAddStarterResult } from "../../protocol/gen/workflow-add-starter-result.ts";
import type { WorkflowRunEvent } from "../../protocol/gen/workflow-run-event.ts";
import type { WorkflowStartResult } from "../../protocol/gen/workflow-start-result.ts";
import type { WorkflowStatsResult } from "../../protocol/gen/workflow-stats-result.ts";
import type { WorkflowStatusResult } from "../../protocol/gen/workflow-status-result.ts";
import type { WorkflowStepEvent } from "../../protocol/gen/workflow-step-event.ts";
import type { WorkflowOutputEvent } from "../../protocol/gen/workflow-output-event.ts";
import type { WorkflowStepProgressEvent } from "../../protocol/gen/workflow-step-progress-event.ts";
import type { RunListResult } from "../../protocol/gen/run-list-result.ts";
import type { SkillCreateResult } from "../../protocol/gen/skill-create-result.ts";
import type { SkillReadResult } from "../../protocol/gen/skill-read-result.ts";
import type { RoutineUpdateResult } from "../../protocol/gen/routine-update-result.ts";
import type { SkillSetDisabledResult } from "../../protocol/gen/skill-set-disabled-result.ts";
import type { SkillWriteResult } from "../../protocol/gen/skill-write-result.ts";
import type { McpRemoveResult } from "../../protocol/gen/mcp-remove-result.ts";
import type { McpToggleResult } from "../../protocol/gen/mcp-toggle-result.ts";
import type { SessionSetSkillsResult } from "../../protocol/gen/session-set-skills-result.ts";
import type { McpToolsResult } from "../../protocol/gen/mcp-tools-result.ts";
import type { AuthKeyStatus, AuthListResult } from "../../protocol/gen/auth-list-result.ts";
import type { AuthRemoveResult } from "../../protocol/gen/auth-remove-result.ts";
import type { AuthSetResult } from "../../protocol/gen/auth-set-result.ts";
import type { ConfigGetResult } from "../../protocol/gen/config-get-result.ts";
import type { DaemonStatus } from "../../protocol/gen/daemon-status.ts";
import type { HelloResult } from "../../protocol/gen/hello-result.ts";
import type { MessageSendResult } from "../../protocol/gen/message-send-result.ts";
import type { HfFilesResult } from "../../protocol/gen/hf-files-result.ts";
import type { HfSearchResult } from "../../protocol/gen/hf-search-result.ts";
import type { OllamaLibraryResult } from "../../protocol/gen/ollama-library-result.ts";
import type { ModelLoadedResult } from "../../protocol/gen/model-loaded-result.ts";
import type { ModelListResult } from "../../protocol/gen/model-list-result.ts";
import type { ModelProbeResult } from "../../protocol/gen/model-probe-result.ts";
import type { ModelBenchDone } from "../../protocol/gen/model-bench-done.ts";
import type { ModelBenchProgress } from "../../protocol/gen/model-bench-progress.ts";
import type { ModelCheckDone } from "../../protocol/gen/model-check-done.ts";
import type { ModelCheckProgress } from "../../protocol/gen/model-check-progress.ts";
import type { ModelPullCleanupResult } from "../../protocol/gen/model-pull-cleanup-result.ts";
import type { ModelPullDone } from "../../protocol/gen/model-pull-done.ts";
import type { ModelPullProgress } from "../../protocol/gen/model-pull-progress.ts";
import type { ClaudeHookResult } from "../../protocol/gen/claude-hook-result.ts";
import type { ClaudeSettings } from "../../protocol/gen/claude-settings.ts";
import type { ClaudeHooksStatusResult } from "../../protocol/gen/claude-hooks-status-result.ts";
import type { ModelScoreResetResult } from "../../protocol/gen/model-score-reset-result.ts";
import type { ModelSetDefaultResult } from "../../protocol/gen/model-set-default-result.ts";
import type { ModelStarResult } from "../../protocol/gen/model-star-result.ts";
import type { OllamaSettingsSetResult } from "../../protocol/gen/ollama-settings-set-result.ts";
import type { OllamaSettingsValues } from "../../protocol/gen/ollama-settings-values.ts";
import type { SessionSetModelResult } from "../../protocol/gen/session-set-model-result.ts";
import type { Ping } from "../../protocol/gen/ping.ts";
import type { Params as ChatEvent } from "../../protocol/gen/rpc-notification.ts";
import type { RunCancelResult } from "../../protocol/gen/run-cancel-result.ts";
import type { HelperApplyResult } from "../../protocol/gen/helper-apply-result.ts";
import type { HelperRetryResult } from "../../protocol/gen/helper-retry-result.ts";
import type { HelperStopResult } from "../../protocol/gen/helper-stop-result.ts";
import type { HelpersRespondResult } from "../../protocol/gen/helpers-respond-result.ts";
import type { SessionAttachResult } from "../../protocol/gen/session-attach-result.ts";
import type { SessionCloseResult } from "../../protocol/gen/session-close-result.ts";
import type { SessionCreateResult } from "../../protocol/gen/session-create-result.ts";
import type { SessionForkResult } from "../../protocol/gen/session-fork-result.ts";
import type { CostGetResult } from "../../protocol/gen/cost-get-result.ts";
import type { EvalRoutingResult } from "../../protocol/gen/eval-routing-result.ts";
import type { ChatSetResult } from "../../protocol/gen/chat-set-result.ts";
import type { ChatPromptResult } from "../../protocol/gen/chat-prompt-result.ts";
import type { ChatDraftResult } from "../../protocol/gen/chat-draft-result.ts";
import type { ChatSuggestionsResult } from "../../protocol/gen/chat-suggestions-result.ts";
import type { ChatSuggestionDismissResult } from "../../protocol/gen/chat-suggestion-dismiss-result.ts";
import type { ChatValues } from "../../protocol/gen/chat-values.ts";
import type { NotificationsSetResult } from "../../protocol/gen/notifications-set-result.ts";
import type { NotificationsValues } from "../../protocol/gen/notifications-values.ts";
import type { NotifyTestResult } from "../../protocol/gen/notify-test-result.ts";
import type { RoutingGetResult } from "../../protocol/gen/routing-get-result.ts";
import type { RoutingSetResult } from "../../protocol/gen/routing-set-result.ts";
import type { TraceGetResult } from "../../protocol/gen/trace-get-result.ts";
import type { TraceSpanResult } from "../../protocol/gen/trace-span-result.ts";
import type { SessionInspectResult } from "../../protocol/gen/session-inspect-result.ts";
import type { SessionListResult, SessionSummary } from "../../protocol/gen/session-list-result.ts";
import type { SessionRenameResult } from "../../protocol/gen/session-rename-result.ts";
import type { GroupsChanged } from "../../protocol/gen/groups-changed.ts";
import type { SessionGroup } from "../../protocol/gen/session-group.ts";
import type { GroupListResult } from "../../protocol/gen/group-list-result.ts";
import type { GroupCreateResult } from "../../protocol/gen/group-create-result.ts";
import type { GroupRenameResult } from "../../protocol/gen/group-rename-result.ts";

// Every event type of the protocol. `guards.test.ts` checks it against the generated schema,
// because an event that is not here is dropped before any screen sees it.
const EVENT_TYPES = new Set([
  "session.created",
  "session.updated",
  "session.closed",
  "session.completed",
  "model.selected",
  "model.options.changed",
  "model.routed",
  "model.waiting",
  "session.mode.changed",
  "session.checks.changed",
  "session.plan.changed",
  "message.started",
  "message.delta",
  "message.thinking.delta",
  "message.completed",
  "model.call.started",
  "model.call.completed",
  "context.changed",
  "run.started",
  "run.completed",
  "run.failed",
  "run.cancelled",
  "tool.requested",
  "tool.writing",
  "tool.started",
  "tool.output",
  "todos.updated",
  "plan.proposed",
  "tool.completed",
  "file.changed",
  "tool.failed",
  "approval.needed",
  "approval.resolved",
  "route.consent.needed",
  "route.consent.answered",
  "skill.activated",
  "skill.deactivated",
  "skill.skipped",
  "check.offered",
  "check.started",
  "check.completed",
  "helper.started",
  "helper.model",
  "helper.step",
  "helper.state",
  "helper.wait",
  "session.trimmed",
  "branch.changed",
  "helper.ended",
  "helper.applied",
  "helper.discarded",
]);

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function isHelloResult(value: unknown): value is HelloResult {
  return isRecord(value) && typeof value["protocol_major"] === "number";
}

export function isPing(value: unknown): value is Ping {
  return isRecord(value) && value["type"] === "system.ping" && typeof value["nonce"] === "string";
}

export function asChatEvent(value: unknown): ChatEvent | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const type = value["type"];
  if (typeof type !== "string" || !EVENT_TYPES.has(type)) {
    return undefined;
  }
  if (typeof value["seq"] !== "number" || typeof value["session_id"] !== "string") {
    return undefined;
  }
  if (!isRecord(value["data"])) {
    return undefined;
  }
  return value as unknown as ChatEvent;
}

export function isModelLoadedResult(value: unknown): value is ModelLoadedResult {
  return (
    isRecord(value) &&
    Array.isArray(value["models"]) &&
    value["models"].every(
      (row) =>
        isRecord(row) &&
        typeof row["ref"] === "string" &&
        (row["engine"] === "ollama" || row["engine"] === "omlx") &&
        typeof row["bytes"] === "number",
    )
  );
}

export function isModelListResult(value: unknown): value is ModelListResult {
  return (
    isRecord(value) &&
    (typeof value["default"] === "string" || value["default"] === null) &&
    isModelSetup(value["setup"]) &&
    Array.isArray(value["providers"]) &&
    Array.isArray(value["models"]) &&
    value["models"].every(
      (model) =>
        isRecord(model) &&
        typeof model["ref"] === "string" &&
        typeof model["label"] === "string" &&
        typeof model["provider"] === "string" &&
        typeof model["status"] === "string",
    )
  );
}

function isModelSetup(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value["ollama_installed"] === "boolean" &&
    typeof value["ollama_running"] === "boolean" &&
    Array.isArray(value["keys"])
  );
}

export function isMcpServer(value: unknown): value is McpServer {
  return (
    isRecord(value) &&
    typeof value["name"] === "string" &&
    typeof value["state"] === "string" &&
    typeof value["command"] === "string"
  );
}

export function isMcpLoginResult(value: unknown): value is McpLoginResult {
  return isRecord(value) && typeof value["name"] === "string" && typeof value["authorize_url"] === "string";
}

export function isMcpLoginDone(value: unknown): value is McpLoginDone {
  return isRecord(value) && typeof value["name"] === "string" && typeof value["ok"] === "boolean";
}

const SERVER_STATES = new Set(["starting", "ready", "failed", "stopped"]);

export function isModelServerStatus(value: unknown): value is ModelServerStatus {
  return (
    isRecord(value) &&
    typeof value["provider"] === "string" &&
    typeof value["base_url"] === "string" &&
    typeof value["state"] === "string" &&
    SERVER_STATES.has(value["state"])
  );
}

export function isMcpListResult(value: unknown): value is McpListResult {
  return isRecord(value) && Array.isArray(value["servers"]) && value["servers"].every(isMcpServer);
}

export function isRoutineInfo(value: unknown): value is RoutineInfo {
  return (
    isRecord(value) &&
    isRecord(value["config"]) &&
    typeof value["config"]["name"] === "string" &&
    typeof value["config"]["prompt"] === "string" &&
    typeof value["path"] === "string" &&
    typeof value["source"] === "string"
  );
}

function isRoutineRun(value: unknown): boolean {
  return isRecord(value) && typeof value["routine_run_id"] === "string" && typeof value["status"] === "string";
}

export function isRoutineListResult(value: unknown): value is RoutineListResult {
  return isRecord(value) && Array.isArray(value["routines"]) && value["routines"].every(isRoutineInfo);
}

const RUN_KINDS = ["routine", "ask", "workflow"];
const RUN_STATUSES = ["queued", "running", "waiting", "succeeded", "failed", "skipped", "cancelled"];

function isRunInfo(value: unknown): boolean {
  return (
    isRecord(value) &&
    (value["session_id"] === undefined || value["session_id"] === null || typeof value["session_id"] === "string") &&
    // A routine or ask run has a session; a workflow run may have only its run id.
    (typeof value["session_id"] === "string" || typeof value["workflow_run_id"] === "string") &&
    typeof value["origin"] === "string" &&
    typeof value["kind"] === "string" &&
    RUN_KINDS.includes(value["kind"]) &&
    typeof value["status"] === "string" &&
    RUN_STATUSES.includes(value["status"]) &&
    (value["approvals"] === undefined || typeof value["approvals"] === "number")
  );
}

export function isRunListResult(value: unknown): value is RunListResult {
  return isRecord(value) && Array.isArray(value["runs"]) && value["runs"].every(isRunInfo);
}

export function isRoutineGetResult(value: unknown): value is RoutineGetResult {
  return (
    isRecord(value) &&
    isRoutineInfo(value["routine"]) &&
    (value["runs"] === undefined || (Array.isArray(value["runs"]) && value["runs"].every(isRoutineRun)))
  );
}

export function isRoutineRunResult(value: unknown): value is RoutineRunResult {
  return isRecord(value) && typeof value["routine_run_id"] === "string" && typeof value["session_id"] === "string";
}

export function isWorkflowListResult(value: unknown): value is WorkflowListResult {
  return isRecord(value) && Array.isArray(value["workflows"]);
}

export function isWorkflowStartersResult(value: unknown): value is WorkflowStartersResult {
  return isRecord(value) && Array.isArray(value["starters"]);
}

export function isWorkflowAddStarterResult(value: unknown): value is WorkflowAddStarterResult {
  return isRecord(value) && typeof value["id"] === "string" && typeof value["name"] === "string" && typeof value["path"] === "string";
}

export function isWorkflowGetResult(value: unknown): value is WorkflowGetResult {
  return isRecord(value) && isRecord(value["workflow"]) && typeof value["workflow"]["id"] === "string" && Array.isArray(value["steps"]);
}

export function isWorkflowCheckResult(value: unknown): value is WorkflowCheckResult {
  return isRecord(value) && Array.isArray(value["problems"]) && Array.isArray(value["steps"]);
}

export function isWorkflowProposeResult(value: unknown): value is WorkflowProposeResult {
  return isRecord(value) && typeof value["code"] === "string" && typeof value["note"] === "string" && Array.isArray(value["steps"]) && Array.isArray(value["problems"]);
}

export function isWorkflowProposeProgressEvent(value: unknown): value is WorkflowProposeProgressEvent {
  return isRecord(value) && typeof value["ask_id"] === "string" && typeof value["stage"] === "string";
}

export function isWorkflowProposeCancelResult(value: unknown): value is WorkflowProposeCancelResult {
  return isRecord(value) && typeof value["cancelled"] === "boolean";
}

export function isWorkflowEditStepResult(value: unknown): value is WorkflowEditStepResult {
  return isRecord(value) && typeof value["code"] === "string" && Array.isArray(value["problems"]) && Array.isArray(value["steps"]);
}

export function isWorkflowSaveResult(value: unknown): value is WorkflowSaveResult {
  return isRecord(value) && isRecord(value["workflow"]) && typeof value["code_hash"] === "string" && Array.isArray(value["problems"]);
}

export function isWorkflowCreateResult(value: unknown): value is WorkflowCreateResult {
  return isRecord(value) && isRecord(value["workflow"]) && typeof value["code_hash"] === "string" && typeof value["code"] === "string" && Array.isArray(value["problems"]);
}

export function isWorkflowDraftResult(value: unknown): value is WorkflowDraftResult {
  return isRecord(value) && typeof value["code"] === "string" && typeof value["note"] === "string" && Array.isArray(value["steps"]) && Array.isArray(value["problems"]);
}

export function isWorkflowStartResult(value: unknown): value is WorkflowStartResult {
  return isRecord(value) && typeof value["workflow_run_id"] === "string";
}

export function isWorkflowStatusResult(value: unknown): value is WorkflowStatusResult {
  const run = isRecord(value) ? value["run"] : null;
  return isRecord(value) && isRecord(run) && typeof run["workflow_run_id"] === "string" && Array.isArray(value["steps"]);
}

export function isWorkflowStatsResult(value: unknown): value is WorkflowStatsResult {
  if (!isRecord(value) || !Array.isArray(value["runs"]) || !Array.isArray(value["steps"])) return false;
  const usual = value["usual"];
  return usual === undefined || usual === null || (isRecord(usual) && typeof usual["of"] === "number");
}

export function isWorkflowCancelResult(value: unknown): value is WorkflowCancelResult {
  return isRecord(value) && typeof value["cancelled"] === "boolean";
}

export function isWorkflowReadOutputResult(value: unknown): value is WorkflowReadOutputResult {
  return isRecord(value) && typeof value["path"] === "string" && typeof value["text"] === "string" && typeof value["size"] === "number";
}

export function isWorkflowResumeResult(value: unknown): value is WorkflowResumeResult {
  const run = isRecord(value) ? value["run"] : null;
  return isRecord(run) && typeof run["workflow_run_id"] === "string";
}

export function isWorkflowReviewAnswerResult(value: unknown): value is WorkflowReviewAnswerResult {
  const run = isRecord(value) ? value["run"] : null;
  return isRecord(run) && typeof run["workflow_run_id"] === "string";
}

export function isWorkflowRunEvent(value: unknown): value is WorkflowRunEvent {
  return isRecord(value) && typeof value["workflow_run_id"] === "string" && typeof value["status"] === "string";
}

export function isWorkflowStepProgressEvent(value: unknown): value is WorkflowStepProgressEvent {
  return isRecord(value) && typeof value["workflow_run_id"] === "string" && typeof value["key"] === "string" && typeof value["text"] === "string";
}

export function isWorkflowOutputEvent(value: unknown): value is WorkflowOutputEvent {
  return isRecord(value) && typeof value["workflow_run_id"] === "string" && typeof value["position"] === "number";
}

export function isWorkflowStepEvent(value: unknown): value is WorkflowStepEvent {
  return isRecord(value) && typeof value["workflow_run_id"] === "string" && typeof value["key"] === "string" && typeof value["status"] === "string";
}

export function isRoutinePreviewResult(value: unknown): value is RoutinePreviewResult {
  return isRecord(value) && Array.isArray(value["next"]) && value["next"].every((time) => typeof time === "string");
}

export function isRoutineRemoveResult(value: unknown): value is RoutineRemoveResult {
  return isRecord(value) && typeof value["name"] === "string";
}

export function isInboxListResult(value: unknown): value is InboxListResult {
  return (
    isRecord(value) &&
    Array.isArray(value["posts"]) &&
    value["posts"].every(
      (post) =>
        isRecord(post) &&
        typeof post["post_id"] === "string" &&
        typeof post["routine"] === "string" &&
        typeof post["source"] === "string" &&
        typeof post["saved"] === "string" &&
        typeof post["row_count"] === "number" &&
        Array.isArray(post["columns"]) &&
        Array.isArray(post["rows"]),
    )
  );
}

export function isInboxDoneResult(value: unknown): value is InboxDoneResult {
  return isRecord(value) && typeof value["post_id"] === "string";
}

export function isListedSkill(value: unknown): value is ListedSkill {
  return (
    isRecord(value) &&
    typeof value["name"] === "string" &&
    typeof value["description"] === "string" &&
    typeof value["source"] === "string" &&
    typeof value["path"] === "string" &&
    typeof value["usable"] === "boolean"
  );
}

export function isSkillListResult(value: unknown): value is SkillListResult {
  return isRecord(value) && Array.isArray(value["skills"]) && value["skills"].every(isListedSkill);
}

export function isAgentsListResult(value: unknown): value is AgentsListResult {
  return (
    isRecord(value) &&
    Array.isArray(value["agents"]) &&
    value["agents"].every(
      (agent) =>
        isRecord(agent) &&
        typeof agent["name"] === "string" &&
        typeof agent["description"] === "string" &&
        typeof agent["origin"] === "string" &&
        typeof agent["wish"] === "string",
    )
  );
}

export function isAgentsSetLimitsResult(value: unknown): value is AgentsSetLimitsResult {
  if (!isAgentsSetWishResult(value)) return false;
  const named = (value as { limits_from_config?: unknown }).limits_from_config;
  return named === undefined || (Array.isArray(named) && named.every((item) => typeof item === "string"));
}

export function isAgentsSetWishResult(value: unknown): value is AgentsSetWishResult {
  return (
    isRecord(value) &&
    typeof value["name"] === "string" &&
    typeof value["description"] === "string" &&
    typeof value["origin"] === "string" &&
    typeof value["wish"] === "string"
  );
}

export function isSkillReadResult(value: unknown): value is SkillReadResult {
  return (
    isRecord(value) &&
    typeof value["path"] === "string" &&
    typeof value["text"] === "string" &&
    typeof value["mtime_ns"] === "number" &&
    typeof value["source"] === "string"
  );
}

export function isSkillWriteResult(value: unknown): value is SkillWriteResult {
  return isRecord(value) && typeof value["ok"] === "boolean" && typeof value["written"] === "boolean";
}

export function isSkillCreateResult(value: unknown): value is SkillCreateResult {
  return isRecord(value) && typeof value["path"] === "string" && typeof value["mtime_ns"] === "number";
}

export function isSkillSetDisabledResult(value: unknown): value is SkillSetDisabledResult {
  return isRecord(value) && typeof value["name"] === "string" && typeof value["disabled"] === "boolean";
}

const MEMORY_SCOPES = ["you", "project", "history"];

export function isMemoryItem(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value["id"] === "string" &&
    typeof value["title"] === "string" &&
    typeof value["text"] === "string" &&
    typeof value["scope"] === "string" &&
    MEMORY_SCOPES.includes(value["scope"]) &&
    typeof value["state"] === "string" &&
    Array.isArray(value["sources"])
  );
}

function isMemorySettings(value: unknown): boolean {
  return isRecord(value) && typeof value["you"] === "string" && typeof value["projects"] === "string" && typeof value["history"] === "string";
}

export function isMemoryListResult(value: unknown): value is MemoryListResult {
  return (
    isRecord(value) &&
    Array.isArray(value["items"]) &&
    value["items"].every(isMemoryItem) &&
    typeof value["total"] === "number" &&
    isRecord(value["counts"]) &&
    isMemorySettings(value["settings"])
  );
}

export function isMemoryGetResult(value: unknown): value is MemoryGetResult {
  return isRecord(value) && isMemoryItem(value["item"]);
}

export function isMemoryWriteResult(value: unknown): value is MemoryWriteResult {
  return isRecord(value) && isMemoryItem(value["item"]);
}

export function isMemoryUpdateResult(value: unknown): value is MemoryUpdateResult {
  return isRecord(value) && isMemoryItem(value["item"]);
}

export function isMemoryDeleteResult(value: unknown): value is MemoryDeleteResult {
  return isRecord(value) && Array.isArray(value["deleted"]) && value["deleted"].every((id) => typeof id === "string");
}

export function isMemoryExportResult(value: unknown): value is MemoryExportResult {
  return isRecord(value) && typeof value["text"] === "string" && typeof value["count"] === "number";
}

export function isMemorySettingsResult(value: unknown): value is MemorySettingsResult {
  return isRecord(value) && isMemorySettings(value["settings"]);
}

const DATA_REASONS = ["added", "updated", "removed", "files", "notes", "queries", "progress"];

export function isDataChanged(value: unknown): value is DataChanged {
  return isRecord(value) && typeof value["reason"] === "string" && DATA_REASONS.includes(value["reason"]);
}

function isDataSource(value: unknown): value is DataSource {
  return isRecord(value) && typeof value["name"] === "string" && typeof value["kind"] === "string" && typeof value["privacy"] === "string" && typeof value["status"] === "string";
}

export function isDataListResult(value: unknown): value is DataListResult {
  return isRecord(value) && Array.isArray(value["sources"]) && value["sources"].every(isDataSource);
}

export function isDataDescribeResult(value: unknown): value is DataDescribeResult {
  return isRecord(value) && isDataSource(value["source"]) && Array.isArray(value["tables"]) && isRecord(value["sample"]);
}

export function isDataProfileResult(value: unknown): value is DataProfileResult {
  return (
    isRecord(value) &&
    typeof value["rows"] === "number" &&
    Array.isArray(value["columns"]) &&
    value["columns"].every((column) => isRecord(column) && typeof column["name"] === "string" && typeof column["shape"] === "string" && typeof column["empty"] === "number" && typeof column["distinct"] === "number")
  );
}

export function isDataBrowseKeepResult(value: unknown): value is DataBrowseKeepResult {
  return isRecord(value) && typeof value["result_id"] === "string" && typeof value["rows"] === "number" && (value["truncated"] === undefined || typeof value["truncated"] === "boolean");
}

export function isDataBrowseResult(value: unknown): value is DataBrowseResult {
  return (
    isRecord(value) &&
    Array.isArray(value["columns"]) &&
    value["columns"].every((column) => isRecord(column) && typeof column["name"] === "string") &&
    Array.isArray(value["rows"]) &&
    value["rows"].every(Array.isArray) &&
    (value["total_rows"] === undefined || value["total_rows"] === null || typeof value["total_rows"] === "number")
  );
}

export function isDataQueryResult(value: unknown): value is DataResult {
  return (
    isRecord(value) &&
    typeof value["result_id"] === "string" &&
    Array.isArray(value["columns"]) &&
    value["columns"].every((column) => isRecord(column) && typeof column["name"] === "string") &&
    Array.isArray(value["rows"]) &&
    value["rows"].every(Array.isArray) &&
    typeof value["elapsed_ms"] === "number"
  );
}

export function isDataCancelResult(value: unknown): value is DataCancelResult {
  return isRecord(value);
}

export function isDataExportResult(value: unknown): value is DataExportResult {
  return isRecord(value) && typeof value["path"] === "string" && typeof value["rows"] === "number" && (value["needs_extension"] === undefined || value["needs_extension"] === null || typeof value["needs_extension"] === "string");
}

export function isDataExtensionInstallResult(value: unknown): value is DataExtensionInstallResult {
  return isRecord(value);
}

export function isDataUrlCheckResult(value: unknown): value is DataUrlCheckResult {
  return isRecord(value) && typeof value["kind"] === "string" && typeof value["host"] === "string" && (value["size"] === undefined || value["size"] === null || typeof value["size"] === "number");
}

export function isDataRefreshResult(value: unknown): value is DataRefreshResult {
  return isRecord(value);
}

export function isDataSnapshotPlanResult(value: unknown): value is DataSnapshotPlanResult {
  return (
    isRecord(value) &&
    typeof value["cap"] === "number" &&
    Array.isArray(value["tables"]) &&
    value["tables"].every((table) => isRecord(table) && typeof table["name"] === "string" && typeof table["fits"] === "boolean")
  );
}

export function isDataSnapshotTakeResult(value: unknown): value is DataSnapshotTakeResult {
  return isRecord(value);
}

export function isDataSnapshotDeleteResult(value: unknown): value is DataSnapshotDeleteResult {
  return isRecord(value);
}

export function isDataDownloadCancelResult(value: unknown): value is DataDownloadCancelResult {
  return isRecord(value);
}

export function isDataInspectResult(value: unknown): value is DataInspectResult {
  return isRecord(value) && typeof value["kind"] === "string" && Array.isArray(value["tables"]) && isRecord(value["sample"]) && typeof value["suggested_name"] === "string";
}

export function isDataSourceResult(value: unknown): value is DataAddResult | DataUpdateResult {
  return isRecord(value) && isDataSource(value["source"]);
}

export function isDataRemoveResult(value: unknown): value is DataRemoveResult {
  return isRecord(value);
}

export function isDataNotesGetResult(value: unknown): value is DataNotesGetResult {
  return isRecord(value);
}

export function isDataNotesSetResult(value: unknown): value is DataNotesSetResult {
  return isRecord(value) && typeof value["path"] === "string";
}

export function isDataQueriesSaveResult(value: unknown): value is DataQueriesSaveResult {
  const query = isRecord(value) ? value["query"] : undefined;
  return isRecord(query) && typeof query["name"] === "string" && typeof query["sql"] === "string";
}

export function isDataQueriesRemoveResult(value: unknown): value is DataQueriesRemoveResult {
  return isRecord(value);
}

export function isDataNotesDraftResult(value: unknown): value is DataNotesDraftResult {
  return isRecord(value) && typeof value["text"] === "string";
}

export function isMemoryChanged(value: unknown): value is MemoryChanged {
  return (
    isRecord(value) &&
    typeof value["id"] === "string" &&
    typeof value["change"] === "string" &&
    ["created", "updated", "deleted", "stale", "resolved"].includes(value["change"]) &&
    typeof value["scope"] === "string" &&
    MEMORY_SCOPES.includes(value["scope"])
  );
}

export function isSessionGroup(value: unknown): value is SessionGroup {
  return isRecord(value) && typeof value["id"] === "string" && typeof value["name"] === "string" && typeof value["position"] === "number";
}

export function isGroupListResult(value: unknown): value is GroupListResult {
  return isRecord(value) && Array.isArray(value["groups"]) && value["groups"].every(isSessionGroup);
}

export function isGroupsChanged(value: unknown): value is GroupsChanged {
  return isGroupListResult(value);
}

export function isGroupCreateResult(value: unknown): value is GroupCreateResult {
  return isRecord(value) && isSessionGroup(value["group"]);
}

export function isGroupRenameResult(value: unknown): value is GroupRenameResult {
  return isRecord(value) && isSessionGroup(value["group"]);
}

export function isProvidersChanged(value: unknown): value is ProvidersChanged {
  return isRecord(value) && typeof value["provider"] === "string" && value["provider"] !== "";
}

export function isSessionSetSkillsResult(value: unknown): value is SessionSetSkillsResult {
  return (
    isRecord(value) &&
    typeof value["session_id"] === "string" &&
    Array.isArray(value["skills"]) &&
    value["skills"].every((name) => typeof name === "string")
  );
}

export function isMcpToggleResult(value: unknown): value is McpToggleResult {
  return (
    isRecord(value) &&
    typeof value["session_id"] === "string" &&
    Array.isArray(value["mcp_servers"]) &&
    value["mcp_servers"].every((name) => typeof name === "string")
  );
}

export function isMcpToolsResult(value: unknown): value is McpToolsResult {
  return (
    isRecord(value) &&
    typeof value["name"] === "string" &&
    Array.isArray(value["tools"]) &&
    value["tools"].every(
      (tool) => isRecord(tool) && typeof tool["name"] === "string" && typeof tool["description"] === "string",
    )
  );
}

export function isHfSearchResult(value: unknown): value is HfSearchResult {
  return (
    isRecord(value) &&
    Array.isArray(value["repos"]) &&
    value["repos"].every(
      (repo) =>
        isRecord(repo) &&
        typeof repo["id"] === "string" &&
        typeof repo["downloads"] === "number" &&
        typeof repo["likes"] === "number" &&
        typeof repo["gated"] === "boolean" &&
        (repo["updated"] === undefined || repo["updated"] === null || typeof repo["updated"] === "string"),
    )
  );
}

export function isHfFilesResult(value: unknown): value is HfFilesResult {
  return (
    isRecord(value) &&
    typeof value["repo"] === "string" &&
    Array.isArray(value["sizes"]) &&
    value["sizes"].every(
      (size) =>
        isRecord(size) &&
        typeof size["quant"] === "string" &&
        typeof size["size_gb"] === "number" &&
        typeof size["files"] === "number" &&
        typeof size["recommended"] === "boolean" &&
        (size["fit"] === undefined || size["fit"] === null || size["fit"] === "fits" || size["fit"] === "tight" || size["fit"] === "too_big"),
    )
  );
}

export function isOllamaLibraryResult(value: unknown): value is OllamaLibraryResult {
  return (
    isRecord(value) &&
    Array.isArray(value["models"]) &&
    value["models"].every(
      (model) =>
        isRecord(model) &&
        typeof model["name"] === "string" &&
        typeof model["blurb"] === "string" &&
        Array.isArray(model["sizes"]) &&
        model["sizes"].every(
          (size) =>
            isRecord(size) &&
            typeof size["tag"] === "string" &&
            typeof size["size_gb"] === "number" &&
            typeof size["recommended"] === "boolean" &&
            typeof size["installed"] === "boolean" &&
            (size["fit"] === undefined || size["fit"] === null || size["fit"] === "fits" || size["fit"] === "tight" || size["fit"] === "too_big"),
        ),
    )
  );
}

export function isModelProbeResult(value: unknown): value is ModelProbeResult {
  return isRecord(value) && typeof value["ref"] === "string" && typeof value["installed"] === "boolean";
}

/** A `{ref, <flag>: boolean}` result, as model.pull, model.pull_cancel, and model.delete return. */
export function isRefResult(value: unknown, flag: string): boolean {
  return isRecord(value) && typeof value["ref"] === "string" && typeof value[flag] === "boolean";
}

export function isPullProgress(value: unknown): value is ModelPullProgress {
  return isRecord(value) && typeof value["ref"] === "string" && typeof value["status"] === "string";
}

export function isPullDone(value: unknown): value is ModelPullDone {
  return isRecord(value) && typeof value["ref"] === "string" && typeof value["ok"] === "boolean";
}

export function isPullCleanupResult(value: unknown): value is ModelPullCleanupResult {
  return isRecord(value) && typeof value["ref"] === "string" && typeof value["freed_gb"] === "number";
}

export function isCheckProgress(value: unknown): value is ModelCheckProgress {
  return (
    isRecord(value) &&
    typeof value["ref"] === "string" &&
    typeof value["index"] === "number" &&
    typeof value["total"] === "number" &&
    isRecord(value["result"])
  );
}

export function isBenchProgress(value: unknown): value is ModelBenchProgress {
  return (
    isRecord(value) &&
    typeof value["ref"] === "string" &&
    typeof value["index"] === "number" &&
    typeof value["total"] === "number" &&
    isRecord(value["row"]) &&
    Array.isArray(value["row"]["each"])
  );
}

export function isBenchDone(value: unknown): value is ModelBenchDone {
  return (
    isRecord(value) &&
    typeof value["ref"] === "string" &&
    typeof value["ok"] === "boolean" &&
    (value["rows"] === undefined || Array.isArray(value["rows"]))
  );
}

export function isCheckDone(value: unknown): value is ModelCheckDone {
  return isRecord(value) && typeof value["ref"] === "string" && typeof value["ok"] === "boolean";
}

export function isSessionSetModelResult(value: unknown): value is SessionSetModelResult {
  return isRecord(value) && typeof value["session_id"] === "string" && typeof value["model_profile"] === "string";
}

function isOptionValues(value: unknown): boolean {
  return isRecord(value) && Object.values(value).every((item) => typeof item === "number" || typeof item === "string");
}

function isModelMemory(value: unknown): boolean {
  return (
    isRecord(value) &&
    ["ram_gb", "size_gb", "kv_gb_per_1k_tokens", "overhead_gb", "fits_share", "tight_share"].every(
      (key) => typeof value[key] === "number",
    )
  );
}

export function isModelOptionsGetResult(value: unknown): value is ModelOptionsGetResult {
  return (
    isRecord(value) &&
    typeof value["model"] === "string" &&
    Array.isArray(value["options"]) &&
    value["options"].every(
      (row) =>
        isRecord(row) &&
        typeof row["name"] === "string" &&
        typeof row["kind"] === "string" &&
        typeof row["minimum"] === "number" &&
        typeof row["maximum"] === "number" &&
        typeof row["step"] === "number",
    ) &&
    isOptionValues(value["defaults"]) &&
    isOptionValues(value["saved"]) &&
    (value["session"] === undefined || value["session"] === null || isOptionValues(value["session"])) &&
    (value["memory"] === undefined || value["memory"] === null || isModelMemory(value["memory"]))
  );
}

export function isModelOptionsSaved(value: unknown): value is ModelOptionsSaved {
  return isRecord(value) && typeof value["model"] === "string" && isOptionValues(value["saved"]);
}

export function isModelOptionsSetResult(value: unknown): value is ModelOptionsSetResult {
  return isModelOptionsSaved(value);
}

export function isSessionSetOptionsResult(value: unknown): value is SessionSetOptionsResult {
  return isRecord(value) && typeof value["session_id"] === "string" && isOptionValues(value["options"]);
}

export function isSessionCompactResult(value: unknown): value is SessionCompactResult {
  return (
    isRecord(value) &&
    typeof value["before_tokens"] === "number" &&
    typeof value["after_tokens"] === "number" &&
    typeof value["count"] === "number" &&
    (value["window"] === undefined || value["window"] === null || typeof value["window"] === "number") &&
    (value["model"] === undefined || value["model"] === null || typeof value["model"] === "string") &&
    (value["window_from"] === undefined || value["window_from"] === null || typeof value["window_from"] === "number") &&
    (value["window_to"] === undefined || value["window_to"] === null || typeof value["window_to"] === "number")
  );
}

export function isSessionSetChecksResult(value: unknown): value is SessionSetChecksResult {
  return isRecord(value) && typeof value["session_id"] === "string" && typeof value["on"] === "boolean";
}

export function isSessionSetRouteResult(value: unknown): value is SessionSetRouteResult {
  return (
    isRecord(value) &&
    typeof value["session_id"] === "string" &&
    (value["mode"] === "pinned" || value["mode"] === "local" || value["mode"] === "auto")
  );
}

export function isSessionSetPlanResult(value: unknown): value is SessionSetPlanResult {
  return isRecord(value) && typeof value["session_id"] === "string" && typeof value["on"] === "boolean";
}

export function isSessionSetModeResult(value: unknown): value is SessionSetModeResult {
  return (
    isRecord(value) &&
    typeof value["session_id"] === "string" &&
    (value["mode"] === "careful" || value["mode"] === "balanced" || value["mode"] === "autopilot") &&
    typeof value["override"] === "boolean"
  );
}

export function isPermissionsSetModeResult(value: unknown): value is PermissionsSetModeResult {
  return (
    isRecord(value) &&
    (value["mode"] === "careful" || value["mode"] === "balanced" || value["mode"] === "autopilot") &&
    typeof value["path"] === "string"
  );
}

export function isModelSetDefaultResult(value: unknown): value is ModelSetDefaultResult {
  return isRecord(value) && typeof value["default"] === "string";
}

export function isModelStarResult(value: unknown): value is ModelStarResult {
  return isRecord(value) && Array.isArray(value["starred"]) && value["starred"].every((ref) => typeof ref === "string");
}

export function isOllamaSettingsValues(value: unknown): value is OllamaSettingsValues {
  return (
    isRecord(value) &&
    typeof value["start"] === "boolean" &&
    typeof value["idle_stop_minutes"] === "number" &&
    (typeof value["parallel"] === "number" || value["parallel"] === "auto") &&
    typeof value["started_by_golem"] === "boolean" &&
    typeof value["running"] === "boolean"
  );
}

export function isOllamaSettingsSetResult(value: unknown): value is OllamaSettingsSetResult {
  return (
    isRecord(value) &&
    typeof value["ok"] === "boolean" &&
    (value["errors"] === undefined || Array.isArray(value["errors"])) &&
    (value["values"] == null || isOllamaSettingsValues(value["values"]))
  );
}

export function isClaudeHookResult(value: unknown): value is ClaudeHookResult {
  if (!isRecord(value)) return false;
  const decision = value["decision"];
  const message = value["message"];
  return (
    (decision === undefined || decision === null || decision === "allow" || decision === "deny" || decision === "ask") &&
    (message === undefined || message === null || typeof message === "string")
  );
}

export function isClaudeHooksStatusResult(value: unknown): value is ClaudeHooksStatusResult {
  const status = isRecord(value) ? value["status"] : undefined;
  return isRecord(status) && typeof status["installed"] === "boolean";
}

export function isClaudeSettingsResult(value: unknown): value is { settings: ClaudeSettings } {
  return isRecord(value) && isRecord(value["settings"]);
}

export function isModelScoreResetResult(value: unknown): value is ModelScoreResetResult {
  return isRecord(value) && typeof value["ref"] === "string";
}

export function isAuthSetResult(value: unknown): value is AuthSetResult {
  const models = isRecord(value) ? value["models"] : undefined;
  return (
    isRecord(value) &&
    typeof value["provider"] === "string" &&
    (models === undefined || models === null || typeof models === "number")
  );
}

const SETUP_PARTS = new Set(["service", "socket", "config", "engine", "model", "tools", "disk"]);
const SETUP_STATES = new Set(["ok", "warn", "fail"]);

function isSetupRow(value: unknown): value is SetupRow {
  return (
    isRecord(value) &&
    typeof value["name"] === "string" &&
    typeof value["detail"] === "string" &&
    typeof value["part"] === "string" &&
    SETUP_PARTS.has(value["part"]) &&
    typeof value["state"] === "string" &&
    SETUP_STATES.has(value["state"]) &&
    (value["action"] === undefined || value["action"] === null || typeof value["action"] === "string")
  );
}

export function isSetupStatusResult(value: unknown): value is SetupStatusResult {
  return isRecord(value) && Array.isArray(value["rows"]) && value["rows"].every(isSetupRow);
}

function isDirEntry(value: unknown): value is DirEntry {
  return isRecord(value) && typeof value["name"] === "string" && typeof value["path"] === "string" && typeof value["git"] === "boolean";
}

export function isFsListDirsResult(value: unknown): value is FsListDirsResult {
  return (
    isRecord(value) &&
    typeof value["path"] === "string" &&
    typeof value["home"] === "string" &&
    (value["parent"] === undefined || value["parent"] === null || typeof value["parent"] === "string") &&
    Array.isArray(value["entries"]) &&
    value["entries"].every(isDirEntry) &&
    typeof value["truncated"] === "boolean"
  );
}

export function isFsChooseFolderResult(value: unknown): value is FsChooseFolderResult {
  return isRecord(value) && (value["path"] === undefined || value["path"] === null || typeof value["path"] === "string");
}

export function isGitBranchesResult(value: unknown): value is GitBranchesResult {
  return (
    isRecord(value) &&
    (value["current"] === undefined || value["current"] === null || typeof value["current"] === "string") &&
    Array.isArray(value["branches"]) &&
    value["branches"].every((item) => isRecord(item) && typeof item["name"] === "string")
  );
}

export function isFsRevealResult(value: unknown): value is FsRevealResult {
  return isRecord(value);
}

function isGitWorktree(value: unknown): value is GitWorktree {
  return (
    isRecord(value) &&
    typeof value["path"] === "string" &&
    typeof value["main"] === "boolean" &&
    typeof value["agent"] === "boolean" &&
    (value["branch"] === undefined || value["branch"] === null || typeof value["branch"] === "string")
  );
}

export function isGitInfoResult(value: unknown): value is GitInfoResult {
  return (
    isRecord(value) &&
    typeof value["repository"] === "boolean" &&
    typeof value["detached"] === "boolean" &&
    typeof value["changed"] === "number" &&
    (value["branch"] === undefined || value["branch"] === null || typeof value["branch"] === "string") &&
    (value["root"] === undefined || value["root"] === null || typeof value["root"] === "string") &&
    Array.isArray(value["worktrees"]) &&
    value["worktrees"].every(isGitWorktree)
  );
}

function isChangedFile(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value["path"] === "string" &&
    (value["status"] === "created" || value["status"] === "modified" || value["status"] === "deleted") &&
    typeof value["added"] === "number" &&
    typeof value["removed"] === "number" &&
    Array.isArray(value["change_ids"]) &&
    value["change_ids"].every((id) => typeof id === "string") &&
    typeof value["stale"] === "boolean"
  );
}

export function isChangesListResult(value: unknown): value is ChangesListResult {
  return isRecord(value) && Array.isArray(value["files"]) && value["files"].every(isChangedFile);
}

export function isChangesRevertResult(value: unknown): value is ChangesRevertResult {
  return (
    isRecord(value) &&
    Array.isArray(value["reverted"]) &&
    value["reverted"].every((path) => typeof path === "string") &&
    Array.isArray(value["conflicts"]) &&
    value["conflicts"].every(
      (conflict) =>
        isRecord(conflict) && typeof conflict["path"] === "string" && conflict["reason"] === "changed_on_disk",
    )
  );
}

export function isFileReadResult(value: unknown): value is FileReadResult {
  return (
    isRecord(value) &&
    typeof value["path"] === "string" &&
    typeof value["text"] === "string" &&
    typeof value["truncated"] === "boolean" &&
    typeof value["lines"] === "number"
  );
}

export function isFileInfo(value: unknown): value is FileInfo {
  return (
    isRecord(value) &&
    typeof value["id"] === "string" &&
    typeof value["name"] === "string" &&
    typeof value["mime"] === "string" &&
    typeof value["size"] === "number"
  );
}

export function isFileBeginResult(value: unknown): value is FileBeginResult {
  return isRecord(value) && typeof value["upload_id"] === "string";
}

export function isFileChunkResult(value: unknown): value is FileChunkResult {
  return isRecord(value) && typeof value["received"] === "number";
}

export function isFileCommitResult(value: unknown): value is FileCommitResult {
  return isRecord(value) && isFileInfo(value["file"]);
}

export function isFileFetchResult(value: unknown): value is FileFetchResult {
  return isRecord(value) && typeof value["data"] === "string" && typeof value["eof"] === "boolean";
}

export function isFileOutlookResult(value: unknown): value is FileOutlookResult {
  return (
    isRecord(value) &&
    typeof value["model"] === "string" &&
    typeof value["sees"] === "boolean" &&
    (value["files"] === undefined ||
      (Array.isArray(value["files"]) &&
        value["files"].every((item) => isRecord(item) && typeof item["file_id"] === "string" && typeof item["name"] === "string" && typeof item["form"] === "string")))
  );
}

export function isFileUsageResult(value: unknown): value is FileUsageResult {
  return isRecord(value) && typeof value["bytes"] === "number" && typeof value["files"] === "number";
}

export function isFileListResult(value: unknown): value is FileListResult {
  return (
    isRecord(value) &&
    Array.isArray(value["paths"]) &&
    value["paths"].every((path) => typeof path === "string") &&
    typeof value["more"] === "boolean"
  );
}

export function isChangesCommitResult(value: unknown): value is ChangesCommitResult {
  return (
    isRecord(value) &&
    typeof value["ok"] === "boolean" &&
    (value["sha"] === null || typeof value["sha"] === "string") &&
    typeof value["output"] === "string"
  );
}

export function isChangesCommitInfoResult(value: unknown): value is ChangesCommitInfoResult {
  return (
    isRecord(value) &&
    typeof value["repository"] === "boolean" &&
    (value["branch"] === null || typeof value["branch"] === "string") &&
    Array.isArray(value["paths"]) &&
    value["paths"].every((path) => typeof path === "string")
  );
}

export function isKeychainWait(value: unknown): value is KeychainWait {
  return (
    isRecord(value) &&
    typeof value["name"] === "string" &&
    (value["provider"] === undefined || value["provider"] === null || typeof value["provider"] === "string") &&
    typeof value["waiting"] === "boolean"
  );
}

export function isOllamaInstallDone(value: unknown): value is OllamaInstallDone {
  return (
    isRecord(value) &&
    (value["outcome"] === "installed" || value["outcome"] === "failed" || value["outcome"] === "stopped")
  );
}

export function isMcpRemoveResult(value: unknown): value is McpRemoveResult {
  return isRecord(value) && typeof value["name"] === "string" && typeof value["secret"] === "boolean";
}

export function isAuthRemoveResult(value: unknown): value is AuthRemoveResult {
  return isRecord(value) && typeof value["provider"] === "string" && typeof value["removed"] === "boolean";
}

export function isConfigGetResult(value: unknown): value is ConfigGetResult {
  return (
    isRecord(value) &&
    typeof value["config_file"] === "string" &&
    (typeof value["default_model"] === "string" || value["default_model"] === null) &&
    Array.isArray(value["rules"]) &&
    value["rules"].every(
      (rule) =>
        isRecord(rule) &&
        typeof rule["tool"] === "string" &&
        typeof rule["action"] === "string" &&
        typeof rule["source"] === "string",
    )
  );
}

export function isAuthListResult(value: unknown): value is AuthListResult {
  return isRecord(value) && Array.isArray(value["providers"]) && value["providers"].every(isAuthKeyStatus);
}

function isAuthKeyStatus(value: unknown): value is AuthKeyStatus {
  return (
    isRecord(value) &&
    typeof value["provider"] === "string" &&
    typeof value["takes_key"] === "boolean" &&
    typeof value["needs_key"] === "boolean"
  );
}

export function isSessionCreateResult(value: unknown): value is SessionCreateResult {
  return isRecord(value) && typeof value["session_id"] === "string";
}

export function isSessionCloseResult(value: unknown): value is SessionCloseResult {
  return isRecord(value) && typeof value["session_id"] === "string";
}

export function isSessionForkResult(value: unknown): value is SessionForkResult {
  return isRecord(value) && typeof value["session_id"] === "string";
}

export function isSessionAttachResult(value: unknown): value is SessionAttachResult {
  return (
    isRecord(value) && typeof value["session_id"] === "string" && typeof value["last_seq"] === "number"
  );
}

export function isSessionListResult(value: unknown): value is SessionListResult {
  return isRecord(value) && Array.isArray(value["sessions"]) && value["sessions"].every(isSessionSummary);
}

export function isSessionSummary(value: unknown): value is SessionSummary {
  return (
    isRecord(value) &&
    typeof value["session_id"] === "string" &&
    typeof value["model_profile"] === "string" &&
    (value["status"] === "idle" ||
      value["status"] === "running" ||
      value["status"] === "waiting" ||
      value["status"] === "closed") &&
    typeof value["created_at"] === "string" &&
    typeof value["updated_at"] === "string" &&
    typeof value["last_seq"] === "number" &&
    (value["title"] === undefined || value["title"] === null || typeof value["title"] === "string") &&
    (value["cwd"] === undefined || value["cwd"] === null || typeof value["cwd"] === "string")
  );
}

export function isSessionRenameResult(value: unknown): value is SessionRenameResult {
  return isRecord(value) && typeof value["title"] === "string";
}

export function isRunCancelResult(value: unknown): value is RunCancelResult {
  return isRecord(value) && typeof value["cancelled"] === "boolean";
}

export function isHelperStopResult(value: unknown): value is HelperStopResult {
  return isRecord(value) && typeof value["stopped"] === "boolean";
}

export function isHelperApplyResult(value: unknown): value is HelperApplyResult {
  return isRecord(value) && Array.isArray(value["change_ids"]) && value["change_ids"].every((id) => typeof id === "string");
}

export function isHelperRetryResult(value: unknown): value is HelperRetryResult {
  return isRecord(value) && typeof value["helper_id"] === "string" && value["helper_id"] !== "";
}

export function isHelpersRespondResult(value: unknown): value is HelpersRespondResult {
  return isRecord(value) && typeof value["run_id"] === "string" && value["run_id"] !== "";
}

export function isMessageSendResult(value: unknown): value is MessageSendResult {
  return isRecord(value) && typeof value["run_id"] === "string";
}

export function isSessionInspectResult(value: unknown): value is SessionInspectResult {
  return (
    isRecord(value) &&
    typeof value["session_id"] === "string" &&
    typeof value["model_profile"] === "string" &&
    typeof value["message_count"] === "number" &&
    Array.isArray(value["messages"]) &&
    isOptionalString(value["model_provider"]) &&
    isOptionalString(value["model_name"])
  );
}

const SPAN_KINDS = new Set(["run", "model", "tool"]);
const SPAN_STATUSES = new Set(["ok", "failed", "cancelled", "denied", "running"]);

function isTraceSpan(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value["id"] === "string" &&
    typeof value["kind"] === "string" &&
    SPAN_KINDS.has(value["kind"]) &&
    typeof value["name"] === "string" &&
    typeof value["start"] === "string" &&
    typeof value["status"] === "string" &&
    SPAN_STATUSES.has(value["status"]) &&
    (value["children"] === undefined ||
      (Array.isArray(value["children"]) && value["children"].every(isTraceSpan)))
  );
}

function isCostTotals(value: unknown): boolean {
  return (
    isRecord(value) &&
    ["calls", "input", "output", "cost_usd", "saved_usd"].every((key) => typeof value[key] === "number")
  );
}

export function isCostGetResult(value: unknown): value is CostGetResult {
  return (
    isRecord(value) &&
    isCostTotals(value["today"]) &&
    isCostTotals(value["week"]) &&
    (value["session"] == null || isCostTotals(value["session"])) &&
    (value["by_model"] === undefined || Array.isArray(value["by_model"])) &&
    (value["by_day"] === undefined || Array.isArray(value["by_day"]))
  );
}

function isEvalRow(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value["name"] === "string" &&
    ["calls", "input", "output", "cost_usd", "cuts", "clears", "summaries"].every(
      (key) => typeof value[key] === "number",
    )
  );
}

export function isEvalRoutingResult(value: unknown): value is EvalRoutingResult {
  return (
    isRecord(value) &&
    ["days", "sessions", "calls", "skipped"].every((key) => typeof value[key] === "number") &&
    isEvalRow(value["actual"]) &&
    (value["scenarios"] === undefined ||
      (Array.isArray(value["scenarios"]) && value["scenarios"].every(isEvalRow))) &&
    (value["top"] === undefined || Array.isArray(value["top"]))
  );
}

export function isAgentsKeepResult(value: unknown): value is AgentsKeepResult {
  if (!isRecord(value) || typeof value["ok"] !== "boolean") return false;
  if (value["errors"] !== undefined && !Array.isArray(value["errors"])) return false;
  const values = value["values"];
  if (values == null) return true;
  return (
    isRecord(values) &&
    typeof values["keep_days"] === "number" &&
    typeof values["keep_problem_days"] === "number" &&
    (values["delegate"] == null || isDelegateValues(values["delegate"]))
  );
}

const DELEGATE_KEYS = ["read_share", "fill_share", "job_share", "price_ratio"];

function isDelegateValues(value: unknown): boolean {
  return (
    isRecord(value) &&
    DELEGATE_KEYS.every((key) => {
      const number = value[key];
      return (
        isRecord(number) &&
        typeof number["value"] === "number" &&
        typeof number["default"] === "number" &&
        typeof number["is_default"] === "boolean"
      );
    })
  );
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

function isNumberOrNull(value: unknown): boolean {
  return value == null || typeof value === "number";
}

const EVAL_STATES = ["running", "stopped", "done"];
const EVAL_RUN_ENDS = ["completed", "failed", "cancelled", "timeout", "not_run", "running", "pending"];

function isEvalArmUsed(value: unknown): boolean {
  return isRecord(value) && isNonEmptyString(value["name"]) && isNonEmptyString(value["model"]);
}

function isEvalPlanArm(value: unknown): boolean {
  return (
    isRecord(value) &&
    isNonEmptyString(value["name"]) &&
    isNonEmptyString(value["model"]) &&
    (value["kind"] === "local" || value["kind"] === "cloud") &&
    typeof value["window"] === "number" &&
    typeof value["asks"] === "number" &&
    isNumberOrNull(value["needed_gb"]) &&
    isNumberOrNull(value["ram_gb"]) &&
    isNumberOrNull(value["free_gb"]) &&
    isNumberOrNull(value["cost_usd"]) &&
    (value["verdict"] == null || ["fits", "tight", "too_big", "no_room", "unknown"].includes(String(value["verdict"])))
  );
}

function isEvalRun(value: unknown): boolean {
  return (
    isRecord(value) &&
    isNonEmptyString(value["arm"]) &&
    isNonEmptyString(value["ask"]) &&
    (value["mode"] === "on" || value["mode"] === "off") &&
    EVAL_RUN_ENDS.includes(String(value["end"])) &&
    isNumberOrNull(value["quality"]) &&
    isNumberOrNull(value["seconds"]) &&
    isNumberOrNull(value["window_left"]) &&
    isNumberOrNull(value["helpers_started"])
  );
}

function isEvalProposal(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value["pairs"] === "number" &&
    typeof value["wins"] === "number" &&
    Array.isArray(value["numbers"]) &&
    value["numbers"].every(
      (n) =>
        isRecord(n) &&
        DELEGATE_KEYS.includes(String(n["key"])) &&
        typeof n["current"] === "number" &&
        typeof n["measured"] === "boolean" &&
        isNumberOrNull(n["proposed"]),
    )
  );
}

function isEvalMeasurement(value: unknown): boolean {
  return (
    isRecord(value) &&
    isNonEmptyString(value["id"]) &&
    isNonEmptyString(value["started_at"]) &&
    EVAL_STATES.includes(String(value["state"])) &&
    Array.isArray(value["arms"]) &&
    value["arms"].every(isEvalArmUsed) &&
    Array.isArray(value["runs"]) &&
    value["runs"].every(isEvalRun) &&
    (value["proposal"] == null || isEvalProposal(value["proposal"]))
  );
}

function isEvalSummary(value: unknown): boolean {
  return (
    isRecord(value) &&
    isNonEmptyString(value["id"]) &&
    EVAL_STATES.includes(String(value["state"])) &&
    typeof value["runs_played"] === "number" &&
    typeof value["runs_total"] === "number" &&
    Array.isArray(value["arms"]) &&
    value["arms"].every(isEvalArmUsed)
  );
}

export function isEvalsPlanResult(value: unknown): value is EvalsPlanResult {
  return isRecord(value) && Array.isArray(value["arms"]) && value["arms"].every(isEvalPlanArm);
}

export function isEvalsStartResult(value: unknown): value is EvalsStartResult {
  return isRecord(value) && isNonEmptyString(value["id"]);
}

export function isEvalsResumeResult(value: unknown): value is EvalsResumeResult {
  return isRecord(value) && isNonEmptyString(value["id"]);
}

export function isEvalsStopResult(value: unknown): value is EvalsStopResult {
  return isRecord(value) && typeof value["stopped"] === "boolean";
}

export function isEvalsDeleteResult(value: unknown): value is EvalsDeleteResult {
  return isRecord(value) && typeof value["deleted"] === "boolean";
}

export function isEvalsListResult(value: unknown): value is EvalsListResult {
  return isRecord(value) && (value["measurements"] === undefined || (Array.isArray(value["measurements"]) && value["measurements"].every(isEvalSummary)));
}

export function isEvalsGetResult(value: unknown): value is EvalsGetResult {
  return isRecord(value) && isEvalMeasurement(value["measurement"]);
}

const EVAL_WAYS = ["chat", "analyst"];
const EVAL_WHO = ["chat", "analyst", "both"];

function isEvalDataQuestion(value: unknown): boolean {
  return (
    isRecord(value) &&
    isNonEmptyString(value["name"]) &&
    isNonEmptyString(value["category"]) &&
    isNonEmptyString(value["text"]) &&
    isNonEmptyString(value["source"]) &&
    ["number", "text", "list", "refusal"].includes(String(value["kind"])) &&
    (value["expected"] === undefined || (Array.isArray(value["expected"]) && value["expected"].every((e) => typeof e === "string")))
  );
}

function isEvalDataScore(value: unknown): boolean {
  return (
    isRecord(value) &&
    isNonEmptyString(value["arm"]) &&
    EVAL_WAYS.includes(String(value["way"])) &&
    typeof value["right"] === "number" &&
    typeof value["total"] === "number"
  );
}

function isEvalDataQuery(value: unknown): boolean {
  return isRecord(value) && typeof value["sql"] === "string" && isNumberOrNull(value["rows"]);
}

function isEvalDataRun(value: unknown): boolean {
  return (
    isRecord(value) &&
    isNonEmptyString(value["arm"]) &&
    isNonEmptyString(value["question"]) &&
    EVAL_WAYS.includes(String(value["way"])) &&
    EVAL_RUN_ENDS.includes(String(value["end"])) &&
    (value["right"] == null || typeof value["right"] === "boolean") &&
    isNumberOrNull(value["seconds"]) &&
    (value["queries"] === undefined || (Array.isArray(value["queries"]) && value["queries"].every(isEvalDataQuery)))
  );
}

function isEvalDataChange(value: unknown): boolean {
  return (
    isRecord(value) &&
    isNonEmptyString(value["arm"]) &&
    EVAL_WAYS.includes(String(value["way"])) &&
    isNonEmptyString(value["against"]) &&
    isNonEmptyString(value["against_at"]) &&
    typeof value["before_right"] === "number" &&
    typeof value["before_total"] === "number" &&
    Array.isArray(value["worse"]) &&
    Array.isArray(value["better"])
  );
}

function isEvalDataSummary(value: unknown): boolean {
  return (
    isRecord(value) &&
    isNonEmptyString(value["id"]) &&
    EVAL_STATES.includes(String(value["state"])) &&
    EVAL_WHO.includes(String(value["who"])) &&
    typeof value["runs_played"] === "number" &&
    typeof value["runs_total"] === "number" &&
    Array.isArray(value["arms"]) &&
    value["arms"].every(isEvalArmUsed) &&
    (value["scores"] === undefined || (Array.isArray(value["scores"]) && value["scores"].every(isEvalDataScore)))
  );
}

function isEvalDataMeasurement(value: unknown): boolean {
  return (
    isRecord(value) &&
    isNonEmptyString(value["id"]) &&
    isNonEmptyString(value["started_at"]) &&
    EVAL_STATES.includes(String(value["state"])) &&
    EVAL_WHO.includes(String(value["who"])) &&
    Array.isArray(value["arms"]) &&
    value["arms"].every(isEvalArmUsed) &&
    Array.isArray(value["questions"]) &&
    value["questions"].every(isEvalDataQuestion) &&
    Array.isArray(value["runs"]) &&
    value["runs"].every(isEvalDataRun) &&
    (value["scores"] === undefined || (Array.isArray(value["scores"]) && value["scores"].every(isEvalDataScore))) &&
    (value["changes"] === undefined || (Array.isArray(value["changes"]) && value["changes"].every(isEvalDataChange)))
  );
}

export function isEvalsDataPlanResult(value: unknown): value is EvalsDataPlanResult {
  return (
    isRecord(value) &&
    Array.isArray(value["arms"]) &&
    value["arms"].every(isEvalPlanArm) &&
    (value["questions"] === undefined || (Array.isArray(value["questions"]) && value["questions"].every(isEvalDataQuestion)))
  );
}

export function isEvalsDataListResult(value: unknown): value is EvalsDataListResult {
  return isRecord(value) && (value["measurements"] === undefined || (Array.isArray(value["measurements"]) && value["measurements"].every(isEvalDataSummary)));
}

export function isEvalsDataGetResult(value: unknown): value is EvalsDataGetResult {
  return isRecord(value) && isEvalDataMeasurement(value["measurement"]);
}

export function isEvalsDataPinResult(value: unknown): value is EvalsDataPinResult {
  return isRecord(value) && typeof value["pinned"] === "boolean";
}

export function isEvalsApplyResult(value: unknown): value is EvalsApplyResult {
  return isAgentsKeepLike(value);
}

function isAgentsKeepLike(value: unknown): boolean {
  return isRecord(value) && typeof value["ok"] === "boolean" && (value["values"] == null || isAgentsKeepResult({ ok: true, values: value["values"] }));
}

export function isEvalStarted(value: unknown): value is EvalStarted {
  return (
    isRecord(value) &&
    isNonEmptyString(value["id"]) &&
    typeof value["total"] === "number" &&
    Array.isArray(value["arms"]) &&
    value["arms"].every(isEvalArmUsed)
  );
}

export function isEvalProgress(value: unknown): value is EvalProgress {
  return (
    isRecord(value) &&
    isNonEmptyString(value["id"]) &&
    typeof value["index"] === "number" &&
    typeof value["total"] === "number" &&
    isNonEmptyString(value["arm"]) &&
    isNonEmptyString(value["ask"]) &&
    (value["mode"] === "on" || value["mode"] === "off") &&
    ["running", "completed", "failed", "cancelled", "timeout"].includes(String(value["state"])) &&
    typeof value["elapsed"] === "number" &&
    isNumberOrNull(value["memory_used_gb"]) &&
    isNumberOrNull(value["memory_total_gb"])
  );
}

export function isEvalEnded(value: unknown): value is EvalEnded {
  return isRecord(value) && isNonEmptyString(value["id"]) && (value["state"] === "stopped" || value["state"] === "done");
}

function isAgentInfoLike(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value["name"] === "string" &&
    typeof value["description"] === "string" &&
    typeof value["origin"] === "string" &&
    typeof value["wish"] === "string"
  );
}

export function isAgentsCopyResult(value: unknown): value is AgentsCopyResult {
  return isAgentInfoLike(value);
}

export function isAgentsSaveResult(value: unknown): value is AgentsSaveResult {
  if (!isRecord(value) || typeof value["ok"] !== "boolean") return false;
  const problems = value["problems"];
  if (
    problems !== undefined &&
    !(
      Array.isArray(problems) &&
      problems.every(
        (p) => isRecord(p) && typeof p["message"] === "string" && (p["line"] == null || typeof p["line"] === "number"),
      )
    )
  ) {
    return false;
  }
  return value["agent"] == null || isAgentInfoLike(value["agent"]);
}

export function isAgentsDeleteResult(value: unknown): value is AgentsDeleteResult {
  return isRecord(value) && (value["agent"] == null || isAgentInfoLike(value["agent"]));
}

export function isChatValues(value: unknown): value is ChatValues {
  return (
    isRecord(value) &&
    Array.isArray(value["instructions"]) &&
    typeof value["plan_first"] === "boolean" &&
    (value["mode"] === "careful" || value["mode"] === "balanced" || value["mode"] === "autopilot")
  );
}

export function isChatSetResult(value: unknown): value is ChatSetResult {
  return (
    isRecord(value) &&
    typeof value["ok"] === "boolean" &&
    (value["errors"] === undefined || Array.isArray(value["errors"])) &&
    (value["values"] == null || isChatValues(value["values"]))
  );
}

export function isChatPromptResult(value: unknown): value is ChatPromptResult {
  return (
    isRecord(value) &&
    (typeof value["model"] === "string" || value["model"] === null) &&
    typeof value["tools_tokens"] === "number" &&
    typeof value["total_tokens"] === "number" &&
    Array.isArray(value["parts"]) &&
    value["parts"].every((part) => isRecord(part) && typeof part["name"] === "string" && typeof part["text"] === "string" && typeof part["tokens"] === "number")
  );
}

export function isChatDraftResult(value: unknown): value is ChatDraftResult {
  return isRecord(value) && typeof value["model"] === "string" && Array.isArray(value["lines"]) && value["lines"].every((line) => typeof line === "string");
}

export function isChatSuggestionsResult(value: unknown): value is ChatSuggestionsResult {
  return (
    isRecord(value) &&
    typeof value["needs_local_model"] === "boolean" &&
    (typeof value["updated"] === "string" || value["updated"] === null) &&
    Array.isArray(value["suggestions"]) &&
    value["suggestions"].every((item) => isRecord(item) && typeof item["line"] === "string" && typeof item["reason"] === "string" && (item["source"] === "memory" || item["source"] === "chats"))
  );
}

export function isChatSuggestionDismissResult(value: unknown): value is ChatSuggestionDismissResult {
  return isRecord(value) && typeof value["ok"] === "boolean";
}

export function isNotificationsValues(value: unknown): value is NotificationsValues {
  return (
    isRecord(value) &&
    typeof value["needs_you"] === "boolean" &&
    typeof value["failed"] === "boolean" &&
    typeof value["finished"] === "boolean" &&
    (value["open_in"] === "web" || value["open_in"] === "terminal") &&
    typeof value["terminal_app"] === "string" &&
    Array.isArray(value["terminal_apps"])
  );
}

export function isNotificationsSetResult(value: unknown): value is NotificationsSetResult {
  return (
    isRecord(value) &&
    typeof value["ok"] === "boolean" &&
    (value["errors"] === undefined || Array.isArray(value["errors"])) &&
    (value["values"] == null || isNotificationsValues(value["values"]))
  );
}

export function isNotifyTestResult(value: unknown): value is NotifyTestResult {
  return isRecord(value) && typeof value["posted"] === "boolean" && typeof value["mechanism"] === "string";
}

export function isRoutingGetResult(value: unknown): value is RoutingGetResult {
  return (
    isRecord(value) &&
    ["routing", "ladder", "roles", "budget", "context", "picked"].every((key) => isRecord(value[key])) &&
    Array.isArray((value["routing"] as Record<string, unknown>)["local_only"])
  );
}

export function isRoutingSetResult(value: unknown): value is RoutingSetResult {
  return (
    isRecord(value) &&
    typeof value["ok"] === "boolean" &&
    (value["errors"] === undefined || Array.isArray(value["errors"])) &&
    (value["values"] == null || isRoutingGetResult(value["values"]))
  );
}

export function isTraceGetResult(value: unknown): value is TraceGetResult {
  return (
    isRecord(value) &&
    typeof value["session_id"] === "string" &&
    Array.isArray(value["runs"]) &&
    value["runs"].every(isTraceSpan)
  );
}

export function isTraceSpanResult(value: unknown): value is TraceSpanResult {
  return (
    isRecord(value) &&
    isTraceSpan(value["span"]) &&
    Array.isArray(value["messages"]) &&
    isOptionalString(value["system_prompt"]) &&
    isOptionalString(value["result"]) &&
    isOptionalString(value["artifact_id"])
  );
}

export function isDaemonStatus(value: unknown): value is DaemonStatus {
  return (
    isRecord(value) &&
    typeof value["pid"] === "number" &&
    typeof value["version"] === "string" &&
    typeof value["protocol_major"] === "number" &&
    typeof value["protocol_minor"] === "number" &&
    typeof value["uptime_seconds"] === "number" &&
    (value["state"] === "running" || value["state"] === "draining") &&
    isOptionalString(value["model_profile"]) &&
    isOptionalString(value["model_provider"]) &&
    isOptionalString(value["model_name"])
  );
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === "string" && value.length > 0);
}

export function isRuntimeName(value: unknown): value is "node" | "uv" {
  return value === "node" || value === "uv";
}

export function isRuntimeInstallDone(value: unknown): value is RuntimeInstallDone {
  return isRecord(value) && isRuntimeName(value["name"]) && typeof value["ok"] === "boolean";
}

const TEST_STEPS = new Set(["resolve", "spawn", "connect", "initialize", "tools", "ping"]);
const STEP_STATES = new Set(["running", "ok", "failed", "skipped"]);

function isTestStep(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value["step"] === "string" &&
    TEST_STEPS.has(value["step"]) &&
    typeof value["state"] === "string" &&
    STEP_STATES.has(value["state"])
  );
}

export function isMcpTestProgress(value: unknown): value is McpTestProgress {
  return isRecord(value) && typeof value["test_id"] === "string" && isTestStep(value);
}

export function isMcpTestResult(value: unknown): value is McpTestResult {
  return (
    isRecord(value) &&
    typeof value["test_id"] === "string" &&
    typeof value["ok"] === "boolean" &&
    Array.isArray(value["steps"]) &&
    value["steps"].every(isTestStep)
  );
}

function isLogLine(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value["ts"] === "number" &&
    (value["kind"] === "stderr" || value["kind"] === "event") &&
    typeof value["text"] === "string"
  );
}

export function isMcpCallResult(value: unknown): value is McpCallResult {
  return isRecord(value) && typeof value["text"] === "string" && typeof value["is_error"] === "boolean";
}

export function isMcpLogsResult(value: unknown): value is McpLogsResult {
  return (
    isRecord(value) &&
    typeof value["name"] === "string" &&
    Array.isArray(value["lines"]) &&
    value["lines"].every(isLogLine)
  );
}

export function isMcpServerLog(value: unknown): value is McpServerLog {
  return (
    isRecord(value) &&
    typeof value["name"] === "string" &&
    Array.isArray(value["lines"]) &&
    value["lines"].every(isLogLine)
  );
}

export function isConfigRawGetResult(value: unknown): value is ConfigRawGetResult {
  return (
    isRecord(value) &&
    typeof value["path"] === "string" &&
    typeof value["text"] === "string" &&
    typeof value["exists"] === "boolean" &&
    (value["mtime_ns"] === null || value["mtime_ns"] === undefined || typeof value["mtime_ns"] === "number")
  );
}

export function isConfigRawResult(value: unknown): value is ConfigRawResult {
  return (
    isRecord(value) &&
    typeof value["ok"] === "boolean" &&
    (value["errors"] === undefined || Array.isArray(value["errors"])) &&
    (value["restart_needed"] === undefined || Array.isArray(value["restart_needed"]))
  );
}

function isImportCandidate(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value["key"] === "string" &&
    typeof value["name"] === "string" &&
    typeof value["original_name"] === "string" &&
    isRecord(value["config"])
  );
}

export function isMcpImportScanResult(value: unknown): value is McpImportScanResult {
  return (
    isRecord(value) &&
    typeof value["scan_id"] === "string" &&
    Array.isArray(value["sources"]) &&
    value["sources"].every(
      (source) =>
        isRecord(source) &&
        typeof source["id"] === "string" &&
        typeof source["label"] === "string" &&
        Array.isArray(source["candidates"]) &&
        source["candidates"].every(isImportCandidate),
    )
  );
}

export function isMcpImportApplyResult(value: unknown): value is McpImportApplyResult {
  return (
    isRecord(value) &&
    Array.isArray(value["added"]) &&
    value["added"].every(isMcpServer) &&
    (value["failed"] === undefined ||
      (Array.isArray(value["failed"]) &&
        value["failed"].every((each) => isRecord(each) && typeof each["key"] === "string" && typeof each["error"] === "string")))
  );
}

export function isMcpServerDetail(value: unknown): value is McpServerDetail {
  return (
    isRecord(value) &&
    isMcpServer(value["server"]) &&
    isRecord(value["config"]) &&
    typeof value["path"] === "string" &&
    (value["scope"] === "user" || value["scope"] === "project") &&
    Array.isArray(value["secrets"])
  );
}

export function isMcpCatalogResult(value: unknown): value is McpCatalogResult {
  return (
    isRecord(value) &&
    Array.isArray(value["entries"]) &&
    value["entries"].every(
      (entry) =>
        isRecord(entry) &&
        typeof entry["id"] === "string" &&
        typeof entry["name"] === "string" &&
        typeof entry["title"] === "string" &&
        typeof entry["description"] === "string",
    )
  );
}

export function isRoutineUpdateResult(value: unknown): value is RoutineUpdateResult {
  return isRecord(value) && isRoutineInfo(value["routine"]);
}

const PAIR_STATES = new Set(["waiting", "words", "paired", "expired", "refused"]);

export function isDeviceInfo(value: unknown): value is DeviceInfo {
  return (
    isRecord(value) &&
    typeof value["id"] === "string" &&
    typeof value["name"] === "string" &&
    typeof value["paired_at"] === "string" &&
    (value["last_seen"] === undefined || value["last_seen"] === null || typeof value["last_seen"] === "string") &&
    (value["revoked_at"] === undefined || value["revoked_at"] === null || typeof value["revoked_at"] === "string") &&
    (value["rules"] === undefined || typeof value["rules"] === "number")
  );
}

export function isDeviceListResult(value: unknown): value is DeviceListResult {
  return isRecord(value) && Array.isArray(value["devices"]) && value["devices"].every(isDeviceInfo);
}

export function isDevicePairBeginResult(value: unknown): value is DevicePairBeginResult {
  return isRecord(value) && typeof value["pair"] === "string" && typeof value["uri"] === "string" && typeof value["expires_at"] === "number";
}

export function isDevicePairConfirmResult(value: unknown): value is DevicePairConfirmResult {
  return isRecord(value) && (value["device"] === undefined || value["device"] === null || isDeviceInfo(value["device"]));
}

export function isDeviceRenameResult(value: unknown): value is DeviceRenameResult {
  return isRecord(value) && isDeviceInfo(value["device"]);
}

export function isDeviceRevokeResult(value: unknown): value is DeviceRevokeResult {
  return (
    isRecord(value) &&
    isDeviceInfo(value["device"]) &&
    typeof value["revoked"] === "boolean" &&
    Array.isArray(value["rules"]) &&
    value["rules"].every((r) => isRecord(r) && typeof r["rule"] === "string" && typeof r["at"] === "string")
  );
}

export function isDevicePairChanged(value: unknown): value is DevicePairChanged {
  return (
    isRecord(value) &&
    typeof value["pair"] === "string" &&
    typeof value["state"] === "string" &&
    PAIR_STATES.has(value["state"]) &&
    (value["words"] === undefined || value["words"] === null || (Array.isArray(value["words"]) && value["words"].every((w) => typeof w === "string"))) &&
    (value["device"] === undefined || value["device"] === null || (isRecord(value["device"]) && typeof value["device"]["id"] === "string" && typeof value["device"]["name"] === "string"))
  );
}
