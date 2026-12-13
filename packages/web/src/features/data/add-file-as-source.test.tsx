import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { FileChips } from "../composer/file-chips.tsx";
import { MessageFiles } from "../chat/message-files.tsx";
import type { DraftFile } from "../../store/drafts.ts";
import { createPage } from "../../store/page.ts";
import { PageProvider } from "../../store/page-context.tsx";
import { fakeClient, fakeFrame } from "../../store/test-support.ts";
import { AddFileAsSource, SourceOfferContext, isTableFile, type SourceDialogProps } from "./add-file-as-source.tsx";
import { SAMPLE_BANK, SAMPLE_BANK_DESCRIBED, SAMPLE_INSPECT_FILES } from "./sample.ts";

const chip = (name: string, patch: Partial<DraftFile> = {}): DraftFile => ({
  id: name,
  name,
  size: 9_800,
  dimensions: null,
  status: "done",
  sent: 1,
  total: 1,
  fileId: `file_${name}`,
  reason: null,
  preview: null,
  isFile: true,
  ...patch,
});

function mountOn(ui: React.ReactNode, setup?: (fake: ReturnType<typeof fakeClient>) => void) {
  const fake = fakeClient();
  setup?.(fake);
  const page = createPage(fake.client, { frame: fakeFrame(), doc: new EventTarget() as unknown as Document });
  page.start();
  render(<PageProvider page={page}>{ui}</PageProvider>);
  return fake;
}

test("only a csv or tsv is a table to add", () => {
  expect(["rows.csv", "ROWS.TSV", "a.b.csv"].map(isTableFile)).toEqual([true, true, true]);
  expect(["rows.txt", "main.rs", "data.json", "csv", "pic.png"].map(isTableFile)).toEqual([false, false, false, false, false]);
});

test("the action is on the chip of a ready csv and on no other chip", () => {
  mountOn(<FileChips files={[chip("rows.csv"), chip("main.rs"), chip("data.json")]} onRemove={vi.fn()} onRetry={vi.fn()} />);
  expect(screen.getAllByRole("button", { name: "Add as a data source" })).toHaveLength(1);
  const tile = screen.getByRole("listitem", { name: /^rows\.csv/ });
  expect(within(tile).getByRole("button", { name: "Add as a data source" })).toBeTruthy();
});

test("a csv that is still uploading or failed is not offered", () => {
  mountOn(<FileChips files={[chip("a.csv", { status: "uploading", sent: 1, total: 2 }), chip("b.tsv", { status: "failed", reason: "too big" })]} onRemove={vi.fn()} onRetry={vi.fn()} />);
  expect(screen.queryByRole("button", { name: "Add as a data source" })).toBeNull();
});

test("without a page there is nothing to open, so nothing is offered", () => {
  render(<FileChips files={[chip("rows.csv")]} onRemove={vi.fn()} onRetry={vi.fn()} />);
  expect(screen.queryByRole("button", { name: "Add as a data source" })).toBeNull();
});

test("the card of a sent csv has the action and says what the model got; a text file has neither", () => {
  const files = [
    { id: "t1", name: "rows.csv", mime: "text/csv", size: 480_000 },
    { id: "t2", name: "notes.txt", mime: "text/plain", size: 480_000 },
  ];
  const forms = { t1: { form: "note" as const, by: "table", model: null }, t2: { form: "note" as const, by: "pages", model: null } };
  mountOn(<MessageFiles files={files} forms={forms} />);
  const card = screen.getByRole("group", { name: /^rows\.csv/ });
  expect(card.textContent).toContain("the model got the columns and the first 20 rows; it reads the rest in pages");
  expect(within(card).getByRole("button", { name: "Add as a data source" })).toBeTruthy();
  const text = screen.getByRole("group", { name: /^notes\.txt/ });
  expect(within(text).queryByRole("button", { name: "Add as a data source" })).toBeNull();
  expect(text.textContent).toContain("too long to send whole; the model reads it in pages");
});

test("the action opens Add a source for that file, adds it, and says added as @name with a link to it", async () => {
  const user = userEvent.setup();
  history.replaceState(null, "", "/");
  const fake = mountOn(<MessageFiles files={[{ id: "t1", name: "bank.csv", mime: "text/csv", size: 9_800 }]} />, ({ raw }) => {
    raw.inspectData.mockResolvedValue(SAMPLE_INSPECT_FILES);
    raw.addData.mockResolvedValue({ source: SAMPLE_BANK });
    raw.describeData.mockResolvedValue(SAMPLE_BANK_DESCRIBED);
  });
  await user.click(screen.getByRole("button", { name: "Add as a data source" }));
  const dialog = await screen.findByRole("dialog", { name: "Add a source" });
  // It opens on the path, since a stored copy is not a place to read from; the name is the file's.
  expect(within(dialog).getByRole("textbox", { name: "Path" })).toBeTruthy();
  expect(dialog.textContent).toContain("golem keeps its own copy of bank.csv");
  await user.type(within(dialog).getByRole("textbox", { name: "Path" }), "~/Documents/bank/bank.csv");
  await user.click(within(dialog).getByRole("button", { name: "Next" }));
  expect((within(dialog).getByRole("textbox", { name: "Name" }) as HTMLInputElement).value).toBe("bank");
  await user.click(within(dialog).getByRole("button", { name: "Add source" }));
  await waitFor(() => expect(fake.raw.addData).toHaveBeenCalledWith({ name: "bank", location: "~/Documents/bank/bank.csv", kind: "files", privacy: "local", scope: "user", watch: true }));
  const link = await screen.findByRole("link", { name: "@bank" });
  expect(screen.queryByRole("button", { name: "Add as a data source" })).toBeNull();
  expect(link.getAttribute("href")).toBe("/data/bank");
  await user.click(link);
  expect(location.pathname).toBe("/data/bank");
});

test("a refused add is said in the dialog and the action stays", async () => {
  const user = userEvent.setup();
  mountOn(<MessageFiles files={[{ id: "t1", name: "bank.csv", mime: "text/csv", size: 9_800 }]} />, ({ raw }) => {
    raw.inspectData.mockResolvedValue(SAMPLE_INSPECT_FILES);
    raw.addData.mockRejectedValue(new Error("no such file"));
  });
  await user.click(screen.getByRole("button", { name: "Add as a data source" }));
  const dialog = await screen.findByRole("dialog", { name: "Add a source" });
  await user.type(within(dialog).getByRole("textbox", { name: "Path" }), "/nope.csv");
  await user.click(within(dialog).getByRole("button", { name: "Next" }));
  await user.click(within(dialog).getByRole("button", { name: "Add source" }));
  expect(await within(dialog).findByText(/no such file/)).toBeTruthy();
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(screen.getByRole("button", { name: "Add as a data source" })).toBeTruthy();
});

test("a stand-in offer can replace the page's", async () => {
  const user = userEvent.setup();
  const seen: string[] = [];
  const Dialog = ({ open, fileName, onAdded }: SourceDialogProps) =>
    open ? (
      <button type="button" onClick={() => onAdded({ ...SAMPLE_BANK, name: "rows" })}>
        add {fileName}
      </button>
    ) : null;
  render(
    <SourceOfferContext.Provider value={{ Dialog, go: (path) => seen.push(path) }}>
      <AddFileAsSource name="rows.csv" />
    </SourceOfferContext.Provider>,
  );
  await user.click(screen.getByRole("button", { name: "Add as a data source" }));
  await user.click(screen.getByRole("button", { name: "add rows.csv" }));
  await user.click(screen.getByRole("link", { name: "@rows" }));
  expect(seen).toEqual(["/data/rows"]);
});
