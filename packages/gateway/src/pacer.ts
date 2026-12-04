// Paces the data frames the gateway sends to the relay. The relay closes a socket with 4429 above 100
// frames a second (burst 200) or 1 MiB a second (ADR-051). A replay of a long session is one burst of
// frames, so without pacing the relay cuts the Mac off partway and the phone never gets the rest.

export interface PacerOptions {
  /** Called for each frame, in the order they were pushed, once the budget allows it. */
  write(frame: Uint8Array): void;
  framesPerSecond: number;
  burstFrames: number;
  bytesPerSecond: number;
  /** At least the largest frame. */
  burstBytes: number;
}

export interface Pacer {
  push(frame: Uint8Array): void;
  /** Bytes pushed and not yet written. */
  readonly queuedBytes: number;
  /** Forget what waits. */
  clear(): void;
}

export function createPacer(options: PacerOptions): Pacer {
  let queue: Uint8Array[] = [];
  let head = 0;
  let queuedBytes = 0;
  let frameTokens = options.burstFrames;
  let byteTokens = options.burstBytes;
  let last = Date.now();
  let timer: ReturnType<typeof setTimeout> | null = null;

  function refill(): void {
    const now = Date.now();
    const seconds = (now - last) / 1000;
    last = now;
    frameTokens = Math.min(options.burstFrames, frameTokens + seconds * options.framesPerSecond);
    byteTokens = Math.min(options.burstBytes, byteTokens + seconds * options.bytesPerSecond);
  }

  function drain(): void {
    timer = null;
    refill();
    while (head < queue.length) {
      const frame = queue[head] as Uint8Array;
      if (frameTokens < 1 || byteTokens < Math.min(frame.length, options.burstBytes)) break;
      frameTokens -= 1;
      byteTokens -= frame.length;
      queuedBytes -= frame.length;
      head += 1;
      options.write(frame);
    }
    if (head === queue.length) {
      queue = [];
      head = 0;
      return;
    }
    if (head > 1024) {
      queue = queue.slice(head);
      head = 0;
    }
    const next = queue[head] as Uint8Array;
    const waitFrames = (1 - frameTokens) / options.framesPerSecond;
    const waitBytes = (Math.min(next.length, options.burstBytes) - byteTokens) / options.bytesPerSecond;
    timer = setTimeout(drain, Math.max(5, Math.ceil(Math.max(waitFrames, waitBytes, 0) * 1000)));
  }

  return {
    push(frame) {
      queue.push(frame);
      queuedBytes += frame.length;
      if (timer === null) drain();
    },
    get queuedBytes() {
      return queuedBytes;
    },
    clear() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      queue = [];
      head = 0;
      queuedBytes = 0;
    },
  };
}
