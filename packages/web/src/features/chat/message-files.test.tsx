import type { ChatMessage } from "@golem/view";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createPage } from "../../store/page.ts";
import { PageProvider } from "../../store/page-context.tsx";
import { INVALID_PARAMS_CODE, fakeClient, fakeFrame, rpcError } from "../../store/test-support.ts";
import { createPictureCache } from "./picture-cache.ts";
import { LookAgainContext, MessageFiles, useLookAgain } from "./message-files.tsx";
import { TranscriptMessages } from "./transcript.tsx";
import { HOSTILE_FILE_NAMES } from "./xss-corpus.ts";

let next = 0;
const fresh = () => `f_${++next}`;
const board = () => ({ id: fresh(), name: "whiteboard.jpg", mime: "image/jpeg", size: 290_000, width: 1568, height: 1176 });
const user = (files: ChatMessage["files"], text = "Turn this into a task list."): ChatMessage => ({
  id: "u1",
  role: "user",
  text,
  streaming: false,
  ...(files === undefined ? {} : { files }),
});

let created: Blob[] = [];
let revoked: string[] = [];

beforeEach(() => {
  created = [];
  revoked = [];
  URL.createObjectURL = vi.fn((blob: Blob | MediaSource) => {
    created.push(blob as Blob);
    return `blob:test/${created.length}`;
  });
  URL.revokeObjectURL = vi.fn((url: string) => {
    revoked.push(url);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function setup(fetchFile: (id: string) => Promise<Uint8Array>, files: ChatMessage["files"], text?: string) {
  const fake = fakeClient();
  fake.raw.fetchFile.mockImplementation(fetchFile);
  const doc = new EventTarget() as unknown as Document;
  (doc as { visibilityState: string }).visibilityState = "visible";
  const page = createPage(fake.client, { frame: fakeFrame(), doc });
  const view = render(
    <PageProvider page={page}>
      <TranscriptMessages chat={{ messages: [user(files, text)], error: null, notice: null }} />
    </PageProvider>,
  );
  return { fake, ...view };
}

const bytes = async () => new Uint8Array([1, 2, 3]);

test("a picture of the message shows small, with its name and size, from bytes typed as the daemon sniffed", async () => {
  const { fake } = setup(bytes, [board()]);
  const image = await screen.findByRole("img", { name: "whiteboard.jpg" });
  expect(image.getAttribute("src")).toBe("blob:test/1");
  expect(fake.raw.fetchFile).toHaveBeenCalledWith(expect.stringMatching(/^f_\d+$/));
  expect(created[0]?.type).toBe("image/jpeg");
  expect(screen.getByText("whiteboard.jpg", { selector: "span" })).toBeTruthy();
  expect(screen.getByText("290 kB")).toBeTruthy();
});

test("the caption says what the model got: described by the reader, or seen by the model", async () => {
  const described = board();
  const seen = { ...board(), name: "Screenshot 14.02.png" };
  const fake = fakeClient();
  fake.raw.fetchFile.mockImplementation(bytes);
  const doc = new EventTarget() as unknown as Document;
  (doc as { visibilityState: string }).visibilityState = "visible";
  const page = createPage(fake.client, { frame: fakeFrame(), doc });
  const message: ChatMessage = {
    ...user([described, seen]),
    fileForms: {
      [described.id]: { form: "description", by: "gemma3:12b", model: "qwen3:8b" },
      [seen.id]: { form: "text", by: "macos-vision", model: "qwen3:8b" },
    },
  };
  render(
    <PageProvider page={page}>
      <TranscriptMessages chat={{ messages: [message], error: null, notice: null }} />
    </PageProvider>,
  );
  await screen.findByRole("img", { name: "whiteboard.jpg" });
  expect(screen.getByText("described by gemma3:12b")).toBeTruthy();
  expect(screen.getByText("words read by macos-vision")).toBeTruthy();
  // The size gives way to the caption.
  expect(screen.queryByText("290 kB")).toBeNull();
});

test("a message of only a picture has no empty bubble", async () => {
  setup(bytes, [board()], "");
  await screen.findByRole("img", { name: "whiteboard.jpg" });
  expect(screen.getByRole("article", { name: "You" }).querySelector(".bg-slip")).toBeNull();
});

test("a click opens the large view with name, size and dimensions, and Esc closes it", async () => {
  setup(bytes, [board()]);
  fireEvent.click(await screen.findByRole("button", { name: "Open whiteboard.jpg" }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain("whiteboard.jpg");
  expect(dialog.textContent).toContain("1,568 × 1,176 · 290 kB");
  expect(dialog.querySelector("img")?.getAttribute("src")).toBe("blob:test/1");
  expect(screen.getByRole("link", { name: "Download" }).getAttribute("download")).toBe("whiteboard.jpg");
  fireEvent.keyDown(dialog, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("the Close button shuts the large view", async () => {
  setup(bytes, [board()]);
  fireEvent.click(await screen.findByRole("button", { name: "Open whiteboard.jpg" }));
  fireEvent.click(await screen.findByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("a file whose session data was removed shows its name and no longer kept", async () => {
  setup(async () => {
    throw rpcError(INVALID_PARAMS_CODE, "unknown file");
  }, [board()]);
  expect(await screen.findByText("no longer kept")).toBeTruthy();
  expect(screen.getByText("whiteboard.jpg")).toBeTruthy();
  expect(screen.queryByRole("img")).toBeNull();
  expect(screen.queryByRole("button", { name: /Open/ })).toBeNull();
});

test("another failure shows the name and that it could not be loaded", async () => {
  setup(async () => {
    throw new Error("socket closed");
  }, [board()]);
  expect(await screen.findByText("could not be loaded")).toBeTruthy();
});

test("an SVG is never drawn and never fetched: only its name and size show", () => {
  const svg = { id: "f_2", name: "logo.svg", mime: "image/svg+xml", size: 900 };
  const { fake } = setup(bytes, [svg]);
  expect(fake.raw.fetchFile).not.toHaveBeenCalled();
  expect(screen.queryByRole("img")).toBeNull();
  expect(screen.getByText("logo.svg")).toBeTruthy();
  expect(created).toHaveLength(0);
});

test("a file that is not a picture shows its name and size", () => {
  const { fake } = setup(bytes, [{ id: "f_3", name: "invoice.pdf", mime: "application/pdf", size: 88_000 }]);
  expect(fake.raw.fetchFile).not.toHaveBeenCalled();
  expect(screen.getByText("invoice.pdf")).toBeTruthy();
  expect(screen.getByText("PDF · 88 kB")).toBeTruthy();
});

test("a picture is read only when its row comes into view", async () => {
  let seen: (entries: { isIntersecting: boolean }[]) => void = () => undefined;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: typeof seen) {
        seen = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  const { fake } = setup(bytes, [board()]);
  expect(fake.raw.fetchFile).not.toHaveBeenCalled();
  expect(screen.getByRole("img", { name: "whiteboard.jpg, loading" })).toBeTruthy();
  act(() => {
    seen([{ isIntersecting: true }]);
  });
  await screen.findByRole("img", { name: "whiteboard.jpg" });
  expect(fake.raw.fetchFile).toHaveBeenCalledTimes(1);
});

test("a hostile file name is drawn as text, never as markup", async () => {
  for (const name of HOSTILE_FILE_NAMES) {
    const { container, unmount } = setup(bytes, [{ ...board(), name }]);
    await screen.findByRole("img", { name });
    expect(container.querySelector("script, iframe, style, svg, math, form, input, base, meta, link, a[href^='javascript']"), name).toBeNull();
    expect(container.querySelectorAll("img")).toHaveLength(1);
    for (const el of container.querySelectorAll("*")) {
      expect(el.getAttributeNames().some((a) => a.startsWith("on") || a === "style" && el.tagName !== "IMG"), name).toBe(false);
    }
    expect(container.textContent).toContain(name);
    unmount();
  }
});

test("the cache keeps a picture by id, revokes the URL of one it drops, and ignores bytes that arrive late", async () => {
  const cache = createPictureCache(1);
  const fetchFile = vi.fn(bytes);
  const first = cache.acquire({ id: "a", mime: "image/png" }, fetchFile);
  const same = cache.acquire({ id: "a", mime: "image/png" }, fetchFile);
  await waitFor(() => expect(first.get().kind).toBe("ready"));
  expect(fetchFile).toHaveBeenCalledTimes(1);
  first.release();
  same.release();
  // Held while idle: a row that comes back does not read again.
  cache.acquire({ id: "a", mime: "image/png" }, fetchFile).release();
  expect(fetchFile).toHaveBeenCalledTimes(1);
  expect(revoked).toEqual([]);
  // A second idle picture pushes the oldest out.
  const b = cache.acquire({ id: "b", mime: "image/png" }, fetchFile);
  await waitFor(() => expect(b.get().kind).toBe("ready"));
  b.release();
  expect(revoked).toEqual(["blob:test/1"]);
  expect(cache.size()).toBe(1);
});

test("bytes that arrive after the picture was dropped make no URL", async () => {
  const cache = createPictureCache(0);
  let finish: (data: Uint8Array) => void = () => undefined;
  const slow = cache.acquire({ id: "c", mime: "image/png" }, () => new Promise<Uint8Array>((resolve) => (finish = resolve)));
  slow.release();
  expect(cache.size()).toBe(0);
  finish(new Uint8Array());
  await act(async () => {});
  expect(created).toHaveLength(0);
});

test("the small picture is at most 240 by 160, and the loading box has the same size", async () => {
  let release: (data: Uint8Array) => void = () => undefined;
  setup(() => new Promise<Uint8Array>((resolve) => (release = resolve)), [board()]);
  const loading = await screen.findByRole("img", { name: "whiteboard.jpg, loading" });
  expect(loading.style.width).toBe("213px");
  expect(loading.style.height).toBe("160px");
  expect(screen.getByRole("list", { name: "Pictures and files" })).toBeTruthy();
  await act(async () => release(new Uint8Array([1, 2, 3])));
  const image = await screen.findByRole("img", { name: "whiteboard.jpg" });
  expect(image.getAttribute("width")).toBe("213");
  expect(image.getAttribute("height")).toBe("160");
  expect(image.style.width).toBe("213px");
});

// "Look again" (#2503): an old picture sent as words offers to go in full with the next message.

type Forms = NonNullable<ChatMessage["fileForms"]>;

function Looking({ send, files, forms }: { send: (fileId: string) => Promise<void>; files: NonNullable<ChatMessage["files"]>; forms: Forms }) {
  const look = useLookAgain(send);
  return (
    <LookAgainContext.Provider value={look}>
      <MessageFiles files={files} forms={forms} />
    </LookAgainContext.Provider>
  );
}

function lookSetup(send: (fileId: string) => Promise<void>, files: NonNullable<ChatMessage["files"]>, forms: Forms) {
  const fake = fakeClient();
  fake.raw.fetchFile.mockImplementation(bytes);
  const doc = new EventTarget() as unknown as Document;
  (doc as { visibilityState: string }).visibilityState = "visible";
  const page = createPage(fake.client, { frame: fakeFrame(), doc });
  const ui = (value: Forms) => (
    <PageProvider page={page}>
      <Looking send={send} files={files} forms={value} />
    </PageProvider>
  );
  const view = render(ui(forms));
  return { ...view, again: (value: Forms) => view.rerender(ui(value)) };
}

test("an old picture sent as words says so and offers Look again; pressing it says what will happen", async () => {
  const old = board();
  const send = vi.fn<(fileId: string) => Promise<undefined>>(async () => undefined);
  lookSetup(send, [old], { [old.id]: { form: "description", by: "gemma3:12b", model: "claude-sonnet-4-5", aged: true } });
  await screen.findByRole("img", { name: "whiteboard.jpg" });
  expect(screen.getByText("sent as words now")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Look again" }));
  await waitFor(() => {
    expect(screen.getByText("will be sent in full with your next message")).toBeTruthy();
  });
  expect(send).toHaveBeenCalledWith(old.id);
  expect(screen.queryByRole("button", { name: "Look again" })).toBeNull();
  expect(screen.queryByText("sent as words now")).toBeNull();
});

test("a picture the model could not see, or one sent in full, has no Look again", async () => {
  const blind = board();
  const full = { ...board(), name: "now.png" };
  lookSetup(async () => undefined, [blind, full], {
    [blind.id]: { form: "description", by: "gemma3:12b", model: "qwen3:8b" },
    [full.id]: { form: "picture", by: null, model: "claude-sonnet-4-5" },
  });
  await screen.findByRole("img", { name: "now.png" });
  expect(screen.getByText("described by gemma3:12b")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Look again" })).toBeNull();
});

test("when a later call ages the picture again, Look again comes back", async () => {
  const old = board();
  const aged = { form: "text", by: "macos-vision", model: "claude-sonnet-4-5", aged: true } as const;
  const { again } = lookSetup(async () => undefined, [old], { [old.id]: aged });
  fireEvent.click(await screen.findByRole("button", { name: "Look again" }));
  await screen.findByText("will be sent in full with your next message");
  // The next call sent it in full, and the one after aged it again: a new form each time.
  again({ [old.id]: { form: "picture", by: null, model: "claude-sonnet-4-5" } });
  expect(screen.getByText("seen by claude-sonnet-4-5")).toBeTruthy();
  again({ [old.id]: { ...aged } });
  expect(screen.getByRole("button", { name: "Look again" })).toBeTruthy();
  expect(screen.getByText("sent as words now")).toBeTruthy();
});

test("when golem cannot be asked, the button says so and stays", async () => {
  const old = board();
  lookSetup(
    async () => {
      throw new Error("no");
    },
    [old],
    { [old.id]: { form: "note", by: null, model: "claude-sonnet-4-5", aged: true } },
  );
  fireEvent.click(await screen.findByRole("button", { name: "Look again" }));
  await screen.findByText("could not ask golem, try again");
  expect(screen.getByRole("button", { name: "Look again" })).toBeTruthy();
});

test("a text file says why it went as a note", () => {
  const files = [
    { id: "t1", name: "big.log", mime: "text/plain", size: 480_000 },
    { id: "t2", name: "a.json", mime: "application/json", size: 20 },
    { id: "t3", name: "gone.py", mime: "text/plain", size: 20 },
  ];
  const forms = {
    t1: { form: "note" as const, by: "pages", model: null },
    t2: { form: "note" as const, by: "not-text", model: null },
    t3: { form: "note" as const, by: "gone", model: null },
  };
  render(<MessageFiles files={files} forms={forms} />);
  expect(screen.getByText("too long to send whole; the model reads it in pages")).toBeTruthy();
  expect(screen.getByText("could not be read as text")).toBeTruthy();
  expect(screen.getByText("no longer available")).toBeTruthy();
});

test("a sound file says it was read as a transcript, or how to make golem able to read it", () => {
  const files = [
    { id: "s1", name: "memo.m4a", mime: "audio/mp4", size: 90_000 },
    { id: "s2", name: "talk.flac", mime: "audio/flac", size: 90_000 },
    { id: "s3", name: "long.wav", mime: "audio/wav", size: 90_000 },
    { id: "s4", name: "odd.ogg", mime: "audio/ogg", size: 90_000 },
  ];
  const forms = {
    s1: { form: "text" as const, by: "transcript", model: null },
    s2: { form: "note" as const, by: "no-speech-tool", model: null },
    s3: { form: "note" as const, by: "transcript-pages", model: null },
    s4: { form: "note" as const, by: "no-ffmpeg", model: null },
  };
  render(<MessageFiles files={files} forms={forms} />);
  const within = (name: RegExp, text: string) => expect(screen.getByRole("group", { name }).textContent).toContain(text);
  within(/^memo\.m4a/, "transcript by whisper");
  within(/^memo\.m4a/, "sound");
  expect(screen.getByRole("group", { name: /^memo\.m4a/ }).querySelector("[data-mark]")?.textContent).toBe("M4A");
  within(/^talk\.flac/, "install whisper.cpp to read sound files");
  within(/^long\.wav/, "reads the rest in pages");
  within(/^odd\.ogg/, "install ffmpeg");
  expect(document.body.textContent).not.toMatch(/attach/i);
});

test("a sent file is a row with its kind mark, name, kind and size, and a name for assistive tech", () => {
  render(<MessageFiles files={[{ id: "r1", name: "main.rs", mime: "text/plain", size: 1_240 }]} forms={{ r1: { form: "text", by: null, model: null } }} />);
  const row = screen.getByRole("group", { name: "main.rs, Rust code · 1.2 kB" });
  expect(row.querySelector("[data-mark]")?.textContent).toBe("rs");
  expect(row.textContent).toContain("Rust code · 1.2 kB");
  expect(screen.getByText("read as text")).toBeTruthy();
});

test("each caption shows in the row of its file", () => {
  const files = [
    { id: "c1", name: "a.md", mime: "text/plain", size: 10 },
    { id: "c2", name: "b.log", mime: "text/plain", size: 480_000 },
    { id: "c3", name: "c.csv", mime: "text/plain", size: 10 },
    { id: "c4", name: "d.py", mime: "text/plain", size: 10 },
  ];
  const forms = {
    c1: { form: "text" as const, by: null, model: null },
    c2: { form: "note" as const, by: "pages", model: null },
    c3: { form: "note" as const, by: "not-text", model: null },
    c4: { form: "note" as const, by: "gone", model: null },
  };
  render(<MessageFiles files={files} forms={forms} />);
  const within = (name: RegExp, text: string) => expect(screen.getByRole("group", { name }).textContent).toContain(text);
  within(/^a\.md/, "read as text");
  within(/^b\.log/, "too long to send whole; the model reads it in pages");
  within(/^c\.csv/, "could not be read as text");
  within(/^d\.py/, "no longer available");
});

test("pictures come before files, each group in the order it was sent", () => {
  const files = [
    { id: "o1", name: "first.txt", mime: "text/plain", size: 5 },
    { ...board(), name: "pic-a.jpg" },
    { id: "o2", name: "second.json", mime: "application/json", size: 5 },
    { ...board(), name: "pic-b.jpg" },
  ];
  render(<MessageFiles files={files} />);
  const labels = screen.getAllByRole("listitem").map((item) => item.textContent ?? "");
  expect(labels[0]).toContain("pic-a.jpg");
  expect(labels[1]).toContain("pic-b.jpg");
  expect(labels[2]).toContain("first.txt");
  expect(labels[3]).toContain("second.json");
});

test("a long name keeps its end and its whole name stays readable", () => {
  const name = "a-very-long-name-for-a-configuration-file-that-goes-on-and-on.production.yaml";
  render(<MessageFiles files={[{ id: "l1", name, mime: "text/plain", size: 10 }]} />);
  const shown = document.querySelector("[data-name]");
  expect(shown?.querySelector(".sr-only")?.textContent).toBe(name);
  expect(shown?.querySelector(".flex-none")?.textContent).toBe("ion.yaml");
  expect(shown?.querySelector(".truncate")).toBeTruthy();
  expect(screen.getByRole("group", { name: `${name}, data · 10 B` })).toBeTruthy();
});
