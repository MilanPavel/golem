import { changedOnDisk, problemLine, problemLines, shortPath, unifiedDiff, type RawProblem } from "@golem/view";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { actionErrorText } from "../../store/errors.ts";
import { useLeaveGuard, usePageActions } from "../../store/page-context.tsx";
import { Button } from "../../ui/button.tsx";
import { Code } from "../../ui/code.tsx";
import { CopyCommand } from "../../ui/copy-command.tsx";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../../ui/dialog.tsx";
import { DiffModeSwitch, DiffView, useDiffMode } from "../diff/index.ts";
import { CodeEditor } from "./config/code-editor.tsx";
import { configRequestStore } from "./config-request.ts";
import { effectsOfChange } from "./config-effect.ts";
import { useSettingsContext } from "./context.ts";

const CHECK_MS = 400;
const LEAVE = "The config file has changes that are not saved. Leave and lose them?";

/** What a save did: the settings that need a restart, and when the others take effect. */
type Saved = { restart: readonly string[]; now: readonly { when: string; names: string[] }[] };

/** What the daemon said about the text in the box, as it is now. */
type Check = { text: string; problems: readonly RawProblem[]; restart: readonly string[] } | { text: string; failed: string };

/** The config file as text: the user's, or the project's. Checked as you type, shown as a diff, then saved. */
export function ConfigSection() {
  const context = useSettingsContext();
  const sessionId = context?.sessionId ?? null;
  // `/config project` asks for the project's file. The request is read once, when the section opens.
  const [asked] = useState(() => configRequestStore.getSnapshot()?.project ?? false);
  const [chosen, setChosen] = useState<boolean | null>(null);
  // A click on the switch is the person's own choice and wins over the request.
  const project = sessionId !== null && (chosen ?? asked);
  const [round, setRound] = useState(0);
  const actions = usePageActions();
  const file = useQuery({
    queryKey: ["config.raw", project, sessionId, round],
    queryFn: () => actions.getConfigRaw(project, sessionId),
    gcTime: 0,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  });
  const [saved, setSaved] = useState<Saved | null>(null);
  const [dirty, setDirty] = useState(false);
  const guardLeave = useLeaveGuard();

  // A request is for one visit: leaving the section takes it, so the next visit opens on the user's file.
  useEffect(() => () => configRequestStore.set(null), []);

  // Unsaved text asks once before it is lost: on closing or reloading the page, and on going to another page of the app.
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    guardLeave(LEAVE);
    return () => {
      window.removeEventListener("beforeunload", warn);
      guardLeave(null);
    };
  }, [dirty, guardLeave]);

  function choose(next: boolean): void {
    if (next === project) return;
    if (dirty && !window.confirm(LEAVE)) return;
    setChosen(next);
    setSaved(null);
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div role="group" aria-label="Which file" data-setting="which file" className="flex gap-2">
        <Button size="sm" aria-pressed={!project} onClick={() => choose(false)}>
          Yours
        </Button>
        <Button
          size="sm"
          aria-pressed={project}
          disabled={sessionId === null}
          title={sessionId === null ? "Open Settings from a chat to edit its project's file." : undefined}
          onClick={() => choose(true)}
        >
          This project
        </Button>
      </div>
      {file.isError ? (
        <div className="flex flex-col items-start gap-2">
          <p role="alert" className="text-sm text-deny">
            {actionErrorText(file.error, "Could not read the file.")}
          </p>
          <Button size="sm" onClick={() => void file.refetch()}>
            Retry
          </Button>
        </div>
      ) : file.data === undefined ? (
        <p className="text-body text-muted">asking the daemon…</p>
      ) : (
        <Editor
          key={`${project}:${round}`}
          project={project}
          sessionId={sessionId}
          path={file.data.path}
          exists={file.data.exists}
          original={file.data.text}
          base={file.data.version ?? ""}
          saved={saved}
          onDirtyChange={setDirty}
          onSaved={(result) => {
            setSaved(result);
            setRound((now) => now + 1);
          }}
        />
      )}
    </div>
  );
}

function Editor({
  project,
  sessionId,
  path,
  exists,
  original,
  base,
  saved,
  onDirtyChange,
  onSaved,
}: {
  project: boolean;
  sessionId: string | null;
  path: string;
  exists: boolean;
  original: string;
  base: string;
  saved: Saved | null;
  onDirtyChange: (dirty: boolean) => void;
  onSaved: (saved: Saved) => void;
}) {
  const actions = usePageActions();
  // The file as this page last read it: its text, and the version a save is checked against.
  const [file, setFile] = useState({ text: original, version: base });
  const [text, setText] = useState(original);
  // The file as it is on disk now, once it is known to have changed since the page read it.
  const [disk, setDisk] = useState<{ text: string; version: string } | null>(null);
  // The text that was in the box when Reload took the file's new text in, to compare with it.
  const [kept, setKept] = useState<string | null>(null);
  const [check, setCheck] = useState<Check | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [mode, setMode] = useDiffMode();
  const turn = useRef(0);
  const dirty = text !== file.text;
  const conflict = disk !== null;
  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);

  // The file changed under the page: read it as it is now, so the three choices can use it.
  const foundConflict = useCallback(async (): Promise<void> => {
    try {
      const now = await actions.getConfigRaw(project, sessionId);
      setDisk({ text: now.text, version: now.version ?? "" });
    } catch (error) {
      setFailure(actionErrorText(error, "The file changed on disk, and reading it again failed."));
    }
  }, [actions, project, sessionId]);

  // The daemon checks the text 400 ms after the last key, and writes nothing.
  useEffect(() => {
    if (!dirty || conflict) return;
    const mine = ++turn.current;
    const timer = setTimeout(() => {
      actions.setConfigRaw({ text, baseVersion: file.version, project, dryRun: true }, sessionId).then(
        (result) => {
          if (mine !== turn.current) return;
          if (!result.ok && changedOnDisk(result.errors ?? [])) void foundConflict();
          else setCheck({ text, problems: result.errors ?? [], restart: result.restart_needed ?? [] });
        },
        (error: unknown) => {
          if (mine === turn.current) setCheck({ text, failed: actionErrorText(error, "Could not check the text.") });
        },
      );
    }, CHECK_MS);
    return () => clearTimeout(timer);
  }, [actions, conflict, dirty, file.version, foundConflict, project, sessionId, text]);

  // A check of an older text says nothing about this one.
  const current = dirty && check !== null && check.text === text ? check : null;
  const problems = current !== null && "problems" in current ? current.problems : [];
  const checking = dirty && !conflict && current === null;
  const blocked = problems.length > 0;

  async function save(): Promise<void> {
    setSaving(true);
    setFailure(null);
    try {
      const result = await actions.setConfigRaw({ text, baseVersion: file.version, project, dryRun: false }, sessionId);
      setReviewing(false);
      if (result.ok) {
        const restart = result.restart_needed ?? [];
        onSaved({ restart, now: effectsOfChange(file.text, text, restart) });
        return;
      }
      const errors = result.errors ?? [];
      if (changedOnDisk(errors)) await foundConflict();
      else setCheck({ text, problems: errors, restart: [] });
    } catch (error) {
      setFailure(actionErrorText(error, "Could not save the file."));
      setReviewing(false);
    } finally {
      setSaving(false);
    }
  }

  const diff = unifiedDiff(file.text, text, shortPath(path, ""));
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <p className="text-meta text-muted wrap-anywhere">
        <Code tone="muted">{shortPath(path, "")}</Code>
        {exists ? "" : " (does not exist yet: saving creates it)"}
      </p>
      {saved === null ? null : (
        <div role="status" className="flex flex-col gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-sm">
          <p>Saved.</p>
          {saved.now.map((effect) => (
            <p key={effect.when}>
              <Code tone="muted">{effect.names.join(", ")}</Code> {effect.names.length === 1 ? "takes" : "take"} effect {effect.when}.
            </p>
          ))}
          {saved.restart.length === 0 ? null : (
            <>
              <p>These settings are read only when the daemon starts: {saved.restart.join(", ")}.</p>
              <CopyCommand command="golem daemon restart" />
            </>
          )}
        </div>
      )}
      {disk === null ? null : (
        <div role="alert" className="flex flex-col items-start gap-2 rounded-lg border border-deny px-3 py-2 text-sm">
          <p>{shortPath(path, "")} changed on disk since you opened it. Nothing was saved.</p>
          <ul className="flex flex-col gap-1 text-meta text-muted">
            <li>Reload: take the file as it is now into the box, and keep your text below to compare.</li>
            <li>Save anyway: see what your text changes in the file as it is now, then save over it.</li>
            <li>Discard: drop your text and take the file as it is now.</li>
          </ul>
          <div className="flex gap-2">
            <Button
              size="sm"
              onClick={() => {
                setKept(text);
                setFile(disk);
                setText(disk.text);
                setDisk(null);
                setCheck(null);
              }}
            >
              Reload
            </Button>
            <Button
              size="sm"
              kind="primary"
              onClick={() => {
                setFile(disk);
                setDisk(null);
                setCheck(null);
                setReviewing(true);
              }}
            >
              Save anyway
            </Button>
            <Button
              size="sm"
              kind="danger"
              onClick={() => {
                setFile(disk);
                setText(disk.text);
                setDisk(null);
                setCheck(null);
              }}
            >
              Discard
            </Button>
          </div>
        </div>
      )}
      {kept === null ? null : (
        <div className="flex flex-col gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-sm">
          <p>Your text from before the reload, against the file as it is now.</p>
          <div className="max-h-64 overflow-auto">
            <DiffView diff={unifiedDiff(file.text, kept, shortPath(path, ""))} mode="unified" />
          </div>
          <div className="flex gap-2">
            <Button
              size="sm"
              onClick={() => {
                setText(kept);
                setKept(null);
              }}
            >
              Use my text again
            </Button>
            <Button size="sm" onClick={() => setKept(null)}>
              Done comparing
            </Button>
          </div>
        </div>
      )}
      <CodeEditor value={text} onChange={setText} marked={problemLines(problems)} label="Config file text" />
      <p role="status" aria-live="polite" className="min-h-5 text-meta text-muted">
        {!dirty ? "no changes" : conflict ? "the file changed on disk: choose Reload, Save anyway or Discard above" : checking ? "checking…" : current !== null && "failed" in current ? current.failed : blocked ? `${problems.length} ${problems.length === 1 ? "problem" : "problems"}` : "✔ valid"}
      </p>
      {blocked ? (
        <ul aria-label="Problems" data-setting="problems" className="flex flex-col gap-1 text-meta text-deny">
          {problems.map((problem, at) => (
            <li key={at} className="wrap-anywhere">
              {problemLine(problem)}
            </li>
          ))}
        </ul>
      ) : null}
      {current !== null && "restart" in current && current.restart.length > 0 ? (
        <p className="text-xs text-muted">Saving changes settings that are read only when the daemon starts: {current.restart.join(", ")}.</p>
      ) : null}
      {failure === null ? null : (
        <p role="alert" className="text-sm text-deny">
          {failure}
        </p>
      )}
      <div className="flex gap-2">
        <Button kind="primary" disabled={!dirty || conflict || blocked || checking || (current !== null && "failed" in current)} onClick={() => setReviewing(true)}>
          Review changes
        </Button>
        <Button disabled={!dirty} onClick={() => setText(file.text)}>
          Discard changes
        </Button>
      </div>
      <Dialog open={reviewing} onOpenChange={setReviewing}>
        <DialogContent className="max-h-screen max-w-3xl overflow-y-auto">
          <DialogTitle>Save {shortPath(path, "")}?</DialogTitle>
          <DialogDescription>This is what changes in the file.</DialogDescription>
          <div className="mt-3 flex justify-end">
            <DiffModeSwitch mode={mode} onChange={setMode} />
          </div>
          <div className="mt-2 overflow-x-auto">
            <DiffView diff={diff} mode={mode} />
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <Button autoFocus onClick={() => setReviewing(false)}>
              Keep editing
            </Button>
            <Button kind="primary" disabled={saving} onClick={() => void save()}>
              Save
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
