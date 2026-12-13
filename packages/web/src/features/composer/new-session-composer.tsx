import type { ReactNode } from "react";
import { useConnection } from "../../store/connection-context.tsx";
import { useDraftFiles, useNewSessionFolder, useDraft, useDraftPastes } from "../../store/page-context.tsx";
import { Composer } from "./composer.tsx";
import { browserHistory } from "./history.ts";
import { NoticeLine } from "./notice-line.tsx";
import { NEW_DRAFT_KEY, type useStartSession } from "./start-session.ts";
import { useMentions } from "./use-mentions.ts";
import { usePlusMenu } from "./use-plus-menu.ts";
import { useCommands } from "./use-commands.tsx";

/** The large composer of the empty screen, with `barLeft` (the model, the folder and the branch) in its row, and `note` under it. Its draft is kept under "new". */
export function NewSessionComposer({ start, barLeft, note }: { start: ReturnType<typeof useStartSession>; barLeft?: ReactNode; note?: ReactNode }) {
  const connection = useConnection().state.status;
  const [text, setText] = useDraft(NEW_DRAFT_KEY);
  const [pastes, setPastes] = useDraftPastes(NEW_DRAFT_KEY);
  const draftFiles = useDraftFiles(NEW_DRAFT_KEY);
  const [folder] = useNewSessionFolder();
  const mentions = useMentions(text.includes("@"));
  const plusMenu = usePlusMenu(folder);
  const commands = useCommands({ session: null, cwd: folder, typing: text.startsWith("/"), send: start.send });
  const error = commands.error ?? start.error;
  return (
    <div className="flex w-full flex-col gap-1.5">
      <Composer
        forPalette
        size="large"
        barLeft={barLeft}
        label="Message"
        placeholder='Try "explain this repo"'
        text={text}
        onTextChange={setText}
        pastes={pastes}
        onPastesChange={setPastes}
        history={browserHistory}
        draftFiles={draftFiles}
        onSend={commands.run}
        commands={commands.registry}
        mentions={mentions}
        plusMenu={plusMenu}
        onEdit={commands.clear}
        clear="on-success"
        pending={start.pending}
        disabledReason={connection === "connected" ? null : "Not connected to golem"}
        autoFocus
      />
      {error ? (
        <p role="alert" className="px-1 text-left text-xs text-deny">
          {error}
        </p>
      ) : null}
      {note}
      {commands.notice === null ? null : (
        <div className="text-left">
          <NoticeLine notice={commands.notice} />
        </div>
      )}
      {commands.dialogs}
    </div>
  );
}
