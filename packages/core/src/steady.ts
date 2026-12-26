import { fingerprint } from './second-capture.js';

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
/**
 * A capture that is slower than that still moves. A repeat between every two of its pictures would take the encoder's
 * time from the new ones, so wait until the next one is overdue, up to this long.
 */
const OVERDUE = 1.6;
const LAST_FIRST_REPEAT_MS = 70;
/** How long after a new picture to repeat it, given the times between the latest ones. */
export function firstRepeat(gaps: readonly number[]): number {
  const longest = Math.max(...gaps);
  // Fewer than three say nothing yet, and a longer pause means that the screen had come to rest.
  if (gaps.length < 3 || longest * OVERDUE > LAST_FIRST_REPEAT_MS) return FIRST_REPEAT_MS;
  return Math.max(FIRST_REPEAT_MS, longest * OVERDUE);
}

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
  /** The same without those that look like the one before, which two captures of one screen give. */
  readonly fresh: number;
  /** Those of `source` alone. It gives one only after a change, so there were at least that many new ones, wherever on the screen. */
  readonly own: number;
  readonly sent: number;
  /**
   * At most this many pictures a second, and after a while none at all until the screen changes. 0: none. null: as many
   * as come, and the newest one at once.
   */
  pace(fps: number | null): void;
  /** Takes pictures from a second capture of the same screen as well, see second-capture.ts. `ended` is called if it ends by itself. */
  join(track: MediaStreamTrack, ended: () => void): void;
  /** Ends the second capture. */
  part(): void;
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
  if (!Processor || !Generator) return { track: source, pictures: 0, fresh: 0, own: 0, sent: 0, pace: () => undefined, join: (t) => t.stop(), part: () => undefined, newest: () => Promise.resolve(null), stop: () => undefined };
  const readerOf = (track: MediaStreamTrack) => new Processor({ track, maxBufferSize: 1 }).readable.getReader();
  const reader = readerOf(source);
  let other: { track: MediaStreamTrack; reader: ReturnType<typeof readerOf> } | null = null;
  const out = new Generator({ kind: 'video' });
  const writer = out.writable.getWriter();
  let last: VideoFrame | null = null;
  let copy: Copy | null = null;
  let at = 0;
  let stamp = -Infinity;
  let stopped = false;
  let [pictures, sent, same, own] = [0, 0, 0, 0];
  let print: number | null = null;
  let gaps: number[] = [];
  let newestAt = -Infinity;
  let looking = false;
  /** Only while there are two captures: one alone gives a picture only after a change. */
  const look = async (frame: VideoFrame) => {
    if (looking) return;
    looking = true;
    const probe = frame.clone();
    try {
      const now = await fingerprint(probe);
      if (now === print) same++;
      print = now;
    } finally {
      looking = false;
      probe.close();
    }
  };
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
  const pump = async (from: typeof reader) => {
    for (;;) {
      const { done, value: frame } = await from.read();
      if (done || stopped) return frame?.close();
      pictures++;
      if (from === reader) own++;
      const arrived = performance.now();
      gaps = [...gaps.slice(-2), arrived - newestAt];
      newestAt = arrived;
      if (other) void look(frame).catch(() => undefined);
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
      // A repeat may already have used a later time, and a second capture counts from another moment.
      if (from === reader && !other && frame.timestamp > stamp) send(frame, arrived, firstRepeat(gaps));
      else {
        send(new VideoFrame(frame, { timestamp: Math.max(stamp + 1, stamp + Math.round((arrived - at) * 1000)) }), arrived, firstRepeat(gaps));
        frame.close();
      }
    }
  };
  void pump(reader).catch(() => undefined);
  const part = () => {
    const was = other;
    other = null;
    print = null;
    void was?.reader.cancel().catch(() => undefined);
    was?.track.stop();
  };
  return {
    track: out,
    get pictures() { return pictures; },
    get fresh() { return pictures - same; },
    get own() { return own; },
    get sent() { return sent; },
    join(track, ended) {
      part();
      if (stopped) return track.stop();
      const joined = (other = { track, reader: readerOf(track) });
      void pump(joined.reader).catch(() => undefined).then(() => {
        if (other !== joined) return;
        part();
        ended();
      });
    },
    part,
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
      part();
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
