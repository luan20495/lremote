/**
 * Windows hands out a new picture only when the screen changes, and a hardware encoder divides its bits over the
 * pictures it expects each second. After a quiet spell it expects one, so the next picture got a whole second's worth:
 * 340 KB and 400 ms on the way, seen between two real machines through a relay. Repeating the last picture keeps the
 * encoder at a steady rate. A repeat costs little, and it lets the encoder sharpen a picture sent in a hurry.
 */
export const STEADY_FPS = 30;
/**
 * WebRTC drops a picture that follows another too closely, which happens when the screen changes right after a repeat.
 * So a new picture goes out again soon. While the screen keeps moving, the next one always comes first.
 */
const FIRST_REPEAT_MS = 20;

interface Processor { readable: ReadableStream<VideoFrame> }
interface Generator extends MediaStreamTrack { writable: WritableStream<VideoFrame> }
const api = () => globalThis as unknown as {
  MediaStreamTrackProcessor?: new (o: { track: MediaStreamTrack; maxBufferSize?: number }) => Processor;
  MediaStreamTrackGenerator?: new (o: { kind: 'video' }) => Generator;
};

export interface Steady {
  /** Send this one. `source` still decides when the capture ends. */
  track: MediaStreamTrack;
  /** New pictures so far, and all that were handed on, repeats included. */
  readonly pictures: number;
  readonly sent: number;
  /**
   * At most this many pictures a second, and after a while none at all until the screen changes. 0: none. null: as many
   * as come, and the newest one at once.
   */
  pace(fps: number | null): void;
  /** A copy of the newest picture, for another session that starts on the same screen. */
  newest(): Promise<Copy | null>;
  stop(): void;
}
/** At a slower pace a picture is repeated this many times, which is enough to make it sharp and to replace lost packets. */
const SLOW_REPEATS = 15;

interface Copy {
  data: Uint8Array<ArrayBuffer>;
  timestamp: number;
  init: Omit<VideoFrameBufferInit, 'timestamp'>;
}
/** Chromium drops a picture that shares its memory with the one before, so a repeat has to be a real copy: about 0.5 ms for 1920×1080. */
async function copyOf(frame: VideoFrame, spare: Uint8Array<ArrayBuffer> | null): Promise<Copy> {
  const size = frame.allocationSize();
  const data = spare?.byteLength === size ? spare : new Uint8Array(size);
  const layout = await frame.copyTo(data);
  const { width, height } = frame.visibleRect!;
  return { data, timestamp: frame.timestamp, init: { format: frame.format!, codedWidth: width, codedHeight: height, layout, colorSpace: frame.colorSpace } };
}

/** A capture that others use already gives nothing until the screen changes. After this long, borrow a picture. */
const BORROW_MS = 150;

/**
 * `onPicture` hears about every new picture and its height, not about repeats. `like`: one that already runs on the same
 * screen, asked for its newest picture when `source` gives none.
 */
export function steady(source: MediaStreamTrack, onPicture: (height: number) => void = () => undefined, like: () => Steady | null = () => null, fps = STEADY_FPS): Steady {
  const { MediaStreamTrackProcessor: Processor, MediaStreamTrackGenerator: Generator } = api();
  // Only Chromium has these, and only Chromium captures for us.
  if (!Processor || !Generator) return { track: source, pictures: 0, sent: 0, pace: () => undefined, newest: () => Promise.resolve(null), stop: () => undefined };
  const reader = new Processor({ track: source, maxBufferSize: 1 }).readable.getReader();
  const out = new Generator({ kind: 'video' });
  const writer = out.writable.getWriter();
  let last: VideoFrame | null = null;
  let copy: Copy | null = null;
  let at = 0;
  let stamp = -Infinity;
  let stopped = false;
  let [pictures, sent] = [0, 0];
  let repeat: ReturnType<typeof setTimeout> | undefined;
  let slow: number | null = null;
  let repeats = 0;
  const send = (frame: VideoFrame, now: number, wait: number) => {
    clearTimeout(repeat);
    repeat = setTimeout(() => void again().catch((e: unknown) => console.warn('repeat:', e)), wait);
    at = now;
    stamp = frame.timestamp;
    // Nobody takes the pictures right now: drop this one instead of building up a delay.
    if ((writer.desiredSize ?? 0) <= 0) return frame.close();
    sent++;
    writer.write(frame).catch(() => frame.close());
  };
  const again = async () => {
    const from = last;
    if (from && !copy) {
      const made = await copyOf(from, spare);
      // Something moved, or the session ended, in the meantime.
      if (last !== from || stopped) return;
      copy = made;
      spare = made.data;
      last.close();
      last = null;
    }
    if (!copy || stopped) return;
    const now = performance.now();
    if (slow !== null && (!slow || ++repeats > SLOW_REPEATS)) return;
    send(new VideoFrame(copy.data, { ...copy.init, timestamp: stamp + Math.round((now - at) * 1000) }), now, 1000 / (slow ?? fps));
  };
  let spare: Uint8Array<ArrayBuffer> | null = null;
  const borrow = setTimeout(() => void like()?.newest().then((c) => {
    if (!c || pictures || stopped) return;
    copy = c;
    onPicture(c.init.codedHeight);
    if (slow === null) send(new VideoFrame(c.data, { ...c.init, timestamp: c.timestamp }), performance.now(), FIRST_REPEAT_MS);
    else if (slow) void again();
  }).catch((e: unknown) => console.warn('borrow:', e)), BORROW_MS);
  void (async () => {
    for (;;) {
      const { done, value: frame } = await reader.read();
      if (done || stopped) return frame?.close();
      pictures++;
      onPicture(frame.visibleRect?.height ?? frame.codedHeight);
      last?.close();
      last = frame.clone();
      copy = null;
      repeats = 0;
      if (slow !== null) {
        frame.close();
        // Whatever is newest goes out when its turn comes.
        clearTimeout(repeat);
        if (slow) repeat = setTimeout(() => void again().catch((e: unknown) => console.warn('slow:', e)), Math.max(0, at + 1000 / slow - performance.now()));
        continue;
      }
      // A repeat may already have used a later time.
      if (frame.timestamp > stamp) send(frame, performance.now(), FIRST_REPEAT_MS);
      else {
        send(new VideoFrame(frame, { timestamp: stamp + 1 }), performance.now(), FIRST_REPEAT_MS);
        frame.close();
      }
    }
  })().catch(() => undefined);
  return {
    track: out,
    get pictures() { return pictures; },
    get sent() { return sent; },
    pace(next) {
      if (next === slow) return;
      slow = next;
      repeats = 0;
      clearTimeout(repeat);
      if (slow !== 0) void again().catch((e: unknown) => console.warn('pace:', e));
    },
    async newest() {
      if (copy) return { ...copy, data: copy.data.slice() };
      const frame = last?.clone();
      if (!frame) return null;
      try {
        return await copyOf(frame, null);
      } finally {
        frame.close();
      }
    },
    stop() {
      if (stopped) return;
      stopped = true;
      clearTimeout(borrow);
      clearTimeout(repeat);
      last?.close();
      last = null;
      void reader.cancel().catch(() => undefined);
      void writer.close().catch(() => undefined);
      out.stop();
    },
  };
}
