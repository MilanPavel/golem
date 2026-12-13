import { expect, test } from "vitest";
import { countLines, isLargePaste, pastedName } from "./draft-files.ts";

const bytes = (text: string) => new TextEncoder().encode(text);

test("lines of a small text are counted, with or without a last newline", () => {
  expect(countLines(bytes("a\nb\nc"))).toBe(3);
  expect(countLines(bytes("a\nb\nc\n"))).toBe(3);
  expect(countLines(bytes("one"))).toBe(1);
});

test("an empty file, a big one, and one with a zero byte have no count", () => {
  expect(countLines(new Uint8Array(0))).toBeNull();
  expect(countLines(new Uint8Array(1_000_000).fill(97))).toBeNull();
  expect(countLines(Uint8Array.from([97, 0, 98]))).toBeNull();
});

test("a paste is large past 100 lines or 6,000 characters, and a last line break does not count", () => {
  expect(isLargePaste(Array.from({ length: 100 }, () => "a").join("\n"))).toBe(false);
  expect(isLargePaste(Array.from({ length: 100 }, () => "a").join("\n") + "\n\n")).toBe(false);
  expect(isLargePaste(Array.from({ length: 101 }, () => "a").join("\n"))).toBe(true);
  expect(isLargePaste("x".repeat(6_000))).toBe(false);
  expect(isLargePaste("x".repeat(6_001))).toBe(true);
});

test("a pasted name takes the extension of the language and the first free number", () => {
  expect(pastedName([], undefined)).toBe("pasted.txt");
  expect(pastedName([], "typescript")).toBe("pasted.ts");
  expect(pastedName([], "unknownlang")).toBe("pasted.txt");
  expect(pastedName(["pasted.txt"], undefined)).toBe("pasted-2.txt");
  expect(pastedName(["pasted.ts", "pasted-2.txt"], "rust")).toBe("pasted-3.rs");
});
