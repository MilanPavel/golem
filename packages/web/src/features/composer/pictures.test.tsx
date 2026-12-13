import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { createPage } from "../../store/page.ts";
import { PageProvider } from "../../store/page-context.tsx";
import { fakeClient, fakeFrame, rpcError } from "../../store/test-support.ts";
import { SessionDock } from "./session-dock.tsx";

vi.mock("../../store/picture.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../store/picture.ts")>()),
  preparePicture: vi.fn(async (file: File) => ({ bytes: new Uint8Array([1, 2, 3]), name: file.name, width: 1568, height: 1176, preview: null })),
}));

const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 5)));
const box = () => screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
const picture = (name = "board.png") => new File(["x"], name, { type: "image/png" });

function setup() {
  const fake = fakeClient();
  const doc = new EventTarget() as unknown as Document;
  (doc as { visibilityState: string }).visibilityState = "visible";
  const page = createPage(fake.client, { frame: fakeFrame(), doc });
  page.start();
  fake.setState({ status: "connected" });
  const tree = (id: string) => (
    <PageProvider page={page}>
      <SessionDock sessionId={id} />
    </PageProvider>
  );
  const view = render(tree("a"));
  return { fake, view, tree, user: userEvent.setup() };
}

const composer = () => document.querySelector("[data-composer]") as HTMLElement;
const paste = (files: File[]) => fireEvent.paste(box(), { clipboardData: { files, getData: () => "" } });

beforeEach(() => {
  localStorage.clear();
});

test("pasting a picture makes a chip, uploads it, and sends it with the message", async () => {
  const { fake, user } = setup();
  paste([picture()]);
  await settle();
  expect(screen.getByText("board.png")).toBeTruthy();
  expect(screen.getByRole("listitem", { name: "board.png" }).getAttribute("title")).toBe("board.png · 1,568 × 1,176 · 3 B");
  expect(fake.raw.uploadFile).toHaveBeenCalledTimes(1);
  await user.click(box());
  await user.keyboard("turn this into tasks{Enter}");
  await settle();
  expect(fake.raw.sendMessage).toHaveBeenCalledWith("a", "turn this into tasks", { files: ["file_board.png"] });
  expect(screen.queryByText("board.png")).toBeNull();
});

test("a text paste still goes to the draft", async () => {
  const { fake } = setup();
  fireEvent.paste(box(), { clipboardData: { files: [], getData: () => "hello" } });
  expect(fake.raw.uploadFile).not.toHaveBeenCalled();
});

test("dropping a picture or a text file on the composer adds each as a chip and uploads it", async () => {
  const { fake } = setup();
  fireEvent.drop(composer(), { dataTransfer: { files: [new File(["hello"], "notes.txt", { type: "text/plain" })], types: ["Files"] } });
  await settle();
  expect(screen.getByRole("listitem", { name: "notes.txt, text · 5 B · 1 line" }).getAttribute("title")).toBe("notes.txt · text · 5 B · 1 line");
  expect(fake.raw.uploadFile).toHaveBeenCalledTimes(1);
  expect(fake.raw.uploadFile.mock.calls[0]?.[0]).toEqual(new Uint8Array([104, 101, 108, 108, 111]));
  fireEvent.drop(composer(), { dataTransfer: { files: [picture("dropped.png")], types: ["Files"] } });
  await settle();
  expect(screen.getByText("dropped.png")).toBeTruthy();
  expect(fake.raw.uploadFile).toHaveBeenCalledTimes(2);
});

test("a source file with no type is uploaded as it is, and sent with the message", async () => {
  const { fake, user } = setup();
  paste([new File(["fn main() {}"], "main.rs", { type: "" })]);
  await settle();
  expect(screen.getByRole("listitem", { name: "main.rs, Rust code · 12 B · 1 line" })).toBeTruthy();
  await user.click(box());
  await user.keyboard("what does it do?{Enter}");
  await settle();
  expect(fake.raw.sendMessage).toHaveBeenCalledWith("a", "what does it do?", { files: ["file_main.rs"] });
});

test("the + button picks pictures from the file picker", async () => {
  const { fake, user } = setup();
  expect(screen.getByRole("button", { name: "Add to your message" })).toBeTruthy();
  await user.upload(screen.getByLabelText("Choose pictures"), [picture("one.png"), picture("two.png")]);
  await settle();
  expect(screen.getByText("one.png")).toBeTruthy();
  expect(screen.getByText("two.png")).toBeTruthy();
  expect(fake.raw.uploadFile).toHaveBeenCalledTimes(2);
});

test("remove takes a chip out of the draft, and nothing of it is sent", async () => {
  const { fake, user } = setup();
  paste([picture()]);
  await settle();
  await user.click(screen.getByRole("button", { name: "Remove board.png" }));
  expect(screen.queryByText("board.png")).toBeNull();
  await user.click(box());
  await user.keyboard("hi{Enter}");
  await settle();
  expect(fake.raw.sendMessage).toHaveBeenCalledWith("a", "hi");
});

test("a failed upload shows its reason on the chip, holds the send back, and Retry uploads again", async () => {
  const { fake, user } = setup();
  fake.raw.uploadFile.mockRejectedValueOnce(rpcError(-32602, "larger than 20 MB"));
  paste([picture()]);
  await settle();
  expect(screen.getByText("larger than 20 MB")).toBeTruthy();
  await user.click(box());
  await user.keyboard("look{Enter}");
  await settle();
  expect(fake.raw.sendMessage).not.toHaveBeenCalled();
  expect(box().value).toBe("look");
  expect(screen.getByText(/did not upload/)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Retry" }));
  await settle();
  expect(fake.raw.uploadFile).toHaveBeenCalledTimes(2);
  expect(screen.queryByText("larger than 20 MB")).toBeNull();
  await user.click(box());
  await user.keyboard("{Enter}");
  await settle();
  expect(fake.raw.sendMessage).toHaveBeenCalledWith("a", "look", { files: ["file_board.png"] });
});

test("a picture alone, with no text, can be sent", async () => {
  const { fake, user } = setup();
  paste([picture()]);
  await settle();
  const send = screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
  expect(send.disabled).toBe(false);
  await user.click(send);
  await settle();
  expect(fake.raw.sendMessage).toHaveBeenCalledWith("a", "", { files: ["file_board.png"] });
});

test("Send waits for a running upload, says so, and is never disabled", async () => {
  const { fake, user } = setup();
  let finish: (() => void) | undefined;
  fake.raw.uploadFile.mockImplementationOnce(
    (_bytes, name) =>
      new Promise((resolve) => {
        finish = () => resolve({ id: "file_slow", name, mime: "image/png", size: 3 } as never);
      }),
  );
  paste([picture()]);
  await settle();
  expect(screen.getByRole("progressbar", { name: "Uploading board.png" })).toBeTruthy();
  const send = screen.getByRole("button", { name: "Send when the pictures are uploaded" }) as HTMLButtonElement;
  expect(send.disabled).toBe(false);
  await user.click(send);
  await settle();
  expect(fake.raw.sendMessage).not.toHaveBeenCalled();
  expect(screen.getByText(/as soon as the pictures are uploaded/)).toBeTruthy();
  await act(async () => finish?.());
  await settle();
  expect(fake.raw.sendMessage).toHaveBeenCalledWith("a", "", { files: ["file_slow"] });
});

test("the draft keeps its pictures when you leave and come back", async () => {
  const { view, tree } = setup();
  paste([picture()]);
  await settle();
  view.rerender(tree("b"));
  expect(screen.queryByText("board.png")).toBeNull();
  view.rerender(tree("a"));
  expect(screen.getByText("board.png")).toBeTruthy();
});

test("a failed send puts the pictures back in the draft", async () => {
  const { fake, user } = setup();
  fake.raw.sendMessage.mockRejectedValueOnce(new Error("no"));
  paste([picture()]);
  await settle();
  await user.click(box());
  await user.keyboard("hi{Enter}");
  await settle();
  expect(screen.getByText("board.png")).toBeTruthy();
  expect(box().value).toBe("hi");
});
