import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import { createPage } from "../../store/page.ts";
import { PageProvider } from "../../store/page-context.tsx";
import { fakeClient, fakeFrame, rpcError } from "../../store/test-support.ts";
import { SessionDock } from "./session-dock.tsx";

const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 5)));
const box = () => screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;

const lines = (count: number) => Array.from({ length: count }, (_, index) => `line ${index + 1}`).join("\n");

function setup() {
  const fake = fakeClient();
  const doc = new EventTarget() as unknown as Document;
  (doc as { visibilityState: string }).visibilityState = "visible";
  const page = createPage(fake.client, { frame: fakeFrame(), doc });
  page.start();
  fake.setState({ status: "connected" });
  render(
    <PageProvider page={page}>
      <SessionDock sessionId="a" />
    </PageProvider>,
  );
  return { fake, user: userEvent.setup() };
}

function paste(text: string, extra: Record<string, string> = {}) {
  fireEvent.paste(box(), { clipboardData: { files: [], getData: (type: string) => (type === "text/plain" ? text : (extra[type] ?? "")) } });
}

const code = (mode: string) => ({ "vscode-editor-data": JSON.stringify({ mode }) });

beforeEach(() => {
  localStorage.clear();
});

test("a paste of more than 100 lines is a tile, the box stays empty, and the text goes up as a file", async () => {
  const { fake } = setup();
  paste(lines(150));
  await settle();
  expect(box().value).toBe("");
  const tile = screen.getByRole("listitem", { name: /^pasted\.txt/ });
  expect(tile.textContent).toContain("PASTED");
  expect(fake.raw.uploadFile).toHaveBeenCalledTimes(1);
  const [bytes, name] = fake.raw.uploadFile.mock.calls[0] ?? [];
  expect(name).toBe("pasted.txt");
  expect(new TextDecoder().decode(bytes)).toBe(lines(150));
});

test("a paste of more than 6,000 characters is a tile too, even on one line", async () => {
  const { fake } = setup();
  paste("x".repeat(6_001));
  await settle();
  expect(box().value).toBe("");
  expect(screen.getByRole("listitem", { name: /^pasted\.txt/ })).toBeTruthy();
  expect(fake.raw.uploadFile).toHaveBeenCalledTimes(1);
});

test("a paste at the limit goes through the box as it does today", async () => {
  const { fake } = setup();
  paste(lines(100));
  await settle();
  expect(box().value).toBe("[Pasted text #1 +99 lines]");
  expect(screen.queryByRole("listitem")).toBeNull();
  expect(fake.raw.uploadFile).not.toHaveBeenCalled();
});

test("a code editor's paste gets the extension of its language, and each next one a number", async () => {
  const { fake } = setup();
  paste(lines(120), code("typescript"));
  await settle();
  paste(lines(130));
  await settle();
  paste(lines(140));
  await settle();
  expect(fake.raw.uploadFile.mock.calls.map((call) => call[1])).toEqual(["pasted.ts", "pasted-2.txt", "pasted-3.txt"]);
});

test("the pencil puts the text back at the caret, removes the tile, and does not paste again", async () => {
  const { fake, user } = setup();
  await user.click(box());
  await user.keyboard("before ");
  paste(lines(150));
  await settle();
  await user.click(screen.getByRole("button", { name: "Edit pasted.txt as text" }));
  expect(box().value).toBe(`before ${lines(150)}`);
  expect(screen.queryByRole("listitem")).toBeNull();
  expect(fake.raw.uploadFile).toHaveBeenCalledTimes(1);
});

test("the pencil puts a code editor's paste back as a fenced block", async () => {
  const { user } = setup();
  paste(lines(150), code("rust"));
  await settle();
  await user.click(screen.getByRole("button", { name: "Edit pasted.rs as text" }));
  expect(box().value).toBe(`\`\`\`rust\n${lines(150)}\n\`\`\`\n`);
  expect(screen.queryByRole("listitem")).toBeNull();
});

test("a click on the tile opens the whole text with its size and lines; the pencil and remove do not", async () => {
  const { user } = setup();
  paste(lines(2_023));
  await settle();
  await user.click(screen.getByRole("button", { name: "Open pasted.txt, pasted text" }));
  const dialog = await screen.findByRole("dialog", { name: "Pasted text" });
  expect(within(dialog).getByText(/ · 2,023 lines$/)).toBeTruthy();
  expect(within(dialog).getByLabelText("Text").textContent).toBe(lines(2_023));
  await user.click(within(dialog).getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Remove pasted.txt" }));
  expect(screen.queryByRole("listitem")).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a refused upload says why on the tile, and the pencil still gives the text back", async () => {
  const { fake, user } = setup();
  fake.raw.uploadFile.mockRejectedValueOnce(rpcError(-32602, "larger than 20 MB"));
  paste(lines(150));
  await settle();
  expect(screen.getByText("larger than 20 MB")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Edit pasted.txt as text" }));
  expect(box().value).toBe(lines(150));
  expect(screen.queryByRole("listitem")).toBeNull();
});

test("a dropped text file opens in the same dialog, titled with its name", async () => {
  const { user } = setup();
  fireEvent.drop(document.querySelector("[data-composer]") as HTMLElement, { dataTransfer: { files: [new File(["fn main() {}\n"], "main.rs", { type: "" })], types: ["Files"] } });
  await settle();
  await user.click(screen.getByRole("button", { name: "Open main.rs" }));
  const dialog = await screen.findByRole("dialog", { name: "main.rs" });
  expect(within(dialog).getByLabelText("Text").textContent).toBe("fn main() {}\n");
});
