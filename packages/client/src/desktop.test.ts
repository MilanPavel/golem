import assert from "node:assert/strict";
import path from "node:path";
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
  // Linux lookups join PATH entries with the host's separator, so the fake machine does the same.
  const bin = (name: string) => path.join("/usr/bin", name);
  const env = { PATH: "/usr/bin" };
  assert.deepEqual(clipboardProgram("linux", has(bin("xclip")), env), {
    command: "xclip",
    args: ["-selection", "clipboard"],
  });
  assert.deepEqual(clipboardProgram("linux", has(bin("wl-copy"), bin("xclip")), { ...env, WAYLAND_DISPLAY: "w0" }), {
    command: "wl-copy",
    args: [],
  });
  assert.equal(clipboardProgram("linux", has(), env), null);
});

test("findOnPath walks PATH in order", () => {
  const wanted = path.join("/b", "x");
  assert.equal(findOnPath("x", { PATH: ["/a", "/b"].join(path.delimiter) }, (file) => file === wanted), wanted);
  assert.equal(findOnPath("x", {}, () => true), null);
});

test("each system has its own service manager", () => {
  assert.equal(serviceManager("darwin"), "launchd");
  assert.equal(serviceManager("linux"), "systemd");
  assert.equal(serviceManager("win32"), "run-key");
  assert.equal(serviceManager("freebsd"), "none");
});
