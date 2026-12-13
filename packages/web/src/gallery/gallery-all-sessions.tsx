import type { SessionSummary } from "../store/session-list.ts";
import { AllSessionsView } from "../features/sessions/index.ts";

const NOW = Date.parse("2026-11-01T12:00:00Z");

function row(id: string, title: string | null, cwd: string | null, minutes: number, extra: Partial<SessionSummary> = {}): SessionSummary {
  const at = new Date(NOW - minutes * 60_000).toISOString();
  return { session_id: id, created_at: at, updated_at: at, last_seq: 1, model_profile: "default", status: "idle", cwd, title, ...extra };
}

const CLAUDE: SessionSummary = {
  ...row("x1", "Timeline bug in the transcript reader", "/Users/you/repos/golem", 3),
  origin: "claude-code",
  external: { tool: "claude-code", source_id: "src-x1", transcript_path: "/x/x1.jsonl", cwd: "/Users/you/repos/golem", live: "working", read_only: true, last_via: null },
};

const SESSIONS: SessionSummary[] = [
  row("a", "UTF-8 split in the socket client", "/Users/you/repos/golem", 1, { status: "waiting" }),
  row("b", "ADR-028: the web gateway", "/Users/you/repos/golem", 2, { status: "running" }),
  CLAUDE,
  row("c", "Invoke /ship from the composer", "/Users/you/repos/golem", 75),
  row("d", "Weekday PR digest, draft", "/Users/you/notes", 60 * 26, { origin: "routine:pr-digest" }),
  row("e", null, "/Users/you/notes", 60 * 24 * 12),
  row("f", "A scratch session", null, 60 * 24 * 40),
];

const STORIES = [
  ["every session", { source: "all", activity: "all", groupBy: "none", sortBy: "activity", status: "all" }, ""],
  ["by folder, last 7 days", { source: "all", activity: "7d", groupBy: "folder", sortBy: "name", status: "all" }, ""],
  ["nothing matches", { source: "all", activity: "all", groupBy: "none", sortBy: "activity", status: "all" }, "zzz"],
] as const;

/** The All sessions page in its main area: the full list, grouped by folder with a filter, and the empty state. */
export function AllSessionsGallery({ theme }: { theme: string }) {
  return (
    <section className="mt-6" id={`${theme === "kiln" ? "kiln-" : ""}all-sessions`}>
      <h3 className="mb-2 font-mono text-xs text-faint">All sessions</h3>
      <div className="flex flex-col gap-4">
        {STORIES.map(([label, prefs, search]) => (
          <figure key={label} className="m-0 flex flex-col gap-1">
            <figcaption className="font-mono text-xs text-faint">{label}</figcaption>
            <div role="region" aria-label={`All sessions, ${label}, ${theme}`} className="flex h-120 overflow-hidden rounded-lg border border-line bg-bg">
              <AllSessionsView
                sessions={SESSIONS}
                now={NOW}
                onNavigate={() => {}}
                actions={{ rename: () => Promise.resolve(), close: () => Promise.resolve() }}
                prefs={prefs}
                search={search}
              />
            </div>
          </figure>
        ))}
      </div>
    </section>
  );
}
