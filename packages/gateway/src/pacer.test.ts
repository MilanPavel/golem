import assert from "node:assert/strict";
import { test } from "node:test";

import { createPacer } from "./pacer.ts";

const frame = (n: number, size = 100) => new Uint8Array(size).fill(n % 256);

test("frames over the budget wait, and come out in order, at the allowed rate", async () => {
  const out: number[] = [];
  const pacer = createPacer({
    write: (f) => out.push(f[0] ?? -1),
    framesPerSecond: 200,
    burstFrames: 10,
    bytesPerSecond: 1_000_000,
    burstBytes: 100_000,
  });
  const started = Date.now();
  for (let n = 0; n < 50; n++) pacer.push(frame(n));
  // A slow runner may take a few ms to push 50 frames, and at 200 a second the bucket refills a frame
  // every 5 ms, so allow a few more than the burst, but far from all 50.
  assert.ok(out.length >= 10 && out.length < 20, `only about the burst goes out at once, got ${out.length}`);
  while (out.length < 50) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(out, Array.from({ length: 50 }, (_, n) => n));
  assert.ok(Date.now() - started >= 150, "40 frames at 200 a second take about 200 ms");
  assert.equal(pacer.queuedBytes, 0);
});

test("a frame larger than the byte burst still goes out", async () => {
  const out: number[] = [];
  const pacer = createPacer({ write: (f) => out.push(f.length), framesPerSecond: 1000, burstFrames: 5, bytesPerSecond: 100_000, burstBytes: 1000 });
  pacer.push(frame(1, 5000));
  pacer.push(frame(2, 5000));
  while (out.length < 2) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(out, [5000, 5000]);
});

test("clear forgets what waits", async () => {
  const out: number[] = [];
  const pacer = createPacer({ write: (f) => out.push(f[0] ?? -1), framesPerSecond: 10, burstFrames: 1, bytesPerSecond: 1_000_000, burstBytes: 1000 });
  for (let n = 0; n < 5; n++) pacer.push(frame(n));
  assert.equal(pacer.queuedBytes, 400);
  pacer.clear();
  assert.equal(pacer.queuedBytes, 0);
  await new Promise((r) => setTimeout(r, 250));
  assert.deepEqual(out, [0]);
});
