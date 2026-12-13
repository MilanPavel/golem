import { useState, type ReactNode } from "react";
import { askText, DATA_NOT_AVAILABLE, runQueryText, TRY_ROWS } from "@golem/view";
import { dataErrorText, type DataSavedQuery, type DataSource } from "../../store/data.ts";
import { NEW_DRAFT_KEY } from "../../store/drafts.ts";
import { useQueryRoutines } from "../../store/query-routines.ts";
import { dataPath, settingsPath, type DataTab } from "../../store/router.ts";
import { useDataDescribe, useDataList, useDataNotes, useDataProfileLoader, useDraft, useNavigate, useNewSessionFolder, usePageActions, useRoute } from "../../store/page-context.tsx";
import { Button } from "../../ui/button.tsx";
import { Link } from "../../ui/link.tsx";
import { AddDialog, nameFromLocation } from "./add-dialog.tsx";
import { DataPanel } from "./data-panel.tsx";
import { SourcePage, type NotesView } from "./source-page.tsx";

function Frame({ children }: { children: ReactNode }) {
  return (
    <div data-screen="data" className="flex min-h-0 flex-1 flex-col overflow-y-auto px-7 py-5">
      {children}
    </div>
  );
}

/** The Add a source dialog on the live page: it asks the daemon through the store, and opens the new source's page. */
export function LiveAddDialog({ open, onClose, fileName, onAdded }: { open: boolean; onClose: () => void; fileName?: string; onAdded?: (source: DataSource) => void }) {
  const actions = usePageActions();
  const navigate = useNavigate();
  const [folder] = useNewSessionFolder();
  return (
    <AddDialog
      open={open}
      folder={folder}
      onInspect={actions.dataInspect}
      onInspectDatabase={actions.dataInspectDatabase}
      onCheckUrl={actions.dataCheckUrl}
      onInstallExtension={actions.dataInstallExtension}
      onAdd={actions.dataAdd}
      {...(fileName === undefined
        ? {}
        : {
            initial: { kind: "files", step: "where", name: nameFromLocation(fileName) },
            pathNote: `golem keeps its own copy of ${fileName}, which a source cannot read in place. Type where the file is on this computer.`,
          })}
      onAdded={(source: DataSource) => {
        onClose();
        if (onAdded === undefined) navigate(dataPath(source.name, "notes"));
        else onAdded(source);
      }}
      onCancel={onClose}
      onOpenMcp={() => {
        onClose();
        navigate(settingsPath("mcp"));
      }}
    />
  );
}

/** The Data panel on the live page. */
export function LiveDataPanel() {
  const list = useDataList();
  const route = useRoute();
  const navigate = useNavigate();
  const [folder] = useNewSessionFolder();
  const [adding, setAdding] = useState(false);
  const actions = usePageActions();
  return (
    <>
      <DataPanel
        answer={list.data ?? null}
        error={list.error?.message ?? null}
        folder={folder}
        selected={route.name === "data-source" ? route.source : null}
        onNavigate={navigate}
        onAdd={() => setAdding(true)}
        onCancelDownload={(source) => void actions.dataCancelDownload(source.name, source.project ?? null)}
      />
      <LiveAddDialog open={adding} onClose={() => setAdding(false)} />
    </>
  );
}

/** `/data`: what a source is, and a way to add one. */
export function DataScreen() {
  const list = useDataList();
  const [adding, setAdding] = useState(false);
  const sources = list.data?.status === "ready" ? list.data.data.sources : null;
  return (
    <Frame>
      <div className="flex max-w-2xl flex-col gap-2">
        <h1 className="font-prose text-2xl font-normal tracking-tight">Data</h1>
        <p className="text-sm text-pretty text-muted">
          Files and databases golem may ask questions of. golem reads them in place and never writes to them. It sends rows to a model only when the source&apos;s privacy level allows it.
        </p>
        {list.data?.status === "missing" ? <p className="text-sm text-muted">{DATA_NOT_AVAILABLE}</p> : null}
        {sources === null ? null : <p className="text-sm text-muted">{sources.length === 0 ? "No sources yet." : "Pick one from the list to see its tables, notes and queries."}</p>}
        <div>
          <Button kind="primary" size="sm" onClick={() => setAdding(true)}>
            <span aria-hidden="true">＋</span> Add a source
          </Button>
        </div>
      </div>
      <LiveAddDialog open={adding} onClose={() => setAdding(false)} />
    </Frame>
  );
}

/** `/data/:name`: one source, from `data.list` and `data.describe`. */
export function DataSourceScreen({ name, tab }: { name: string; tab: DataTab }) {
  const list = useDataList();
  // A project's source is found through its project folder, so nothing else asks before the list has said which.
  const listed = list.data?.status === "ready" ? list.data.data.sources.find((each) => each.name === name) : undefined;
  const project = listed?.project ?? null;
  const inProject = project === null ? {} : { project };
  const described = useDataDescribe(name, project, null, listed !== undefined);
  const notes = useDataNotes(name, project, listed !== undefined);
  const loadProfile = useDataProfileLoader(name, project);
  const actions = usePageActions();
  const queryRoutines = useQueryRoutines(name, project);
  const navigate = useNavigate();
  const [, setDraft] = useDraft(NEW_DRAFT_KEY);

  if (list.data === undefined) {
    return (
      <Frame>
        <p className="text-sm text-muted">{list.error ? `Could not load the sources. ${dataErrorText(list.error, "")}` : "Loading the source."}</p>
      </Frame>
    );
  }
  if (list.data.status === "missing") {
    return (
      <Frame>
        <p className="text-sm text-muted">{DATA_NOT_AVAILABLE}</p>
      </Frame>
    );
  }
  const source = list.data.data.sources.find((each) => each.name === name);
  if (source === undefined) {
    return (
      <Frame>
        <p className="text-sm text-muted">
          There is no source called {name}.{" "}
          <Link href="/data" onNavigate={navigate} className="text-clay-ink underline underline-offset-2">
            Back to Data
          </Link>
        </p>
      </Frame>
    );
  }
  const describedAnswer = described.data;
  const notesAnswer = notes.data;
  const notesView: NotesView =
    notesAnswer === undefined
      ? notes.error
        ? { state: "error", message: dataErrorText(notes.error, "Could not read the notes.") }
        : { state: "loading" }
      : notesAnswer.status === "missing"
        ? { state: "missing" }
        : { state: "ready", text: notesAnswer.data.text ?? null, path: notesAnswer.data.path ?? null };
  const askInChat = (text: string): void => {
    setDraft(text);
    navigate("/");
  };
  return (
    <Frame>
      <SourcePage
        key={name}
        source={source}
        described={describedAnswer?.status === "ready" ? describedAnswer.data : null}
        describeMissing={describedAnswer?.status === "missing"}
        describeError={described.error ? dataErrorText(described.error, "Could not read the source.") : null}
        notes={notesView}
        tab={tab}
        onTab={(next) => navigate(dataPath(name, next))}
        onAsk={() => askInChat(askText(name))}
        onAskQuery={(query: DataSavedQuery) => askInChat(runQueryText(name, query.sql))}
        routines={queryRoutines}
        onRunQuery={(saved) => actions.dataRunQuery({ source: name, saved, ...inProject })}
        onTryQuery={(sql) => actions.dataRunQuery({ source: name, sql, limit: TRY_ROWS, ...inProject })}
        onSaveQuery={(params) => actions.dataSaveQuery({ ...params, ...inProject })}
        onRemoveQuery={(query) => actions.dataRemoveQuery(name, query, project)}
        onPage={actions.dataResultPage}
        onExport={actions.dataExportResult}
        onLoadProfile={loadProfile}
        onBrowse={(table, view) => actions.dataBrowse(name, table, view, project)}
        onKeepView={(table, view) => actions.dataBrowseKeep(name, table, view, project)}
        onExportView={(params) => actions.dataExportResult(params, project)}
        onAskView={askInChat}
        onSaveNotes={(text) => actions.dataNotesSet(name, text, project)}
        onDraftNotes={() => actions.dataNotesDraft(name, project)}
        onPrivacy={async (privacy) => {
          await actions.dataUpdate({ name, privacy });
        }}
        onChangePassword={async (password) => {
          await actions.dataUpdate({ name, password });
        }}
        onWatch={async (watch) => {
          await actions.dataUpdate({ name, watch });
        }}
        onRefresh={() => actions.dataRefresh(name, project)}
        onCancelDownload={() => actions.dataCancelDownload(name, project)}
        onRefreshSetting={async (refresh) => {
          await actions.dataUpdate({ name, refresh });
        }}
        snapshot={{
          onPlan: () => actions.dataSnapshotPlan(name, project),
          onTake: (tables) => actions.dataSnapshotTake(name, tables, project),
          onDelete: () => actions.dataSnapshotDelete(name, project),
          onSwitch: async (on) => {
            await actions.dataUpdate({ name, snapshot: on });
          },
          onCancel: () => actions.dataCancelDownload(name, project),
        }}
        onInstallExtension={actions.dataInstallExtension}
        onRemove={async () => {
          await actions.dataRemove(name);
          navigate("/data");
        }}
      />
    </Frame>
  );
}
