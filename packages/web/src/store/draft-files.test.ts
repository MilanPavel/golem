import { expect, test } from "vitest";
import { countLines } from "./draft-files.ts";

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
