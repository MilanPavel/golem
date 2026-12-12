import { expect, test } from "vitest";
import { fitSize, isPicture, MAX_SIDE } from "./picture.ts";

test("a picture that fits keeps its size; a larger one is shrunk on the long side", () => {
  expect(fitSize(800, 600)).toEqual({ width: 800, height: 600 });
  expect(fitSize(3136, 1568)).toEqual({ width: MAX_SIDE, height: 784 });
  expect(fitSize(1000, 4704)).toEqual({ width: 333, height: MAX_SIDE });
});

test("pictures are told by their type", () => {
  expect(isPicture(new File(["x"], "a.png", { type: "image/png" }))).toBe(true);
  expect(isPicture(new File(["x"], "a.pdf", { type: "application/pdf" }))).toBe(false);
});
