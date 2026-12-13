import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { createPage } from "../../store/page.ts";
import { PageProvider } from "../../store/page-context.tsx";
import { fakeClient, fakeFrame } from "../../store/test-support.ts";
import { MessageFiles } from "./message-files.tsx";

function setup(fetchFile: (id: string) => Promise<Uint8Array>, files: Parameters<typeof MessageFiles>[0]["files"]) {
  const fake = fakeClient();
  fake.raw.fetchFile.mockImplementation(fetchFile);
  const doc = new EventTarget() as unknown as Document;
  (doc as { visibilityState: string }).visibilityState = "visible";
  const page = createPage(fake.client, { frame: fakeFrame(), doc });
  render(
    <PageProvider page={page}>
      <MessageFiles files={files} />
    </PageProvider>,
  );
  return { fake, user: userEvent.setup() };
}

const text = Array.from({ length: 2_023 }, (_, index) => `row ${index + 1}`).join("\n");
const encode = (value: string) => Promise.resolve(new TextEncoder().encode(value));
const pasted = { id: "p1", name: "pasted.txt", mime: "text/plain", size: 84_400 };

test("a sent pasted.txt is a tile with the PASTED pill, and nothing is fetched until it is opened", async () => {
  const { fake, user } = setup(() => encode(text), [pasted]);
  const tile = screen.getByRole("button", { name: "Open pasted.txt, pasted text, 84.4 kB" });
  expect(tile.parentElement?.textContent).toContain("PASTED");
  expect(fake.raw.fetchFile).not.toHaveBeenCalled();
  await user.click(tile);
  const dialog = await screen.findByRole("dialog", { name: "Pasted text" });
  await waitFor(() => expect(within(dialog).getByLabelText("Text").textContent).toBe(text));
  expect(within(dialog).getByText("84.4 kB · 2,023 lines")).toBeTruthy();
  expect(fake.raw.fetchFile).toHaveBeenCalledWith("p1");
});

test("a text file card opens a dialog titled with its name; a failed fetch is said calmly", async () => {
  const { user } = setup(() => Promise.reject(new Error("gone")), [{ id: "t1", name: "notes.md", mime: "text/plain", size: 20 }]);
  await user.click(screen.getByRole("button", { name: "Open notes.md" }));
  const dialog = await screen.findByRole("dialog", { name: "notes.md" });
  await waitFor(() => expect(within(dialog).getByText(/could not be loaded/)).toBeTruthy());
});

test("a very large text shows its first 5,000 lines and says how many more", async () => {
  const big = Array.from({ length: 5_300 }, (_, index) => `r${index}`).join("\n");
  const { user } = setup(() => encode(big), [pasted]);
  await user.click(screen.getByRole("button", { name: /^Open pasted\.txt/ }));
  const dialog = await screen.findByRole("dialog");
  await waitFor(() => expect(within(dialog).getByText(/300 more lines are not shown/)).toBeTruthy());
  expect(within(dialog).getByLabelText("Text").textContent?.split("\n")).toHaveLength(5_000);
});

test("a file that is gone is not offered as text", () => {
  const fetchFile = vi.fn(() => encode("x"));
  setup(fetchFile, [{ id: "g1", name: "pasted.txt", mime: "application/pdf", size: 10 }]);
  expect(screen.queryByRole("button", { name: /^Open/ })).toBeNull();
});
