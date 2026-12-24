/**
 * Windows hands out a new picture only when the screen changes, and a hardware encoder divides its bits over the
 * pictures it expects each second. After a quiet spell it expects one, so the next picture got a whole second's worth:
 * 340 KB and 400 ms on the way, seen between two real machines through a relay. Repeating the last picture keeps the
 * encoder at a steady rate. A repeat costs next to nothing, and it lets the encoder sharpen a picture sent in a hurry.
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
  stop(): void;
}

/** `onPicture` hears about every new picture, not about repeats. */
export function steady(source: MediaStreamTrack, onPicture: () => void = () => undefined, fps = STEADY_FPS): Steady {
  const { MediaStreamTrackProcessor: Processor, MediaStreamTrackGenerator: Generator } = api();
  // Only Chromium has these, and only Chromium captures for us.
  if (!Processor || !Generator) return { track: source, pictures: 0, sent: 0, stop: () => undefined };
  const reader = new Processor({ track: source, maxBufferSize: 1 }).readable.getReader();
  const out = new Generator({ kind: 'video' });
  const writer = out.writable.getWriter();
  let last: VideoFrame | null = null;
  let at = 0;
  let stamp = -Infinity;
  let stopped = false;
  let [pictures, sent] = [0, 0];
  let repeat: ReturnType<typeof setTimeout> | undefined;
  const send = (frame: VideoFrame, now: number, wait: number) => {
    clearTimeout(repeat);
    repeat = setTimeout(again, wait);
    at = now;
    stamp = frame.timestamp;
    // Nobody takes the pictures right now: drop this one instead of building up a delay.
    if ((writer.desiredSize ?? 0) <= 0) return frame.close();
    sent++;
    writer.write(frame).catch(() => frame.close());
  };
  const again = () => {
    const now = performance.now();
    if (last) send(new VideoFrame(last, { timestamp: stamp + Math.round((now - at) * 1000) }), now, 1000 / fps);
  };
  void (async () => {
    for (;;) {
      const { done, value: frame } = await reader.read();
      if (done || stopped) return frame?.close();
      pictures++;
      onPicture();
      last?.close();
      last = frame.clone();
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
    stop() {
      if (stopped) return;
      stopped = true;
      clearTimeout(repeat);
      last?.close();
      last = null;
      void reader.cancel().catch(() => undefined);
      void writer.close().catch(() => undefined);
      out.stop();
    },
  };
}
