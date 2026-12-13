import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import type { DraftFile } from "../../store/drafts.ts";
import { FileChips } from "./file-chips.tsx";

const file = (patch: Partial<DraftFile> = {}): DraftFile => ({
  id: "f1",
  name: "board.png",
  size: 2000,
  dimensions: "2 × 1",
  status: "done",
  sent: 2000,
  total: 2000,
  fileId: "file_1",
  reason: null,
  preview: "blob:test/1",
  ...patch,
});

function show(files: DraftFile[]) {
  const onRemove = vi.fn();
  const onRetry = vi.fn();
  render(<FileChips files={files} onRemove={onRemove} onRetry={onRetry} />);
  return { onRemove, onRetry };
}

test("a ready picture is a 96 px tile filled by the picture, named by its tooltip and not by text", () => {
  show([file()]);
  const tile = screen.getByRole("listitem", { name: "board.png" });
  expect(tile.getAttribute("title")).toBe("board.png · 2 × 1 · 2 KB");
  expect(tile.textContent).toBe("");
  expect(tile.querySelector("img")?.className).toContain("object-cover");
  expect(tile.firstElementChild?.className).toContain("size-24");
});

test("an uploading tile is dimmed and has a progress line with the real progress", () => {
  show([file({ status: "uploading", sent: 500, total: 2000 })]);
  expect(screen.getByRole("progressbar", { name: "Uploading board.png" }).getAttribute("aria-valuenow")).toBe("25");
  expect(document.querySelector("img")?.className).toContain("opacity-45");
});

test("an upload with no size yet has an indeterminate line", () => {
  show([file({ status: "uploading", sent: 0, total: 0, preview: null })]);
  const line = screen.getByRole("progressbar");
  expect(line.getAttribute("aria-valuenow")).toBeNull();
  expect(line.innerHTML).toContain("motion-safe:animate-pulse");
});

test("a failed tile shows a bang, and under it the name and the reason, with Retry", async () => {
  const { onRetry } = show([file({ status: "failed", reason: "larger than 20 MB", preview: null })]);
  expect(screen.getByRole("listitem", { name: "board.png, failed, larger than 20 MB" })).toBeTruthy();
  expect(screen.getByText("!")).toBeTruthy();
  expect(screen.getByText("larger than 20 MB").className).toContain("text-deny");
  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(onRetry).toHaveBeenCalledTimes(1);
});

test("a file with nothing to draw keeps a compact tile with its name", () => {
  show([file({ name: "notes.txt", preview: null })]);
  expect(screen.getByText("notes.txt")).toBeTruthy();
  expect(document.querySelector("img")).toBeNull();
});

test("remove is a button named after the picture, and reachable by keyboard", async () => {
  const { onRemove } = show([file()]);
  await userEvent.tab();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Remove board.png" }));
  await userEvent.keyboard("{Enter}");
  expect(onRemove).toHaveBeenCalledTimes(1);
});

test("the row scrolls sideways and stays one row", () => {
  show([file(), file({ id: "f2", name: "two.png" })]);
  const list = screen.getByRole("list", { name: "Pictures and files" });
  expect(list.className).toContain("overflow-x-auto");
  expect(list.className).toContain("flex-nowrap");
});
