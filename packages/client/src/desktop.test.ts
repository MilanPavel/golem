import assert from "node:assert/strict";
import { test } from "node:test";

import { clipboardProgram, findOnPath, isWebAddress, openProgram, revealProgram, serviceManager } from "./desktop.ts";

test("opening an address picks the program of each system", () => {
  assert.deepEqual(openProgram("https://x.dev", "darwin"), { command: "open", args: ["https://x.dev"] });
  assert.deepEqual(openProgram("https://x.dev", "linux"), { command: "xdg-open", args: ["https://x.dev"] });
  assert.deepEqual(openProgram("https://x.dev", "win32"), {
    command: "cmd",
    args: ["/c", "start", "", "https://x.dev"],
  });
});

test("revealing a file selects it on a Mac and opens its folder on Linux", () => {
  assert.deepEqual(revealProgram("/a/b.md", "darwin"), { command: "open", args: ["-R", "/a/b.md"] });
  assert.deepEqual(revealProgram("/a/b.md", "linux"), { command: "xdg-open", args: ["/a"] });
  assert.equal(revealProgram("C:\\a\\b.md", "win32").command, "explorer");
});

test("only http and https addresses are web addresses", () => {
  assert.equal(isWebAddress("https://a.dev"), true);
  assert.equal(isWebAddress("file:///etc/passwd"), false);
});

test("the clipboard program of each system", () => {
  const has = (...files: string[]) => (file: string) => files.includes(file);
  assert.deepEqual(clipboardProgram("darwin", has("/usr/bin/pbcopy"), {}), { command: "/usr/bin/pbcopy", args: [] });
  assert.equal(clipboardProgram("darwin", has(), {}), null);
  assert.deepEqual(clipboardProgram("win32", has(), {}), { command: "clip.exe", args: [] });
  const env = { PATH: "/usr/bin" };
  assert.deepEqual(clipboardProgram("linux", has("/usr/bin/xclip"), env), {
    command: "xclip",
    args: ["-selection", "clipboard"],
  });
  assert.deepEqual(clipboardProgram("linux", has("/usr/bin/wl-copy", "/usr/bin/xclip"), { ...env, WAYLAND_DISPLAY: "w0" }), {
    command: "wl-copy",
    args: [],
  });
  assert.equal(clipboardProgram("linux", has(), env), null);
});

test("findOnPath walks PATH in order", () => {
  assert.equal(findOnPath("x", { PATH: "/a:/b" }, (file) => file === "/b/x"), "/b/x");
  assert.equal(findOnPath("x", {}, () => true), null);
});

test("only macOS has a service manager so far", () => {
  assert.equal(serviceManager("darwin"), "launchd");
  assert.equal(serviceManager("linux"), "systemd");
  assert.equal(serviceManager("win32"), "none");
});
