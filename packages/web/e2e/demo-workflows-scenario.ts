// The story of the workflows clip (`just demo-web workflows`): a monthly invoice summary. A
// workflow is a Python file in golem's workflows folder, so the file below is a real one, and the
// invoices it reads are real files. Only the model's one reply is scripted.

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { FakeModel } from "./fake-model.ts";

export const INVOICES_TITLE = "Monthly invoices";
export const INVOICES_MONTH = "2026-10";
export const INVOICES_REVIEW_ASK = "Send this summary to finance?";

/** One invoice a supplier sent: lines of `item,amount`. */
const INVOICES: Record<string, string[]> = {
  "acme-cloud-2026-10.csv": ["Compute,1840.00", "Storage,412.50", "Support plan,300.00", "Egress,96.20"],
  "northwind-print-2026-10.csv": ["Brochures,380.00", "Business cards,64.00", "Delivery,18.50"],
  "lumen-design-2026-10.csv": ["Logo refresh,1200.00", "Icon set,450.00", "Revisions,150.00", "Licence,90.00", "Rush fee,120.00"],
  "citywork-rent-2026-10.csv": ["Desk rent,720.00", "Meeting rooms,85.00"],
  // Another month: the workflow must leave it out.
  "acme-cloud-2026-09.csv": ["Compute,1710.00", "Storage,398.00"],
};

const WORKFLOW = `import csv
import time
from pathlib import Path

from golem.workflow import Run, workflow


def find_invoices(folder: str, month: str) -> list[str]:
    files = sorted(Path(folder).expanduser().glob(f"*-{month}.csv"))
    return [f.name for f in files]


def read_invoice(folder: str, name: str) -> dict:
    with open(Path(folder).expanduser() / name, encoding="utf-8") as handle:
        rows = [(item, float(amount)) for item, amount in csv.reader(handle)]
    time.sleep(0.45 * len(rows))  # the supplier export is slow to parse
    return {"supplier": Path(name).stem.rsplit("-", 2)[0].replace("-", " ").title(), "total": round(sum(a for _, a in rows), 2)}


def total_by_supplier(invoices: list[dict]) -> str:
    lines = [f"{inv['supplier']}: {inv['total']:,.2f}" for inv in invoices]
    grand = sum(inv["total"] for inv in invoices)
    return "\\n".join(lines + [f"Total: {grand:,.2f}"])


@workflow(
    inputs={"folder": str, "month": str},
    title="Monthly invoices",
    description="Totals each supplier's invoices for a month, drafts the note for finance, and waits for you to check it.",
)
async def monthly_invoices(run: Run) -> str:
    files = await run.step("Find the invoices", find_invoices, run.inputs["folder"], run.inputs["month"])
    invoices = await run.parallel(
        [run.step("Read an invoice", read_invoice, run.inputs["folder"], name, item=name, of=len(files)) for name in files],
        title="Each invoice",
    )
    totals = await run.step("Total by supplier", total_by_supplier, invoices)
    draft = await run.llm(
        f"Write two plain sentences for finance about the {run.inputs['month']} supplier invoices:\\n{totals}",
        key="draft",
        title="Draft the note",
    )
    reviewed = await run.review(draft, ask="${INVOICES_REVIEW_ASK}", title="Check the note")
    if reviewed["verdict"] == "reject":
        return "not sent"
    note = reviewed["text"] if reviewed["verdict"] == "edit" else draft
    await run.notify(note, title="Invoices ${INVOICES_MONTH} sent to finance")
    return note
`;

/** The workflow file in golem's own folder, and the folder of invoices it reads. Returns the invoices folder. */
export function writeInvoices(home: string, fakeHome: string): string {
  const workflows = path.join(home, "workflows");
  mkdirSync(workflows, { recursive: true });
  writeFileSync(path.join(workflows, "monthly_invoices.py"), WORKFLOW);
  const folder = path.join(fakeHome, "invoices");
  mkdirSync(folder, { recursive: true });
  for (const [name, rows] of Object.entries(INVOICES)) writeFileSync(path.join(folder, name), `${rows.join("\n")}\n`);
  return folder;
}

/** The model's one reply, which the review step then waits on. */
export function queueNote(model: FakeModel, delayMs = 60): void {
  model.reply(
    "October's supplier invoices come to 5,926.20 over four suppliers. Acme Cloud is the largest at 2,648.70, then Lumen Design at 2,010.00.",
    { delayMs },
  );
}
