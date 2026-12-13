import { render } from "@testing-library/react";
import { expect, test } from "vitest";
import { MiddleName, fileKind } from "./file-kind.tsx";

test("code gets its extension as the mark and its language as the kind", () => {
  expect(fileKind("main.rs")).toEqual({ mark: "rs", kind: "Rust code" });
  expect(fileKind("tool.PY")).toEqual({ mark: "py", kind: "Python code" });
  expect(fileKind("app.ts")).toEqual({ mark: "ts", kind: "TypeScript code" });
});

test("text, markdown, data, table and log files each have a mark", () => {
  expect(fileKind("notes.txt")).toEqual({ mark: "TXT", kind: "text" });
  expect(fileKind("README.md")).toEqual({ mark: "MD", kind: "markdown" });
  expect(fileKind("conf.yml")).toEqual({ mark: "YAML", kind: "data" });
  expect(fileKind("a.json")).toEqual({ mark: "JSON", kind: "data" });
  expect(fileKind("rows.csv")).toEqual({ mark: "CSV", kind: "table" });
  expect(fileKind("server.log")).toEqual({ mark: "LOG", kind: "log" });
});

test("an unknown kind, or a name with no extension, gets the default", () => {
  expect(fileKind("archive.zzz")).toEqual({ mark: "FILE", kind: "file" });
  expect(fileKind("Makefile")).toEqual({ mark: "FILE", kind: "file" });
  expect(fileKind(".gitignore")).toEqual({ mark: "FILE", kind: "file" });
});

test("a short name is not cut, a long one keeps its extension in view", () => {
  const { container, rerender } = render(<MiddleName name="a.txt" />);
  expect(container.querySelector(".flex-none")?.textContent).toBe("a.txt");
  rerender(<MiddleName name="a-name-that-is-much-too-long-to-fit.report.json" />);
  expect(container.querySelector(".flex-none")?.textContent).toBe("ort.json");
  expect(container.querySelector(".sr-only")?.textContent).toBe("a-name-that-is-much-too-long-to-fit.report.json");
});

test("sound files have a mark and the kind sound", () => {
  expect(fileKind("memo.m4a")).toEqual({ mark: "M4A", kind: "sound" });
  expect(fileKind("talk.FLAC")).toEqual({ mark: "FLAC", kind: "sound" });
  expect(fileKind("a.webm")).toEqual({ mark: "WEBM", kind: "sound" });
});
