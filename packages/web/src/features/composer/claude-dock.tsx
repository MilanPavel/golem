import { contextSummary, MODE_LABEL } from "@golem/view";
import { useMutation } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { actionErrorText } from "../../store/errors.ts";
import { useNavigate, usePageActions, useSession, useSessionList } from "../../store/page-context.tsx";
import { Button } from "../../ui/button.tsx";
import { Code } from "../../ui/code.tsx";
import { CopyIcon, EyeIcon, FolderIcon, ShieldIcon } from "../../ui/icons.tsx";
import { SourceIcon } from "../../ui/source-icon.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../ui/tooltip.tsx";
import { cn } from "../../ui/cn.ts";
import { claudeOf, inTerminal, originWhen, type ClaudeSession } from "../sessions/claude-session.ts";
import { folderName } from "../sessions/folder.ts";
import { ContinueDock } from "./continue-dock.tsx";

const STATE_WORDS: Record<ClaudeSession["live"], string> = {
  working: "working",
  waiting: "waiting for you",
  idle: "idle",
  ended: "ended",
};

export const COPY_SOON = "Copying a Claude Code session into a golem chat is not ready yet.";

function Chip({ children }: { children: ReactNode }) {
  return <span className="flex min-w-0 items-center gap-1.5 rounded-md border border-line px-2 py-1 text-xs text-muted">{children}</span>;
}

export type ClaudeDockProps = {
  claude: ClaudeSession;
  model: string | null;
  folder: string | null;
  /** `84.2K / 200K`, or null while unknown. */
  context: string | null;
  /** The permission mode, in words. */
  mode: string | null;
  /** Copies the session into a golem chat. Without it the button is off and says why. */
  onCopy?: () => void;
  /** Why the last copy or continue failed, in the daemon's words. */
  error?: string | null;
};

/**
 * The bottom of a Claude Code session: its state, and in place of the composer a dashed box. golem
 * only reads these sessions, so the box says where to go on and offers a copy into a golem chat.
 */
export function ClaudeDockView({ claude, model, folder, context, mode, onCopy, error = null }: ClaudeDockProps) {
  const live = inTerminal(claude);
  const state = STATE_WORDS[claude.live];
  return (
    <div data-dock="claude" className="flex flex-col gap-2">
      <p className={cn("flex items-center gap-2 px-1 text-sm", claude.live === "waiting" ? "text-wait" : "text-muted")}>
        <SourceIcon source="claude-code" state={claude.live} />
        <b className="font-medium text-ink">{state}</b>
        <span className="text-faint">{live ? (folder === null ? "· in a terminal" : `· in a terminal · ${folder}`) : "· read-only"}</span>
      </p>
      <section aria-label="Open in a terminal" className="flex flex-col gap-3 rounded-lg border border-dashed border-line-strong px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <EyeIcon className="size-4 shrink-0 text-muted" />
          <p className="min-w-0 flex-1 text-sm text-muted">
            {live ? "Open in a terminal. golem shows it, and keeps up as it goes." : "This session ended in Claude Code. golem shows its history."}
          </p>
          <Tooltip>
            <TooltipTrigger asChild>
              <span tabIndex={onCopy === undefined ? 0 : undefined}>
                <Button size="sm" disabled={onCopy === undefined} onClick={onCopy}>
                  <CopyIcon className="size-3.5" />
                  Copy to a golem chat
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent>{onCopy === undefined ? COPY_SOON : "Starts a golem chat with this history. Claude Code's session stays as it is."}</TooltipContent>
          </Tooltip>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {model === null ? null : (
            <Chip>
              <SourceIcon source="claude-code" />
              <Code tone="inherit" className="truncate">
                {model}
              </Code>
            </Chip>
          )}
          {folder === null ? null : (
            <Chip>
              <FolderIcon className="size-3 shrink-0" />
              {folder}
            </Chip>
          )}
          <span className="flex-1" />
          {context === null ? null : <span className="text-xs text-muted">{context}</span>}
          {mode === null ? null : (
            <Chip>
              <ShieldIcon className="size-3 shrink-0" />
              {mode}
            </Chip>
          )}
        </div>
      </section>
      {error === null ? null : (
        <p role="alert" className="px-1 text-xs text-deny">
          {error}
        </p>
      )}
    </div>
  );
}

/** The dock of a Claude Code session, read from the session list and the mirrored events. */
export function ClaudeDock({ sessionId, golemModel = null }: { sessionId: string; golemModel?: ReactNode }) {
  const actions = usePageActions();
  const navigate = useNavigate();
  const copy = useMutation({
    mutationFn: async () => {
      navigate(`/s/${await actions.continueClaude(sessionId, "", "golem")}`);
    },
  });
  const summary = useSessionList().find((session) => session.session_id === sessionId);
  const claude = claudeOf(summary);
  const model = useSession(sessionId, (view) => view.model?.name ?? null);
  const cwd = useSession(sessionId, (view) => view.cwd);
  const last = useSession(sessionId, (view) => view.context.last);
  const own = useSession(sessionId, (view) => view.chat.permissionMode);
  if (claude === null) return null;
  const path = summary?.cwd ?? claude.cwd ?? cwd ?? null;
  const shownModel = model ?? (summary?.model_profile === "default" ? null : (summary?.model_profile ?? null));
  const folder = path === null ? null : folderName(path);
  const context = last === null ? null : contextSummary(last.used, last.window, last.windowEstimated);
  const mode = own === null ? null : MODE_LABEL[own];
  if (!inTerminal(claude) && summary !== undefined) {
    return (
      <ContinueDock
        sessionId={sessionId}
        claude={claude}
        state={originWhen(claude, summary.created_at, summary.updated_at)}
        model={shownModel}
        folder={folder}
        context={context}
        claudeMode={mode}
        golemModel={golemModel}
      />
    );
  }
  return (
    <ClaudeDockView
      claude={claude}
      model={shownModel}
      folder={folder}
      context={context}
      mode={mode}
      onCopy={() => copy.mutate()}
      error={copy.error === null ? null : actionErrorText(copy.error, "Could not copy the session.")}
    />
  );
}
