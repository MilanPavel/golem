import type { DataDescribeResult, DataInspectResult, DataListResult, DataSnapshotPlanResult, DataSource, DataUrlCheckResult } from "../../store/data.ts";

/** Sources for the gallery and the tests. */
export const SAMPLE_FOLDER = "/Users/you/work/shop-api";

export const SAMPLE_BANK: DataSource = {
  name: "bank",
  kind: "files",
  scope: "user",
  location: "~/Documents/bank/*.csv",
  privacy: "local",
  status: "ready",
  tables: 1,
  rows: 18302,
  watch: true,
};

export const SAMPLE_SHOP_DEV: DataSource = {
  name: "shop_dev",
  kind: "postgres",
  scope: "project",
  project: SAMPLE_FOLDER,
  location: "postgres://golem_ro@localhost:5432/shop_dev",
  privacy: "open",
  status: "ready",
  tables: 3,
  rows: 27117,
  in_keychain: true,
};

export const SAMPLE_SHOP_PROD: DataSource = {
  name: "shop_prod",
  kind: "postgres",
  scope: "project",
  project: SAMPLE_FOLDER,
  location: "postgres://golem_ro@db.internal:5432/shop",
  privacy: "schema",
  status: "ready",
  tables: 2,
  in_keychain: true,
  timeout_s: 7,
  warning: "This login can change data. golem only reads, but a read-only login is safer. To make one: CREATE ROLE golem_ro LOGIN PASSWORD '...'; GRANT SELECT ON ALL TABLES IN SCHEMA public TO golem_ro;",
};

export const SAMPLE_LOGS: DataSource = {
  name: "logs",
  kind: "files",
  scope: "project",
  project: SAMPLE_FOLDER,
  location: "./var/log/*.jsonl",
  privacy: "open",
  status: "untrusted",
};

export const SAMPLE_READING: DataSource = {
  name: "receipts",
  kind: "files",
  scope: "user",
  location: "~/Documents/receipts/*.xlsx",
  privacy: "local",
  status: "reading",
};

export const SAMPLE_BROKEN: DataSource = {
  name: "archive",
  kind: "sqlite",
  scope: "user",
  location: "~/old/archive.db",
  privacy: "local",
  status: "error",
  error: "No such file: ~/old/archive.db",
};

export const SAMPLE_BUILTIN: DataSource = {
  name: "golem",
  kind: "builtin",
  scope: "builtin",
  location: "~/.golem/golem.db (read-only)",
  privacy: "open",
  status: "ready",
  tables: 2,
  rows: 1552,
};

export const SAMPLE_DATA_LIST: DataListResult = {
  sources: [SAMPLE_SHOP_DEV, SAMPLE_SHOP_PROD, SAMPLE_LOGS, SAMPLE_BANK, SAMPLE_READING, SAMPLE_BROKEN, SAMPLE_BUILTIN],
};

export const SAMPLE_BANK_DESCRIBED: DataDescribeResult = {
  source: SAMPLE_BANK,
  tables: [
    {
      name: "transactions",
      rows: 18302,
      columns: [
        { name: "date", type: "DATE", min: "2024-01-02", max: "2026-11-24" },
        { name: "description", type: "VARCHAR", distinct: 6120 },
        { name: "amount", type: "DECIMAL(10,2)", min: "-2450.00", max: "4120.00" },
        { name: "account", type: "VARCHAR", distinct: 2 },
      ],
    },
    {
      name: "accounts",
      rows: 2,
      columns: [
        { name: "id", type: "INT", distinct: 2 },
        { name: "name", type: "VARCHAR", distinct: 2 },
      ],
    },
  ],
  sample: {
    transactions: [
      ["2026-11-24", "SPOTIFY P1A2", -10.99, "checking"],
      ["2026-11-23", "LIDL 214", -34.2, "checking"],
      ["2026-11-22", "NETFLIX.COM", -13.99, "checking"],
      ["2026-11-21", "SALARY ACME SRO", 4120, "checking"],
    ],
    accounts: [
      [1, "checking"],
      [2, "savings"],
    ],
  },
  notes: "# bank\n\nMy bank's CSV exports, one file a month.\n",
  queries: [
    { name: "subscriptions this year", description: "rows that repeat monthly with the same amount", sql: "SELECT description, count(*) AS months\nFROM transactions\nWHERE amount < 0\nGROUP BY description\nHAVING months >= 3", last_run_at: "2026-11-25T09:10:00+00:00" },
    { name: "spending by month", sql: "SELECT month(date) AS month, -sum(amount) AS spent\nFROM transactions\nWHERE amount < 0\nGROUP BY month", last_run_at: null },
  ],
};

export const SAMPLE_PROD_DESCRIBED: DataDescribeResult = {
  source: SAMPLE_SHOP_PROD,
  tables: [
    {
      name: "users",
      rows: null,
      columns: [
        { name: "id", type: "BIGINT" },
        { name: "email", type: "TEXT" },
        { name: "plan_id", type: "INT" },
      ],
    },
    {
      name: "orders",
      rows: null,
      columns: [
        { name: "id", type: "BIGINT" },
        { name: "user_id", type: "BIGINT" },
        { name: "total", type: "NUMERIC(10,2)" },
      ],
    },
  ],
  sample: {},
  notes: null,
  queries: [],
};

export const SAMPLE_DEV_DESCRIBED: DataDescribeResult = {
  source: SAMPLE_SHOP_DEV,
  tables: [
    {
      name: "users",
      rows: 4210,
      columns: [
        { name: "id", type: "BIGINT" },
        { name: "email", type: "TEXT", distinct: 4210 },
        { name: "plan_id", type: "INT" },
        { name: "last_login_at", type: "TIMESTAMPTZ", null_fraction: 0.12 },
      ],
    },
  ],
  sample: { users: [[4210, "dev+4210@example.test", 2, "2026-11-24 18:02"], [4209, "dev+4209@example.test", 1, "2026-11-24 11:40"]] },
  notes: null,
  queries: [],
};

export const SAMPLE_BUILTIN_DESCRIBED: DataDescribeResult = {
  source: SAMPLE_BUILTIN,
  tables: [
    {
      name: "usage",
      rows: 1240,
      columns: [
        { name: "day", type: "DATE" },
        { name: "model", type: "VARCHAR", distinct: 11 },
        { name: "tokens_in", type: "BIGINT" },
      ],
    },
  ],
  sample: { usage: [["2026-11-25", "claude-sonnet-5-5", 182004]] },
  notes: null,
  queries: [{ name: "cost by model this month", sql: "SELECT model, sum(cost_usd) FROM usage GROUP BY model", last_run_at: null }],
};

/** What a check of a folder of CSV files found. */
export const SAMPLE_INSPECT_FILES: DataInspectResult = {
  kind: "files",
  files: 36,
  tables: [
    {
      name: "transactions",
      rows: 18302,
      columns: [
        { name: "date", type: "DATE" },
        { name: "description", type: "VARCHAR" },
        { name: "amount", type: "DECIMAL(10,2)" },
        { name: "account", type: "VARCHAR" },
      ],
    },
  ],
  sample: {
    transactions: [
      ["2026-11-24", "SPOTIFY P1A2", -10.99, "checking"],
      ["2026-11-23", "LIDL 214", -34.2, "checking"],
      ["2026-11-22", "NETFLIX.COM", -13.99, "checking"],
    ],
  },
  suggested_name: "bank",
  suggested_privacy: "local",
  privacy_reason: "The files are in your home folder and the columns look like money.",
  notes: ["amount is money: negative looks like money out", "delimiter is a semicolon, decimals use a comma"],
};

/** What a test of a database found. */
export const SAMPLE_INSPECT_PG: DataInspectResult = {
  kind: "postgres",
  tables: [
    { name: "users", rows: 4210, columns: [{ name: "id", type: "BIGINT" }, { name: "email", type: "TEXT" }] },
    { name: "orders", rows: 22904, columns: [{ name: "id", type: "BIGINT" }, { name: "total", type: "NUMERIC(10,2)" }] },
    { name: "plans", rows: 3, columns: [{ name: "id", type: "INT" }] },
  ],
  sample: { users: [[4210, "dev+4210@example.test"], [4209, "dev+4209@example.test"]] },
  suggested_name: "shop_dev",
  suggested_privacy: "open",
  privacy_reason: "The database is on localhost and the emails look like seed data.",
  notes: [],
  url: "postgres://golem_ro@localhost:5432/shop_dev",
  server_version: "PostgreSQL 17.2",
};

/** What a test of a database found when the login can write: the same, with the warning. */
export const SAMPLE_INSPECT_PG_WRITABLE: DataInspectResult = {
  ...SAMPLE_INSPECT_PG,
  tables: [...SAMPLE_INSPECT_PG.tables, { name: "audit.events", rows: 1200000, columns: [{ name: "id", type: "BIGINT" }] }],
  warning: "This login can change data. golem only reads, but a read-only login is safer. To make one: CREATE ROLE golem_ro LOGIN PASSWORD '...'; GRANT SELECT ON ALL TABLES IN SCHEMA public TO golem_ro;",
};

/** A time on a day, today or before, in the viewer's own time zone, as the daemon would write it. */
function localTime(daysAgo: number, hour: number): string {
  const at = new Date();
  at.setDate(at.getDate() - daysAgo);
  at.setHours(hour, 0, 0, 0);
  return at.toISOString();
}

const BIKES = "https://data.example.org/bikes/trips-2025.parquet";

/** A file on the web, downloaded this morning, refreshed every day. */
export const SAMPLE_BIKES: DataSource = {
  name: "bike_trips",
  kind: "url",
  scope: "user",
  location: BIKES,
  privacy: "open",
  status: "ready",
  tables: 1,
  rows: 4812330,
  refresh: "daily",
  downloaded_at: localTime(0, 6),
  download_bytes: 184_000_000,
};

/** The same source after a refresh failed: the last good copy is still read. */
export const SAMPLE_BIKES_FAILED: DataSource = {
  ...SAMPLE_BIKES,
  downloaded_at: localTime(1, 6),
  warning: "Refresh failed at 06:00: 404 Not Found. Showing the copy from yesterday 06:00.",
};

/** The same source on its first download: nothing to read yet, half of it here. */
export const SAMPLE_BIKES_DOWNLOADING: DataSource = {
  name: "bike_trips",
  kind: "url",
  scope: "user",
  location: BIKES,
  privacy: "open",
  status: "reading",
  refresh: "daily",
  download_done: 92_000_000,
  download_total: 184_000_000,
};

/** A refresh of a source that has a copy: it is read as before while the new one comes. */
export const SAMPLE_BIKES_REFRESHING: DataSource = { ...SAMPLE_BIKES, download_done: 61_000_000, download_total: 184_000_000 };

export const SAMPLE_DOWNLOADING_LIST: DataListResult = { sources: [SAMPLE_BIKES_DOWNLOADING, SAMPLE_BANK, SAMPLE_BUILTIN] };

export const SAMPLE_BIKES_DESCRIBED: DataDescribeResult = {
  source: SAMPLE_BIKES,
  tables: [
    {
      name: "trips",
      rows: 4812330,
      columns: [
        { name: "started_at", type: "TIMESTAMP", min: "2025-01-01 00:02:11", max: "2025-12-31 23:58:40" },
        { name: "duration_s", type: "BIGINT", min: "60", max: "86340" },
        { name: "start_station", type: "VARCHAR", distinct: 912 },
        { name: "member", type: "BOOLEAN" },
      ],
    },
  ],
  sample: {
    trips: [
      ["2025-12-31 23:58:40", 412, "Main St", true],
      ["2025-12-31 23:41:09", 903, "Harbour", false],
    ],
  },
  notes: null,
  queries: [],
};

/** What Check found for the address of a Parquet file. */
export const SAMPLE_URL_CHECK: DataUrlCheckResult = { kind: "parquet", size: 184_000_000, host: "data.example.org" };

export const SAMPLE_URL_ADDRESS = BIKES;

/** A Postgres source with a snapshot of two tables, taken today, that it reads. The third table is read live. */
export const SAMPLE_SNAPSHOT_SOURCE: DataSource = {
  name: "shop_db",
  kind: "postgres",
  scope: "user",
  location: "postgres://golem_ro@db.internal:5432/shop",
  privacy: "local",
  status: "ready",
  tables: 3,
  rows: 2_148_000,
  in_keychain: true,
  timeout_s: 15,
  refresh: "daily",
  snapshot: { on: true, taken_at: localTime(0, 14), tables: ["orders", "customers"], bytes: 138_000_000 },
};

/** The same source with its snapshot taken and not read: the server answers. */
export const SAMPLE_SNAPSHOT_OFF: DataSource = { ...SAMPLE_SNAPSHOT_SOURCE, snapshot: { on: false, taken_at: localTime(0, 14), tables: ["orders", "customers"], bytes: 138_000_000 } };

/** A source nobody has taken a snapshot of yet. */
export const SAMPLE_SNAPSHOT_NONE: DataSource = { ...SAMPLE_SNAPSHOT_SOURCE, refresh: null, snapshot: null };

/** The first snapshot, one table of two done. */
export const SAMPLE_SNAPSHOT_TAKING: DataSource = { ...SAMPLE_SNAPSHOT_NONE, snapshot: { on: false, tables: [], bytes: 0, taking_done: 1, taking_total: 2, taking_table: "customers" } };

/** A retake while the source reads the snapshot it has. */
export const SAMPLE_SNAPSHOT_RETAKING: DataSource = { ...SAMPLE_SNAPSHOT_SOURCE, snapshot: { ...SAMPLE_SNAPSHOT_SOURCE.snapshot, on: true, taking_done: 0, taking_total: 2, taking_table: "orders" } };

/** A retake that failed: the snapshot it had is still read. */
export const SAMPLE_SNAPSHOT_FAILED: DataSource = {
  ...SAMPLE_SNAPSHOT_SOURCE,
  snapshot: { ...SAMPLE_SNAPSHOT_SOURCE.snapshot, on: true, error: "The snapshot failed at 06:00: Cannot connect to the postgres database at db.internal: timeout expired. Showing the snapshot from today 14:00." },
};

/** The server cannot be reached, and the copied tables still work. */
export const SAMPLE_SNAPSHOT_OFFLINE: DataSource = {
  ...SAMPLE_SNAPSHOT_SOURCE,
  tables: 2,
  snapshot: { ...SAMPLE_SNAPSHOT_SOURCE.snapshot, on: true, error: "golem cannot reach the server, so only the tables in the snapshot work. Cannot connect to the postgres database at db.internal: timeout expired" },
};

export const SAMPLE_SNAPSHOT_DESCRIBED: DataDescribeResult = {
  source: SAMPLE_SNAPSHOT_SOURCE,
  tables: [
    {
      name: "orders",
      rows: 2_100_000,
      columns: [
        { name: "id", type: "BIGINT", min: "1", max: "2100000" },
        { name: "customer_id", type: "BIGINT" },
        { name: "total", type: "DECIMAL(12,2)", min: "0.50", max: "9800.00" },
        { name: "placed_at", type: "TIMESTAMP", min: "2024-01-01 00:03:12", max: "2026-11-29 13:58:40" },
      ],
    },
    {
      name: "customers",
      rows: 48_000,
      columns: [
        { name: "id", type: "BIGINT" },
        { name: "name", type: "VARCHAR", distinct: 47_100 },
        { name: "city", type: "VARCHAR", distinct: 312 },
      ],
    },
    {
      name: "events",
      rows: 310_000_000,
      live: true,
      columns: [
        { name: "id", type: "BIGINT" },
        { name: "kind", type: "VARCHAR" },
        { name: "at", type: "TIMESTAMP" },
      ],
    },
  ],
  sample: {},
  notes: null,
  queries: [],
};

/** What the plan says of the three tables: two fit, the third is over the cap. */
export const SAMPLE_SNAPSHOT_PLAN: DataSnapshotPlanResult = {
  cap: 2_000_000_000,
  tables: [
    { name: "orders", rows: 2_100_000, bytes: 134_000_000, fits: true },
    { name: "customers", rows: 48_000, bytes: 4_000_000, fits: true },
    { name: "events", rows: 310_000_000, bytes: 6_200_000_000, fits: false, reason: "too big for a snapshot at the 2 GB cap" },
  ],
};

export const SAMPLE_SNAPSHOT_LIST: DataListResult = { sources: [SAMPLE_SNAPSHOT_RETAKING, SAMPLE_BANK, SAMPLE_BUILTIN] };
