import { useState } from "react";
import { AddForm, DataPanel, SourcePage, type AddFormInitial, type NotesView, type SnapshotInitial } from "../features/data/index.ts";
import {
  SAMPLE_BANK,
  SAMPLE_BANK_DESCRIBED,
  SAMPLE_BIKES,
  SAMPLE_BIKES_DESCRIBED,
  SAMPLE_BIKES_DOWNLOADING,
  SAMPLE_BIKES_FAILED,
  SAMPLE_BIKES_REFRESHING,
  SAMPLE_BROKEN,
  SAMPLE_BUILTIN,
  SAMPLE_BUILTIN_DESCRIBED,
  SAMPLE_DATA_LIST,
  SAMPLE_DEV_DESCRIBED,
  SAMPLE_DOWNLOADING_LIST,
  SAMPLE_FOLDER,
  SAMPLE_INSPECT_FILES,
  SAMPLE_INSPECT_PG,
  SAMPLE_INSPECT_PG_WRITABLE,
  SAMPLE_LOGS,
  SAMPLE_PROD_DESCRIBED,
  SAMPLE_SHOP_DEV,
  SAMPLE_SHOP_PROD,
  SAMPLE_SNAPSHOT_DESCRIBED,
  SAMPLE_SNAPSHOT_FAILED,
  SAMPLE_SNAPSHOT_LIST,
  SAMPLE_SNAPSHOT_NONE,
  SAMPLE_SNAPSHOT_OFF,
  SAMPLE_SNAPSHOT_OFFLINE,
  SAMPLE_SNAPSHOT_PLAN,
  SAMPLE_SNAPSHOT_RETAKING,
  SAMPLE_SNAPSHOT_SOURCE,
  SAMPLE_SNAPSHOT_TAKING,
  SAMPLE_URL_ADDRESS,
  SAMPLE_URL_CHECK,
} from "../features/data/sample.ts";
import { profileOfTable } from "../features/data/table-sample.ts";
import { SidebarPanel } from "../features/sidebar/index.ts";
import type { DataAnswer, DataDescribeResult, DataListResult, DataSource } from "../store/data.ts";
import type { DataTab } from "../store/router.ts";

const NOTES_READY: NotesView = { state: "ready", text: "# bank\n\nMy bank's CSV exports, one file a month.\n\n- amount < 0 is money out.\n- \"SALARY ACME\" is my salary.\n", path: "~/.golem/data/bank.md" };

function Story({ title, theme, source, described, tab, notes = NOTES_READY, describeMissing = false, snapshot }: { title: string; theme: string; source: DataSource; described: DataDescribeResult | null; tab: DataTab; notes?: NotesView; describeMissing?: boolean; snapshot?: SnapshotInitial }) {
  const [shown, setShown] = useState(tab);
  return (
    <div className="mt-4 rounded-lg border border-line bg-bg p-5" role="region" aria-label={`${title}, ${theme}`}>
      <SourcePage
        source={source}
        described={described}
        describeMissing={describeMissing}
        notes={notes}
        tab={shown}
        onTab={setShown}
        onAsk={() => {}}
        onAskQuery={() => {}}
        onRunQuery={() => Promise.reject(new Error("not in the gallery"))}
        onTryQuery={() => Promise.reject(new Error("not in the gallery"))}
        onSaveQuery={() => Promise.resolve()}
        onRemoveQuery={() => Promise.resolve()}
        onLoadProfile={(table) => Promise.resolve(profileOfTable(source.name, described?.tables.find((each) => each.name === table)))}
        onBrowse={() => new Promise(() => {})}
        onAskView={() => {}}
        onSaveNotes={() => Promise.resolve("~/.golem/data/bank.md")}
        onDraftNotes={() => Promise.resolve("# bank\n\nDrafted from the schema.\n")}
        onPrivacy={() => Promise.resolve()}
        onWatch={() => Promise.resolve()}
        onChangePassword={() => Promise.resolve()}
        onRemove={() => Promise.resolve()}
        onRefresh={() => Promise.resolve()}
        onCancelDownload={() => Promise.resolve()}
        onRefreshSetting={() => Promise.resolve()}
        snapshot={{ onPlan: () => Promise.resolve(SAMPLE_SNAPSHOT_PLAN), onTake: () => Promise.resolve(), onDelete: () => Promise.resolve(), onSwitch: () => Promise.resolve(), onCancel: () => Promise.resolve() }}
        {...(snapshot === undefined ? {} : { snapshotInitial: snapshot })}
      />
    </div>
  );
}

const READY_PLAN: SnapshotInitial = { plan: { status: "ready", plan: SAMPLE_SNAPSHOT_PLAN } };

const STORIES: readonly [string, DataSource, DataDescribeResult | null, DataTab, { notes?: NotesView; describeMissing?: boolean; snapshot?: SnapshotInitial }?][] = [
  ["Source, rows open", SAMPLE_SHOP_DEV, SAMPLE_DEV_DESCRIBED, "tables"],
  ["Source, rows local", SAMPLE_BANK, SAMPLE_BANK_DESCRIBED, "tables"],
  ["Source, schema only", SAMPLE_SHOP_PROD, SAMPLE_PROD_DESCRIBED, "tables"],
  ["Source, not trusted", SAMPLE_LOGS, { source: SAMPLE_LOGS, tables: [], sample: {} }, "tables"],
  ["Source, could not be read", SAMPLE_BROKEN, { source: SAMPLE_BROKEN, tables: [], sample: {} }, "tables"],
  ["Source, notes", SAMPLE_BANK, SAMPLE_BANK_DESCRIBED, "notes"],
  ["Source, notes, not available yet", SAMPLE_BANK, SAMPLE_BANK_DESCRIBED, "notes", { notes: { state: "missing" } }],
  ["Source, queries", SAMPLE_BANK, SAMPLE_BANK_DESCRIBED, "queries"],
  ["Source, queries, none", SAMPLE_SHOP_DEV, SAMPLE_DEV_DESCRIBED, "queries"],
  ["Source, settings", SAMPLE_BANK, SAMPLE_BANK_DESCRIBED, "settings"],
  ["Source, settings, built in", SAMPLE_BUILTIN, SAMPLE_BUILTIN_DESCRIBED, "settings"],
  ["Source, settings, database", SAMPLE_SHOP_PROD, SAMPLE_PROD_DESCRIBED, "settings"],
  ["Source, not available yet", SAMPLE_BANK, null, "tables", { describeMissing: true }],
  ["Source, URL, downloaded", SAMPLE_BIKES, SAMPLE_BIKES_DESCRIBED, "tables"],
  ["Source, URL, refresh failed", SAMPLE_BIKES_FAILED, { ...SAMPLE_BIKES_DESCRIBED, source: SAMPLE_BIKES_FAILED }, "tables"],
  ["Source, URL, downloading", SAMPLE_BIKES_DOWNLOADING, { source: SAMPLE_BIKES_DOWNLOADING, tables: [], sample: {} }, "tables"],
  ["Source, URL, refreshing", SAMPLE_BIKES_REFRESHING, { ...SAMPLE_BIKES_DESCRIBED, source: SAMPLE_BIKES_REFRESHING }, "tables"],
  ["Source, URL, settings", SAMPLE_BIKES, SAMPLE_BIKES_DESCRIBED, "settings"],
  ["Source, snapshot, read", SAMPLE_SNAPSHOT_SOURCE, SAMPLE_SNAPSHOT_DESCRIBED, "tables"],
  ["Source, snapshot, taking again", SAMPLE_SNAPSHOT_RETAKING, { ...SAMPLE_SNAPSHOT_DESCRIBED, source: SAMPLE_SNAPSHOT_RETAKING }, "tables"],
  ["Source, snapshot, take failed", SAMPLE_SNAPSHOT_FAILED, { ...SAMPLE_SNAPSHOT_DESCRIBED, source: SAMPLE_SNAPSHOT_FAILED }, "tables"],
  ["Source, snapshot, server unreachable", SAMPLE_SNAPSHOT_OFFLINE, { ...SAMPLE_SNAPSHOT_DESCRIBED, source: SAMPLE_SNAPSHOT_OFFLINE, tables: SAMPLE_SNAPSHOT_DESCRIBED.tables.slice(0, 2) }, "tables"],
  ["Source, snapshot, after a take", SAMPLE_SNAPSHOT_SOURCE, SAMPLE_SNAPSHOT_DESCRIBED, "settings", { snapshot: READY_PLAN }],
  ["Source, snapshot, not taken yet", SAMPLE_SNAPSHOT_NONE, { ...SAMPLE_SNAPSHOT_DESCRIBED, source: SAMPLE_SNAPSHOT_NONE }, "settings", { snapshot: READY_PLAN }],
  ["Source, snapshot, taking", SAMPLE_SNAPSHOT_TAKING, { ...SAMPLE_SNAPSHOT_DESCRIBED, source: SAMPLE_SNAPSHOT_TAKING }, "settings", { snapshot: READY_PLAN }],
  ["Source, snapshot, not read", SAMPLE_SNAPSHOT_OFF, { ...SAMPLE_SNAPSHOT_DESCRIBED, source: SAMPLE_SNAPSHOT_OFF }, "settings", { snapshot: READY_PLAN }],
  ["Source, snapshot, delete", SAMPLE_SNAPSHOT_SOURCE, SAMPLE_SNAPSHOT_DESCRIBED, "settings", { snapshot: { ...READY_PLAN, confirming: true } }],
  ["Source, snapshot, tables not read", SAMPLE_SNAPSHOT_SOURCE, SAMPLE_SNAPSHOT_DESCRIBED, "settings", { snapshot: { plan: { status: "error", message: "golem cannot reach the server, so it cannot say which tables can be copied. Cannot connect to the postgres database at db.internal: timeout expired" } } }],
];

const DIALOGS: readonly [string, AddFormInitial][] = [
  ["Add dialog, kind", {}],
  ["Add dialog, kind, MCP", { kind: "mcp" }],
  ["Add dialog, files, checked", { step: "where", kind: "files", path: "~/Documents/bank/*.csv", check: { state: "ok", location: "~/Documents/bank/*.csv", result: SAMPLE_INSPECT_FILES } }],
  ["Add dialog, files, checking", { step: "where", kind: "files", path: "~/Documents/bank/*.csv", check: { state: "checking", location: "~/Documents/bank/*.csv" } }],
  ["Add dialog, files, not found", { step: "where", kind: "files", path: "~/Documents/bnak/*.csv", check: { state: "error", location: "~/Documents/bnak/*.csv", message: "No files match ~/Documents/bnak/*.csv." } }],
  ["Add dialog, database, not tested", { step: "where", kind: "database", host: "localhost", database: "shop_dev", user: "golem_ro", scope: "project" }],
  [
    "Add dialog, database, tested",
    { step: "where", kind: "database", host: "localhost", port: "5432", database: "shop_dev", user: "golem_ro", scope: "project", check: { state: "ok", location: "postgres://golem_ro@localhost:5432/shop_dev", result: SAMPLE_INSPECT_PG } },
  ],
  [
    "Add dialog, database, login can write",
    { step: "where", kind: "database", host: "db.internal", port: "5432", database: "shop", user: "golem_ro", scope: "project", check: { state: "ok", location: "postgres://golem_ro@db.internal:5432/shop", result: SAMPLE_INSPECT_PG_WRITABLE } },
  ],
  [
    "Add dialog, database, could not connect",
    {
      step: "where",
      kind: "database",
      host: "db.internal",
      database: "shop",
      user: "golem_ro",
      check: { state: "error", location: "postgres://golem_ro@db.internal/shop", message: "Cannot connect to the postgres database at db.internal: password authentication failed for user \"golem_ro\"" },
    },
  ],
  ["Add dialog, URL, checked", { step: "where", kind: "url", url: SAMPLE_URL_ADDRESS, urlCheck: { state: "ok", location: SAMPLE_URL_ADDRESS, result: SAMPLE_URL_CHECK } }],
  [
    "Add dialog, URL, refused",
    { step: "where", kind: "url", url: "http://data.example.org/trips.csv", urlCheck: { state: "error", location: "http://data.example.org/trips.csv", message: "Only https URLs can be fetched, not 'http'." } },
  ],
  ["Add dialog, privacy, URL", { step: "privacy", kind: "url", url: SAMPLE_URL_ADDRESS, name: "bike_trips", privacy: "open", refresh: "daily", urlCheck: { state: "ok", location: SAMPLE_URL_ADDRESS, result: SAMPLE_URL_CHECK } }],
  ["Add dialog, privacy, files", { step: "privacy", kind: "files", path: "~/Documents/bank/*.csv", check: { state: "ok", location: "~/Documents/bank/*.csv", result: SAMPLE_INSPECT_FILES } }],
  [
    "Add dialog, privacy, database, add failed",
    {
      step: "privacy",
      kind: "database",
      host: "localhost",
      port: "5432",
      database: "shop_dev",
      user: "golem_ro",
      scope: "project",
      check: { state: "ok", location: "postgres://golem_ro@localhost:5432/shop_dev", result: SAMPLE_INSPECT_PG },
      error: "password authentication failed for user \"golem_ro\"",
    },
  ],
];

const PANELS: readonly [string, DataAnswer<DataListResult> | null, string | null][] = [
  ["Data", { status: "ready", data: SAMPLE_DATA_LIST }, SAMPLE_BANK.name],
  ["Data, empty", { status: "ready", data: { sources: [] } }, null],
  ["Data, loading", null, null],
  ["Data, not available yet", { status: "missing" }, null],
  ["Data, downloading", { status: "ready", data: SAMPLE_DOWNLOADING_LIST }, SAMPLE_BIKES_DOWNLOADING.name],
  ["Data, taking a snapshot", { status: "ready", data: SAMPLE_SNAPSHOT_LIST }, SAMPLE_SNAPSHOT_RETAKING.name],
];

/** The Data section of the gallery: the panel, the source page's tabs, and the three steps of the add dialog. */
export function DataGallery({ theme, id }: { theme: string; id: string }) {
  return (
    <section className="mt-6" id={id}>
      <h3 className="mb-2 font-mono text-xs text-faint">Data</h3>
      <div className="flex flex-wrap gap-4">
        {PANELS.map(([label, answer, selected]) => (
          <div key={label} className="h-96 w-67 overflow-hidden rounded-lg border border-line">
            <SidebarPanel title="Data" label={`${label}, ${theme}`} onHide={() => {}}>
              <DataPanel answer={answer} folder={SAMPLE_FOLDER} selected={selected} onNavigate={() => {}} onAdd={() => {}} onCancelDownload={() => {}} />
            </SidebarPanel>
          </div>
        ))}
      </div>
      {STORIES.map(([title, source, described, tab, extra]) => (
        <Story key={title} title={title} theme={theme} source={source} described={described} tab={tab} {...extra} />
      ))}
      <div className="mt-4 flex flex-wrap items-start gap-4">
        {DIALOGS.map(([title, initial]) => (
          <div key={title} role="region" aria-label={`${title}, ${theme}`} className="w-full max-w-2xl rounded-lg border border-line bg-surface p-5 text-ink shadow-soft">
            <AddForm
              inline
              folder={SAMPLE_FOLDER}
              onInspect={() => new Promise(() => {})}
              onCheckUrl={() => new Promise(() => {})}
              onAdd={() => new Promise(() => {})}
              onAdded={() => {}}
              onCancel={() => {}}
              onOpenMcp={() => {}}
              initial={initial}
            />
          </div>
        ))}
      </div>
    </section>
  );
}
