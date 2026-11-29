// The data demo: a small shop keeps orders.csv and customers.csv in ~/shop-data. The clip adds the
// folder as a source, then asks which customers grew most last quarter. The engine, the SQL and
// the table are real; the model's replies are scripted.

import { cpSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { FakeModel } from "./fake-model.ts";

export const DATA_TITLE = "Customer growth";
export const DATA_ASK = "Which customers grew most last quarter?";
/** Where the files are, as a person types it. The daemon runs with HOME set to the clip's home. */
export const DATA_FOLDER = "~/shop-data";
export const DATA_SOURCE = "shop";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Copies the two CSV files into <home>/shop-data. */
export function writeShopData(home: string): string {
  const dir = path.join(home, "shop-data");
  mkdirSync(dir, { recursive: true });
  cpSync(path.join(HERE, "demo-data/shop"), dir, { recursive: true });
  return dir;
}

export const DATA_SQL =
  "SELECT c.name, round(sum(o.total) FILTER (WHERE o.order_date < '2026-07-01'), 2) AS q2, " +
  "round(sum(o.total) FILTER (WHERE o.order_date >= '2026-07-01'), 2) AS q3, round(q3 - q2, 2) AS growth " +
  "FROM orders o JOIN customers c USING (customer_id) " +
  "WHERE o.order_date >= '2026-04-01' AND o.order_date < '2026-10-01' " +
  "GROUP BY c.name HAVING q2 > 0 ORDER BY growth DESC LIMIT 3";

/** Read the tables, run the query, answer in one sentence. The numbers are what the files give. */
export function queueData(model: FakeModel, delayMs = 40): void {
  model.toolCall("data_describe", { source: DATA_SOURCE }, { delayMs });
  model.toolCall("data_query", { source: DATA_SOURCE, sql: DATA_SQL }, { delayMs });
  model.reply(
    "Mila Horak grew most: her orders went from 93.92 in Q2 to 367.40 in Q3, up 273.48. " +
      "Hana Novak (+182.58) and Nina Vogel (+110.38) follow. I compared only customers who also ordered in Q2.",
    { delayMs },
  );
}
