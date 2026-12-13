import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { createPage } from "../../store/page.ts";
import type { FileOutlookResult } from "../../store/page.ts";
import { PageProvider } from "../../store/page-context.tsx";
import { fakeClient, fakeFrame } from "../../store/test-support.ts";
import { SessionDock } from "./session-dock.tsx";
import { fileNotice, pictureNotice, type NoticeHandlers } from "./picture-notice.ts";

vi.mock("../../store/picture.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../store/picture.ts")>()),
  preparePicture: vi.fn(async (file: File) => ({ bytes: new Uint8Array([1, 2, 3]), name: file.name, width: 1568, height: 1176, preview: null })),
}));

const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 5)));
const box = () => screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
const picture = (name = "whiteboard.jpg") => new File(["x"], name, { type: "image/jpeg" });
const paste = (files: File[]) => fireEvent.paste(box(), { clipboardData: { files, getData: () => "" } });

const SEES: FileOutlookResult = { model: "ollama/gemma3:12b", sees: true, files: [{ file_id: "file_whiteboard.jpg", name: "whiteboard.jpg", form: "picture" }] };
const DESCRIBED: FileOutlookResult = {
  model: "ollama/qwen3:8b",
  sees: false,
  reader: "ollama/gemma3:12b",
  vision: "ollama/gemma3:12b",
  files: [{ file_id: "file_whiteboard.jpg", name: "whiteboard.jpg", form: "description", by: "ollama/gemma3:12b" }],
};
const LOCAL_ONLY: FileOutlookResult = { ...DESCRIBED, local_only: true, folder: "~/work/private" };
const NOTHING: FileOutlookResult = {
  model: "ollama/qwen3:8b",
  sees: false,
  files: [{ file_id: "file_whiteboard.jpg", name: "whiteboard.jpg", form: "note" }],
};

const WORDS: FileOutlookResult = {
  model: "ollama/qwen3:8b",
  sees: false,
  files: [{ file_id: "file_whiteboard.jpg", name: "whiteboard.jpg", form: "text", by: "macos-vision" }],
};

function setup(outlook: FileOutlookResult) {
  const fake = fakeClient();
  fake.raw.outlookFiles.mockResolvedValue(outlook);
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
  return { fake, page, user: userEvent.setup() };
}

async function withPicture(outlook: FileOutlookResult) {
  const found = setup(outlook);
  paste([picture()]);
  await settle();
  await settle();
  return found;
}

beforeEach(() => {
  localStorage.clear();
});

test("a model that can see the picture gets no notice", async () => {
  const { fake } = await withPicture(SEES);
  expect(fake.raw.outlookFiles).toHaveBeenCalledWith("a", ["file_whiteboard.jpg"]);
  expect(screen.queryByText(/can't see pictures/)).toBeNull();
  expect(screen.queryByText(/No model on this Mac/)).toBeNull();
});

test("a model that cannot see says who will describe the picture, and offers the vision model for this turn", async () => {
  const { fake, user } = await withPicture(DESCRIBED);
  expect(screen.getByText("qwen3:8b can't see pictures. gemma3:12b will describe it first.")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Use gemma3:12b for this turn" }));
  expect(screen.getByText("This turn runs on gemma3:12b, which can see pictures.")).toBeTruthy();
  await user.click(box());
  await user.keyboard("make a task list{Enter}");
  await settle();
  expect(fake.raw.sendMessage).toHaveBeenCalledWith("a", "make a task list", { files: ["file_whiteboard.jpg"], model: "ollama/gemma3:12b" });
  // The choice was for one turn: the next message carries none.
  paste([picture("second.jpg")]);
  await settle();
  await user.click(box());
  await user.keyboard("and this{Enter}");
  await settle();
  expect(fake.raw.sendMessage).toHaveBeenLastCalledWith("a", "and this", { files: ["file_second.jpg"] });
});

test("Undo takes the one-turn model back", async () => {
  const { fake, user } = await withPicture(DESCRIBED);
  await user.click(screen.getByRole("button", { name: "Use gemma3:12b for this turn" }));
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(screen.getByText(/qwen3:8b can't see pictures/)).toBeTruthy();
  await user.click(box());
  await user.keyboard("go{Enter}");
  await settle();
  expect(fake.raw.sendMessage).toHaveBeenCalledWith("a", "go", { files: ["file_whiteboard.jpg"] });
});

test("in a local-only folder the notice says the picture stays on this Mac", async () => {
  await withPicture(LOCAL_ONLY);
  expect(screen.getByText("~/work/private is local only. whiteboard.jpg stays on this Mac. gemma3:12b will describe it.")).toBeTruthy();
});

test("with no model that can read pictures the notice says so, and Get a vision model opens Models", async () => {
  const { page, user } = await withPicture(NOTHING);
  expect(screen.getByText("No model on this Mac can read pictures.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Use / })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Get a vision model" }));
  expect(page.router.getSnapshot()).toMatchObject({ name: "settings" });
});

test("with only text recognition the notice says the words will be read and the rest is lost", async () => {
  await withPicture(WORDS);
  expect(screen.getByText("No model on this Mac can see pictures. The words in it will be read; the rest is lost.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Get a vision model" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Send anyway" })).toBeTruthy();
});

test("Send anyway sends the message as it is", async () => {
  const { fake, user } = await withPicture(NOTHING);
  await user.click(box());
  await user.keyboard("what plant is this?");
  await user.click(screen.getByRole("button", { name: "Send anyway" }));
  await settle();
  expect(fake.raw.sendMessage).toHaveBeenCalledWith("a", "what plant is this?", { files: ["file_whiteboard.jpg"] });
});

test("Send is never disabled by a notice", async () => {
  for (const outlook of [DESCRIBED, LOCAL_ONLY, NOTHING, WORDS]) {
    document.body.innerHTML = "";
    await withPicture(outlook);
    const send = screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
    expect(send.disabled).toBe(false);
  }
});

test("a question that fails leaves no notice and no block", async () => {
  const fake = fakeClient();
  fake.raw.outlookFiles.mockRejectedValue(new Error("no"));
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
  paste([picture()]);
  await settle();
  await settle();
  expect(screen.queryByRole("status")).toBeNull();
  expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(false);
});

const handlers: NoticeHandlers = { useForTurn: () => undefined, undoTurn: () => undefined, getModel: () => undefined };

test("the line for several pictures speaks of them in the plural", () => {
  const two: FileOutlookResult = { ...DESCRIBED, files: [...(DESCRIBED.files ?? []), { file_id: "f2", name: "b.jpg", form: "description", by: "ollama/gemma3:12b" }] };
  expect(pictureNotice(two, null, handlers)?.text).toBe("qwen3:8b can't see pictures. gemma3:12b will describe them first.");
  expect(pictureNotice(null, null, handlers)).toBeNull();
});

test("a text file that goes as a note says why, in the line and in the caption", () => {
  const outlook: FileOutlookResult = {
    model: "ollama/qwen3:8b",
    sees: false,
    files: [
      { file_id: "t1", name: "big.log", form: "note", by: "pages" },
      { file_id: "t2", name: "a.json", form: "note", by: "not-text" },
      { file_id: "t3", name: "ok.py", form: "text" },
    ],
  };
  expect(fileNotice(outlook, new Set())?.text).toBe("big.log is too long to send whole; the model will read it in pages. a.json could not be read as text; the model will only be told it was sent.");
  expect(fileNotice({ ...outlook, files: [{ file_id: "t3", name: "ok.py", form: "text" }] }, new Set())).toBeNull();
  expect(fileNotice(outlook, new Set(["t1", "t2"]))).toBeNull();
});
