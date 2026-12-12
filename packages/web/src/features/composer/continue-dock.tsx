import { MODE_LABEL } from "@golem/view";
import { useMutation } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { useConnection } from "../../store/connection-context.tsx";
import { actionErrorText } from "../../store/errors.ts";
import { useClaudeSettings, useDraft, useDraftFiles, useDraftPastes, useNavigate, useNewSessionModel, usePageActions } from "../../store/page-context.tsx";
import { cn } from "../../ui/cn.ts";
import { Code } from "../../ui/code.tsx";
import { FolderIcon, ShieldIcon } from "../../ui/icons.tsx";
import { SourceIcon } from "../../ui/source-icon.tsx";
import { Segmented } from "../settings/notifications-section.tsx";
import type { ClaudeSession } from "../sessions/claude-session.ts";
import { BAR_CHIP, ICON_UNDER_500 } from "./composer-bar.ts";
import { Composer } from "./composer.tsx";
import { browserHistory } from "./history.ts";
import { useSessionMode } from "./mode-chip.tsx";

export type ContinueVia = "claude-code" | "golem";

const CHOICES: readonly { value: ContinueVia; label: string }[] = [
  { value: "claude-code", label: "Claude Code" },
  { value: "golem", label: "golem" },
];

/** Where the switch starts: the session's last choice, else the setting, else Claude Code. */
export function startingVia(last: ContinueVia | null | undefined, setting: ContinueVia | null | undefined): ContinueVia {
  return last ?? setting ?? "claude-code";
}

const STATE_NOTE: Record<ContinueVia, string> = {
  "claude-code": "· your reply continues the same Claude Code session",
  golem: "· your reply starts a new golem chat with this history",
};

/** A chip that shows a fact and cannot be changed. */
function FixedChip({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <span {...(title === undefined ? {} : { title })} className={cn(BAR_CHIP, "cursor-default hover:bg-transparent hover:text-muted")}>
      {children}
    </span>
  );
}

export type ContinueDockViewProps = {
  /** The switch's value. */
  via: ContinueVia;
  onVia: (via: ContinueVia) => void;
  /** `ended 11:58`, in the state line. */
  state: string;
  model: string | null;
  folder: string | null;
  context: string | null;
  /** Claude Code's permission mode, for the Claude Code side. */
  claudeMode: string | null;
  /** The golem side: the model chip and the mode, which stand in for Claude Code's. */
  golemModel: ReactNode;
  golemMode: string | null;
  text: string;
  onTextChange: (text: string) => void;
  pastes: Parameters<typeof Composer>[0]["pastes"];
  onPastesChange: Parameters<typeof Composer>[0]["onPastesChange"];
  onSend: (text: string, files?: readonly string[]) => Promise<unknown>;
  /** The pictures of the draft. Only the golem side takes them: Claude Code gets text. */
  draftFiles?: Parameters<typeof Composer>[0]["draftFiles"];
  pending?: boolean;
  /** The daemon's reason for the last refusal. */
  error: string | null;
  disabledReason: string | null;
};

/**
 * The bottom of an ended Claude Code session: a switch for where the reply goes, and the composer
 * dressed for that choice. Claude Code runs `claude -p --resume` in the folder, so its model and mode
 * are Claude Code's and fixed here. golem starts a chat, with golem's own model and mode.
 */
export function ContinueDockView(props: ContinueDockViewProps) {
  const { via, folder, model } = props;
  const claude = via === "claude-code";
  return (
    <div data-dock="continue" className="flex flex-col gap-2">
      <p className="flex items-center gap-2 px-1 text-sm text-muted">
        {claude ? <SourceIcon source="claude-code" /> : null}
        <b className="font-medium text-ink">{props.state}</b>
        <span className="text-faint">{STATE_NOTE[via]}</span>
      </p>
      <div className="flex items-center gap-2 px-1 text-sm text-muted">
        <span id="continue-in">Continue in</span>
        <Segmented
          label="Continue in"
          choices={CHOICES.map((item) => item.label)}
          checked={CHOICES.find((item) => item.value === via)?.label ?? ""}
          onPick={(label) => {
            const next = CHOICES.find((item) => item.label === label);
            if (next !== undefined) props.onVia(next.value);
          }}
        />
      </div>
      <Composer
        forPalette={false}
        label={claude ? "Message Claude Code" : "Message golem"}
        placeholder={claude ? "Message Claude Code" : "Message golem"}
        text={props.text}
        onTextChange={props.onTextChange}
        pastes={props.pastes}
        onPastesChange={props.onPastesChange}
        history={browserHistory}
        {...(claude || props.draftFiles === undefined ? {} : { draftFiles: props.draftFiles })}
        onSend={props.onSend}
        clear="on-success"
        pending={props.pending ?? false}
        allowEmpty={!claude}
        disabledReason={props.disabledReason}
        barLeft={
          <>
            {claude ? (
              <FixedChip title="The session's model. Claude Code keeps it.">
                <SourceIcon source="claude-code" />
                {model === null ? <span className={ICON_UNDER_500}>Claude Code</span> : <Code tone="inherit" className="truncate">{model}</Code>}
              </FixedChip>
            ) : (
              props.golemModel
            )}
            {folder === null ? null : (
              <FixedChip title="The folder the session ran in">
                <FolderIcon />
                <span className="truncate">{folder}</span>
              </FixedChip>
            )}
          </>
        }
        barRight={
          <>
            {props.context === null ? null : <span className="text-xs text-muted">{props.context}</span>}
            {(claude ? props.claudeMode : props.golemMode) === null ? null : (
              <FixedChip title={claude ? "Claude Code's permission mode" : "golem's permission mode"}>
                <ShieldIcon />
                <span className={ICON_UNDER_500}>{claude ? props.claudeMode : props.golemMode}</span>
              </FixedChip>
            )}
          </>
        }
      />
      {props.error === null ? null : (
        <p role="alert" className="px-1 text-xs text-deny">
          {props.error}
        </p>
      )}
      <p className="px-1 text-meta text-faint max-sm:hidden">
        Enter sends · Shift+Enter new line
        {claude ? (
          <>
            {" · runs "}
            <Code>claude -p --resume</Code>
            {folder === null ? "" : ` in ${folder}`}
          </>
        ) : null}
      </p>
    </div>
  );
}

/** The ended session's dock, wired: the draft, the switch and the send. */
export function ContinueDock({
  sessionId,
  claude,
  state,
  model,
  folder,
  context,
  claudeMode,
  golemModel,
}: {
  sessionId: string;
  claude: ClaudeSession;
  state: string;
  model: string | null;
  folder: string | null;
  context: string | null;
  claudeMode: string | null;
  golemModel: ReactNode;
}) {
  const connection = useConnection().state.status;
  const actions = usePageActions();
  const navigate = useNavigate();
  const settings = useClaudeSettings();
  const [picked, setPicked] = useState<ContinueVia | null>(null);
  const via = picked ?? startingVia(claude.last_via, settings.data?.continue_in);
  const [text, setText] = useDraft(sessionId);
  const [pastes, setPastes] = useDraftPastes(sessionId);
  const draftFiles = useDraftFiles(sessionId);
  const [profile, chooseProfile] = useNewSessionModel();
  const { mode } = useSessionMode(sessionId);
  const send = useMutation({
    mutationFn: async ({ message, files }: { message: string; files?: readonly string[] }) => {
      const next = await actions.continueClaude(sessionId, message, via, via === "golem" ? profile : undefined, via === "golem" ? files : undefined);
      if (via === "golem") chooseProfile(null);
      navigate(`/s/${next}`);
    },
  });
  return (
    <ContinueDockView
      via={via}
      onVia={(next) => {
        send.reset();
        setPicked(next);
      }}
      state={state}
      model={model}
      folder={folder}
      context={context}
      claudeMode={claudeMode}
      golemModel={golemModel}
      golemMode={MODE_LABEL[mode]}
      text={text}
      onTextChange={setText}
      pastes={pastes}
      onPastesChange={setPastes}
      draftFiles={draftFiles}
      onSend={(message, files) => send.mutateAsync({ message, ...(files === undefined ? {} : { files }) })}
      pending={send.isPending}
      error={send.error === null ? null : actionErrorText(send.error, "Could not continue the session.")}
      disabledReason={connection === "connected" ? null : "Not connected to golem"}
    />
  );
}
