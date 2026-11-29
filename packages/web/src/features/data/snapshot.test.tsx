import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { createPage } from "../../store/page.ts";
import { fakeClient } from "../../store/test-support.ts";
import { DataPanel } from "./data-panel.tsx";
import { SAMPLE_BUILTIN, SAMPLE_SNAPSHOT_DESCRIBED, SAMPLE_SNAPSHOT_FAILED, SAMPLE_SNAPSHOT_LIST, SAMPLE_SNAPSHOT_NONE, SAMPLE_SNAPSHOT_OFF, SAMPLE_SNAPSHOT_PLAN, SAMPLE_SNAPSHOT_RETAKING, SAMPLE_SNAPSHOT_SOURCE } from "./sample.ts";
import { SourcePage, type SourcePageProps } from "./source-page.tsx";
import type { SnapshotActions } from "./snapshot-section.tsx";
import { profileOfTable } from "./table-sample.ts";

function actions(over: Partial<SnapshotActions> = {}): SnapshotActions {
  return {
    onPlan: () => Promise.resolve(SAMPLE_SNAPSHOT_PLAN),
    onTake: () => Promise.resolve(),
    onDelete: () => Promise.resolve(),
    onSwitch: () => Promise.resolve(),
    onCancel: () => Promise.resolve(),
    ...over,
  };
}

function page(over: Partial<SourcePageProps> = {}): SourcePageProps {
  return {
    source: SAMPLE_SNAPSHOT_SOURCE,
    described: SAMPLE_SNAPSHOT_DESCRIBED,
    notes: { state: "ready", text: null, path: null },
    tab: "settings",
    onTab: () => {},
    onAsk: () => {},
    onAskQuery: () => {},
    onRunQuery: () => Promise.reject(new Error("no")),
    onTryQuery: () => Promise.reject(new Error("no")),
    onSaveQuery: () => Promise.resolve(),
    onRemoveQuery: () => Promise.resolve(),
    onLoadProfile: (table) => Promise.resolve(profileOfTable("shop_db", SAMPLE_SNAPSHOT_DESCRIBED.tables.find((each) => each.name === table))),
    onBrowse: () => Promise.resolve({ columns: [], rows: [], total_rows: 0, elapsed_ms: 0 }),
    onAskView: () => {},
    onSaveNotes: () => Promise.resolve(""),
    onDraftNotes: () => Promise.resolve(""),
    onPrivacy: () => Promise.resolve(),
    onWatch: () => Promise.resolve(),
    onRemove: () => Promise.resolve(),
    snapshot: actions(),
    ...over,
  };
}

test("the checklist ticks what the last snapshot had, shows the estimate, and a table over the cap says why and cannot be ticked", async () => {
  const user = userEvent.setup();
  const onTake = vi.fn().mockResolvedValue(undefined);
  render(<SourcePage {...page({ source: SAMPLE_SNAPSHOT_NONE, snapshot: actions({ onTake }) })} />);
  expect(await screen.findByRole("checkbox", { name: /orders/ })).toBeTruthy();
  const big = screen.getByRole("checkbox", { name: /events/ }) as HTMLInputElement;
  expect(big.disabled).toBe(true);
  expect(big.checked).toBe(false);
  expect(screen.getByText(/310 M rows · too big for a snapshot at the 2 GB cap/)).toBeTruthy();
  expect(screen.getByText("about 138 MB")).toBeTruthy();
  await user.click(screen.getByRole("checkbox", { name: /customers/ }));
  expect(screen.getByText("about 134 MB")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Take snapshot" }));
  expect(onTake).toHaveBeenCalledWith(["orders"]);
});

test("nothing ticked says so, and the button has nothing to take", async () => {
  const user = userEvent.setup();
  render(<SourcePage {...page({ source: SAMPLE_SNAPSHOT_NONE })} />);
  await user.click(await screen.findByRole("checkbox", { name: /orders/ }));
  await user.click(screen.getByRole("checkbox", { name: /customers/ }));
  expect(screen.getByText("no table ticked")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Take snapshot" }) as HTMLButtonElement).disabled).toBe(true);
});

test("a table the server gave no row count for takes a size that is not known, and says so", async () => {
  const plan = { cap: 2_000_000_000, tables: [{ name: "audit", fits: true }] };
  render(<SourcePage {...page({ source: SAMPLE_SNAPSHOT_NONE, snapshot: actions({ onPlan: () => Promise.resolve(plan) }) })} />);
  expect(await screen.findByText(/rows not known/)).toBeTruthy();
  expect(screen.getByText("size not known")).toBeTruthy();
});

test("after a take the switch says what is read, and moving it asks for the other", async () => {
  const user = userEvent.setup();
  const onSwitch = vi.fn().mockResolvedValue(undefined);
  const { rerender } = render(<SourcePage {...page({ snapshot: actions({ onSwitch }) })} />);
  await screen.findByRole("checkbox", { name: /orders/ });
  expect(screen.getByRole("radio", { name: "Snapshot" }).getAttribute("aria-checked")).toBe("true");
  expect(screen.getByText("taken today 14:00 · 2 tables · 138 MB")).toBeTruthy();
  await user.click(screen.getByRole("radio", { name: "Live" }));
  expect(onSwitch).toHaveBeenCalledWith(false);
  rerender(<SourcePage {...page({ source: SAMPLE_SNAPSHOT_OFF, snapshot: actions({ onSwitch }) })} />);
  await user.click(screen.getByRole("radio", { name: "Snapshot" }));
  expect(onSwitch).toHaveBeenLastCalledWith(true);
});

test("Take again takes the same tables again, and a refusal is said in deny", async () => {
  const user = userEvent.setup();
  const onTake = vi.fn().mockRejectedValue(new Error("golem cannot reach the server."));
  render(<SourcePage {...page({ snapshot: actions({ onTake }) })} />);
  const reading = await screen.findByRole("radiogroup", { name: "Reading" });
  const box = reading.closest("[data-snapshot-reading]") as HTMLElement;
  await user.click(within(box).getByRole("button", { name: /Take again/ }));
  expect(onTake).toHaveBeenCalledWith(null);
  expect((await screen.findByRole("alert")).textContent).toBe("golem cannot reach the server.");
});

test("Delete asks once, and Keep it asks for nothing", async () => {
  const user = userEvent.setup();
  const onDelete = vi.fn().mockResolvedValue(undefined);
  render(<SourcePage {...page({ snapshot: actions({ onDelete }) })} />);
  await screen.findByRole("checkbox", { name: /orders/ });
  await user.click(screen.getByRole("button", { name: "Delete snapshot" }));
  expect(onDelete).not.toHaveBeenCalled();
  const ask = screen.getByRole("alertdialog", { name: "Delete the snapshot" });
  expect(ask.textContent).toContain("Delete the snapshot of shop_db? The files go and the source reads the server again.");
  await user.click(within(ask).getByRole("button", { name: "Keep it" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(onDelete).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Delete snapshot" }));
  await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete snapshot" }));
  expect(onDelete).toHaveBeenCalledTimes(1);
});

test("the plan that cannot be read says why, and the copied tables still work", async () => {
  const onPlan = vi.fn().mockRejectedValue(new Error("golem cannot reach the server, so it cannot say which tables can be copied."));
  render(<SourcePage {...page({ snapshot: actions({ onPlan }) })} />);
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("cannot reach the server");
  expect(alert.textContent).toContain("The tables in the snapshot still work without the server.");
});

test("Settings changes how often the snapshot is taken again, and a source with no snapshot has no such choice", async () => {
  const user = userEvent.setup();
  const onRefreshSetting = vi.fn().mockResolvedValue(undefined);
  const { rerender } = render(<SourcePage {...page({ onRefreshSetting })} />);
  await screen.findByRole("checkbox", { name: /orders/ });
  expect(screen.getByRole("radio", { name: "Every day" }).getAttribute("aria-checked")).toBe("true");
  await user.click(screen.getByRole("radio", { name: "Only when I press Take again" }));
  expect(onRefreshSetting).toHaveBeenCalledWith("manual");
  rerender(<SourcePage {...page({ source: SAMPLE_SNAPSHOT_NONE, onRefreshSetting })} />);
  expect(screen.queryByRole("radio", { name: "Every week" })).toBeNull();
});

test("the header says how old the snapshot is, with Take again, and a failed take says so in deny", async () => {
  const user = userEvent.setup();
  const onTake = vi.fn().mockResolvedValue(undefined);
  const { rerender } = render(<SourcePage {...page({ tab: "tables", snapshot: actions({ onTake }) })} />);
  expect(screen.getByText("▣ Snapshot taken today 14:00 · 2 tables · 138 MB · taken again every day")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: /Take again/ }));
  expect(onTake).toHaveBeenCalledWith(null);
  rerender(<SourcePage {...page({ tab: "tables", source: SAMPLE_SNAPSHOT_FAILED, snapshot: actions({ onTake }) })} />);
  expect(screen.getByText(/^The snapshot failed at 06:00/).className).toContain("text-deny");
  rerender(<SourcePage {...page({ tab: "tables", source: SAMPLE_SNAPSHOT_OFF, snapshot: actions({ onTake }) })} />);
  expect(screen.queryByText(/^▣ Snapshot taken/)).toBeNull();
});

test("a table read live is marked live in the list of tables and above its columns", () => {
  render(<SourcePage {...page({ tab: "tables" })} />);
  const list = screen.getByRole("list", { name: "Tables" });
  expect(within(list).getAllByText("live")).toHaveLength(1);
  expect(within(within(list).getByText("events").closest("li") as HTMLElement).getByText("live")).toBeTruthy();
  expect(within(within(list).getByText("orders").closest("li") as HTMLElement).queryByText("live")).toBeNull();
});

test("while a snapshot is taken the list and the page show a bar with Cancel", async () => {
  const user = userEvent.setup();
  const onCancel = vi.fn().mockResolvedValue(undefined);
  render(<SourcePage {...page({ tab: "tables", source: SAMPLE_SNAPSHOT_RETAKING, snapshot: actions({ onCancel }) })} />);
  expect(screen.getByRole("progressbar", { name: "Snapshot of shop_db" }).getAttribute("aria-valuetext")).toBe("orders · 0 of 2 tables");
  await user.click(screen.getByRole("button", { name: "Cancel the snapshot of shop_db" }));
  expect(onCancel).toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: /Take again/ })).toBeNull();
});

test("the list shows the bar of a snapshot and Cancel names the source", async () => {
  const user = userEvent.setup();
  const onCancelDownload = vi.fn();
  render(<DataPanel answer={{ status: "ready", data: SAMPLE_SNAPSHOT_LIST }} folder={null} selected={null} onNavigate={() => {}} onAdd={() => {}} onCancelDownload={onCancelDownload} />);
  await user.click(screen.getByRole("button", { name: "Cancel the snapshot of shop_db" }));
  expect(onCancelDownload).toHaveBeenCalledWith(expect.objectContaining({ name: "shop_db" }));
  expect(screen.queryByRole("progressbar", { name: "Snapshot of bank" })).toBeNull();
  expect(SAMPLE_BUILTIN.name).toBe("golem");
});

test("the page's actions go to the client with the project, and tables of the last snapshot are sent as none", async () => {
  const fake = fakeClient();
  const { actions: pageActions } = createPage(fake.client);
  expect(await pageActions.dataSnapshotPlan("shop_db", null)).toEqual({ tables: [], cap: 2_000_000_000 });
  await pageActions.dataSnapshotPlan("shop_db", "/work/shop");
  await pageActions.dataSnapshotTake("shop_db", ["orders"], null);
  await pageActions.dataSnapshotTake("shop_db", null, "/work/shop");
  await pageActions.dataSnapshotDelete("shop_db", null);
  await pageActions.dataSnapshotDelete("shop_db", "/work/shop");
  await waitFor(() => expect(fake.raw.deleteDataSnapshot).toHaveBeenCalledTimes(2));
  expect(fake.raw.planDataSnapshot.mock.calls).toEqual([["shop_db"], ["shop_db", "/work/shop"]]);
  expect(fake.raw.takeDataSnapshot.mock.calls).toEqual([
    ["shop_db", ["orders"], undefined],
    ["shop_db", undefined, "/work/shop"],
  ]);
  expect(fake.raw.deleteDataSnapshot.mock.calls).toEqual([["shop_db"], ["shop_db", "/work/shop"]]);
});
