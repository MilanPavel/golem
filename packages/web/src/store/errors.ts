import { ASK_CANCELLED, BRANCH_SWITCH_FAILED, HELPER_CONFLICT, MODEL_NOT_CONFIGURED, NOT_A_REPO, RpcError, SESSION_BUSY } from "@golem/client";
import { NO_MODEL_NOTICE, noModelChosen } from "@golem/view";

const INVALID_PARAMS = -32602;

export const SESSION_BUSY_TEXT = "golem is still answering. Stop it first, or wait.";

const NOT_LOCAL = -32022;
const UNSUPPORTED = -32023;
const DIALOG_BUSY = -32024;

/** One short line for a folder dialog that did not open. */
export function folderDialogErrorText(error: unknown): string {
  if (error instanceof RpcError) {
    if (error.code === NOT_LOCAL || error.code === UNSUPPORTED) return "The folder dialog is not available here. Type a path above.";
    if (error.code === DIALOG_BUSY) return "A folder dialog is already open on your Mac.";
    return error.message;
  }
  return error instanceof Error && error.message !== "" ? error.message : "The folder dialog did not open.";
}

/** One short line for a folder that did not open in Finder. */
export function revealErrorText(error: unknown): string {
  if (error instanceof RpcError) {
    if (error.code === NOT_LOCAL || error.code === UNSUPPORTED) return "Finder is not available here. It opens only on the Mac that runs golem.";
    return error.message;
  }
  return error instanceof Error && error.message !== "" ? error.message : "The folder did not open in Finder.";
}

/** The daemon refused a call's parameters, such as a folder that is not absolute or does not exist. */
/** True when an ask to golem was stopped (`workflow.propose.cancel`): not a failure, so nothing is said about it. */
export function isAskCancelled(error: unknown): boolean {
  return error instanceof RpcError && error.code === ASK_CANCELLED;
}

export function isInvalidParams(error: unknown): error is RpcError {
  return error instanceof RpcError && error.code === INVALID_PARAMS;
}

/** The daemon refused a new session's model: it does not resolve, or its provider has no key. */
export function isModelRefused(error: unknown): error is RpcError {
  return error instanceof RpcError && error.code === MODEL_NOT_CONFIGURED;
}

/** The daemon could not switch the folder to the branch a new session asked for. The message is git's own. */
export function isBranchRefused(error: unknown): error is RpcError {
  return error instanceof RpcError && (error.code === BRANCH_SWITCH_FAILED || error.code === NOT_A_REPO);
}

/** The daemon refused a message because no model was ever chosen: the welcome page picks one. */
export function isNoModelChosen(error: unknown): boolean {
  return error instanceof RpcError && noModelChosen(error.code, error.message, MODEL_NOT_CONFIGURED);
}

/** One short line for a message that could not be sent. */
export function sendErrorText(error: unknown): string {
  if (isNoModelChosen(error)) {
    return NO_MODEL_NOTICE;
  }
  if (error instanceof RpcError) {
    return error.code === SESSION_BUSY ? SESSION_BUSY_TEXT : error.message;
  }
  return error instanceof Error && error.message !== "" ? error.message : "Could not send the message.";
}

/** One short line for a session action (rename, fork, close) the daemon refused or could not reach. */
export function actionErrorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message !== "" ? error.message : fallback;
}

/** `helper.apply` found a file that changed in the project since the worker copied it. Its path, or "" when the daemon names none. Null for any other error. */
export function helperConflictPath(error: unknown): string | null {
  if (!(error instanceof RpcError) || error.code !== HELPER_CONFLICT) return null;
  const path = error.data?.["path"];
  return typeof path === "string" ? path : "";
}

/** The daemon's reasons for a refused group name, in plain words. */
const GROUP_NAME_WORDS: Record<string, string> = {
  name_blank: "Give the group a name.",
  name_too_long: "Use 60 letters or fewer.",
  name_taken: "You already have a group with that name.",
  group_not_found: "That group is gone.",
};

export function groupErrorText(error: unknown, fallback: string): string {
  if (error instanceof RpcError) {
    const reason = error.data?.["reason"];
    if (typeof reason === "string" && GROUP_NAME_WORDS[reason] !== undefined) return GROUP_NAME_WORDS[reason];
  }
  return error instanceof Error && error.message !== "" ? error.message : fallback;
}
