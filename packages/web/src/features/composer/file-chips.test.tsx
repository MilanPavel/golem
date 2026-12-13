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

const text = (patch: Partial<DraftFile> = {}): DraftFile => file({ id: "t1", name: "main.rs", size: 1240, dimensions: null, preview: null, isFile: true, lines: 42, ...patch });

test("a file is a tile as high as a picture tile and wider, with its mark, name, kind, size and lines", () => {
  show([text()]);
  const tile = screen.getByRole("listitem", { name: "main.rs, Rust code · 1 KB · 42 lines" });
  expect(tile.firstElementChild?.className).toContain("h-24");
  expect(tile.firstElementChild?.className).toContain("w-64");
  expect(tile.querySelector("[data-mark]")?.textContent).toBe("rs");
  expect(tile.textContent).toContain("Rust code · 1 KB · 42 lines");
  expect(tile.getAttribute("data-kind")).toBe("file");
});

test("a file with no line count leaves lines out; one line is singular", () => {
  const { unmount } = render(<FileChips files={[text({ lines: null })]} onRemove={vi.fn()} onRetry={vi.fn()} />);
  expect(screen.getByRole("listitem").textContent).not.toContain("line");
  unmount();
  render(<FileChips files={[text({ lines: 1 })]} onRemove={vi.fn()} onRetry={vi.fn()} />);
  expect(screen.getByRole("listitem").textContent).toContain("1 line");
});

test("an uploading file has a progress line, a failed one the reason and Retry, and both can be removed", async () => {
  const { onRemove, onRetry } = show([text({ status: "uploading", sent: 500, total: 1000 }), text({ id: "t2", name: "bad.zip", status: "failed", reason: "golem reads pictures and text files" })]);
  expect(screen.getByRole("progressbar", { name: "Uploading main.rs" }).getAttribute("aria-valuenow")).toBe("50");
  expect(screen.getByRole("listitem", { name: "bad.zip, failed, golem reads pictures and text files" })).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(onRetry).toHaveBeenCalledWith("t2");
  await userEvent.click(screen.getByRole("button", { name: "Remove main.rs" }));
  expect(onRemove).toHaveBeenCalledWith("t1");
});

test("pictures and files share one row that scrolls sideways", () => {
  show([file(), text(), file({ id: "f3", name: "three.png" })]);
  expect(screen.getAllByRole("listitem")).toHaveLength(3);
  expect(screen.getByRole("list", { name: "Pictures and files" }).className).toContain("overflow-x-auto");
});

test("a long file name is cut in the middle and the extension stays", () => {
  show([text({ name: "a-really-long-name-for-a-source-file-that-will-not-fit-in-the-tile.rs" })]);
  expect(document.querySelector("[data-name] .flex-none")?.textContent).toBe("ile.rs");
  expect(screen.getByRole("listitem").getAttribute("title")).toContain("a-really-long-name");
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
