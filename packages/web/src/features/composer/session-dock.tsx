import { golemState, loadingLine, waitText, withNotes, type PermissionMode, type RouteMode } from "@golem/view";
import { useMutation } from "@tanstack/react-query";
import { useConnection } from "../../store/connection-context.tsx";
import { actionErrorText, sendErrorText } from "../../store/errors.ts";
import { useDraftFiles, useDraft, useDraftPastes, useNotes, usePageActions, useSession } from "../../store/page-context.tsx";
import type { SessionView } from "../../store/session-store.ts";
import { PendingDock } from "./pending-dock.tsx";
import { DockedChecksQuestion } from "./checks-question.tsx";
import { SessionBranchChip } from "./branch-chip.tsx";
import { Composer } from "./composer.tsx";
import { ModeChip } from "./mode-chip.tsx";
import { NotesChip } from "./notes-chip.tsx";
import { ModelBarChip } from "./model-bar-chip.tsx";
import { SessionFolder } from "./folder-bar-chip.tsx";
import { EngineStartHint, WaitHint } from "./wait-hint.tsx";
import { ContextBanner } from "./context-banner.tsx";
import { ContextChip } from "./context-chip.tsx";
import { useMentions } from "./use-mentions.ts";
import { usePlusMenu } from "./use-plus-menu.ts";
import { useCommands } from "./use-commands.tsx";
import { DockView } from "./dock.tsx";
import { browserHistory } from "./history.ts";
import { Meter } from "./meter.tsx";
import { usePictureNotice } from "./picture-notice.ts";

type Run = {
  busy: boolean;
  runId: string | null;
  runStartedAt: string | null;
  waiting: boolean;
  localWait: boolean;
  wait: string | null;
  loading: string | null;
  failed: boolean;
};

const selectRun = ({ chat }: SessionView): Run => ({
  busy: chat.busy,
  runId: chat.runId,
  runStartedAt: chat.runStartedAt,
  waiting: chat.approval !== null || chat.consent !== null,
  localWait: chat.localWait,
  wait: chat.wait === null ? null : waitText(chat.wait, "web"),
  loading: chat.loading === null ? null : loadingLine(chat.loading.model, chat.loading.window),
  failed: chat.error !== null,
});

const selectCwd = (view: SessionView) => view.cwd;
/** The session's model and route as one word: the outlook of the pictures is asked again when either changes. */
const selectModelKey = (view: SessionView) => `${view.model?.profile ?? ""}|${view.chat.route.mode}`;
const selectActiveSkills = (view: SessionView) => view.chat.activeSkills;

const sameRun = (a: Run, b: Run): boolean =>
  a.busy === b.busy &&
  a.runId === b.runId &&
  a.runStartedAt === b.runStartedAt &&
  a.waiting === b.waiting &&
  a.localWait === b.localWait &&
  a.wait === b.wait &&
  a.loading === b.loading &&
  a.failed === b.failed;

/** The dock of a session: the meter, the composer, and the key hints. */
export function SessionDock({ sessionId }: { sessionId: string }) {
  const run = useSession(sessionId, selectRun, sameRun);
  const connection = useConnection().state.status;
  const actions = usePageActions();
  const [text, setText] = useDraft(sessionId);
  const [pastes, setPastes] = useDraftPastes(sessionId);
  const draftFiles = useDraftFiles(sessionId);

  const cwd = useSession(sessionId, selectCwd);
  const active = useSession(sessionId, selectActiveSkills);

  const modelKey = useSession(sessionId, selectModelKey);
  const pictures = usePictureNotice(sessionId, draftFiles.files, cwd, modelKey);
  const send = useMutation({
    mutationFn: ({ text: message, skill, files }: { text: string; skill?: { name: string; args: string }; files?: readonly string[] }) =>
      // A model chosen for the one turn goes with the message that carries the pictures, and is forgotten.
      actions.send(sessionId, message, skill, files, files === undefined ? undefined : pictures.take()),
  });
  const mentions = useMentions(text.includes("@"));
  const plusMenu = usePlusMenu(cwd);
  const commands = useCommands({
    session: { id: sessionId, active },
    cwd,
    typing: text.startsWith("/"),
    send: (message, skill, files) => send.mutateAsync({ text: message, ...(skill === undefined ? {} : { skill }), ...(files === undefined ? {} : { files }) }),
  });
  const notes = useNotes(sessionId);
  const hasNotes = notes.state.notes.length > 0;
  // A slash command runs as typed; any other text goes out behind the notes. They are dropped only once the send worked.
  const sendWithNotes = async (raw: string, files?: readonly string[]) => {
    const typed = raw.trimStart();
    if (!hasNotes || (typed.startsWith("/") && !typed.startsWith("//"))) {
      return commands.run(raw, files);
    }
    const sent = notes.state.notes.map((note) => note.id);
    const result = await commands.run(withNotes(notes.state, raw), files);
    if (result === "sent") notes.drop(sent);
    return result;
  };
  const stop = useMutation({
    mutationFn: async () => {
      if (run.runId !== null) {
        await actions.cancel(run.runId);
      }
    },
  });

  const setMode = useMutation({
    mutationFn: (mode: PermissionMode | null) => actions.setMode(sessionId, mode),
  });

  const setPlan = useMutation({
    mutationFn: (on: boolean) => actions.setPlan(sessionId, on),
  });

  const setRoute = useMutation({
    mutationFn: (mode: RouteMode) => actions.setRoute(sessionId, mode),
  });

  const phase = run.waiting ? "waiting" : run.busy ? "thinking" : null;
  const state = golemState({ connection, phase, error: run.failed });
  const failure = send.error ?? stop.error;
  const line = commands.error ?? (setMode.error ? actionErrorText(setMode.error, "Could not change the mode.") : setRoute.error ? actionErrorText(setRoute.error, "Could not change the route.") : setPlan.error ? actionErrorText(setPlan.error, "Could not change plan first.") : failure ? sendErrorText(failure) : null);
  return (
    <>
      <DockView
        busy={run.busy}
        error={line}
        notice={commands.notice}
        meter={<Meter state={state} runStartedAt={run.runStartedAt} localWait={run.localWait} wait={run.wait} loading={run.loading} />}
        approval={<PendingDock sessionId={sessionId} />}
        question={<DockedChecksQuestion sessionId={sessionId} />}
        hint={
          <>
            <ContextBanner sessionId={sessionId} />
            <WaitHint sessionId={sessionId} />
            <EngineStartHint sessionId={sessionId} busy={run.busy} />
          </>
        }
        composer={
          <Composer
            forPalette
            strip={<NotesChip sessionId={sessionId} />}
            barLeft={
              <>
                <ModelBarChip sessionId={sessionId} onRoute={(mode) => setRoute.mutate(mode)} />
                <SessionFolder sessionId={sessionId} />
                <SessionBranchChip sessionId={sessionId} />
              </>
            }
            barRight={
              <>
                <ContextChip sessionId={sessionId} />
                <ModeChip sessionId={sessionId} onSelect={(mode) => setMode.mutate(mode)} onPlan={(on) => setPlan.mutate(on)} />
              </>
            }
            text={text}
            onTextChange={setText}
            pastes={pastes}
            onPastesChange={setPastes}
            history={browserHistory}
            draftFiles={draftFiles}
            pictureNotice={pictures.notice}
            onSend={sendWithNotes}
            sendLabel={hasNotes ? "Send with notes" : "Send"}
            allowEmpty={hasNotes}
            commands={commands.registry}
            mentions={mentions}
            plusMenu={plusMenu}
            onEdit={commands.clear}
            busy={run.busy}
            onStop={run.runId === null ? undefined : () => stop.mutate()}
            disabledReason={connection === "connected" ? null : "Not connected to golem"}
          />
        }
      />
      {commands.dialogs}
    </>
  );
}
