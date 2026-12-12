import type { ChatMessage } from "@golem/view";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createPage } from "../../store/page.ts";
import { PageProvider } from "../../store/page-context.tsx";
import { INVALID_PARAMS_CODE, fakeClient, fakeFrame, rpcError } from "../../store/test-support.ts";
import { createPictureCache } from "./picture-cache.ts";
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
  expect(screen.getByText("88 kB")).toBeTruthy();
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
