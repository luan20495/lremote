/**
 * Pictures of Windows' secure desktop, which only the helper can take, turned into a video track like any other capture.
 * The helper sends the rows that changed; the last whole picture stays here.
 */
export interface Picture {
  width: number;
  height: number;
  top: number;
  rows: number;
  data: Uint8Array<ArrayBuffer>;
}
interface Generator extends MediaStreamTrack { writable: WritableStream<VideoFrame> }
const Generator = (globalThis as unknown as { MediaStreamTrackGenerator: new (o: { kind: 'video' }) => Generator }).MediaStreamTrackGenerator;

export class SecureScreen {
  private whole: { width: number; height: number; data: Uint8Array<ArrayBuffer> } | null = null;
  private readonly tracks = new Map<Generator, WritableStreamDefaultWriter<VideoFrame>>();
  private waiting: (() => void)[] = [];

  add(p: Picture): void {
    if (this.whole?.width !== p.width || this.whole.height !== p.height) this.whole = { width: p.width, height: p.height, data: new Uint8Array(p.width * p.height * 4) };
    this.whole.data.set(p.data, p.top * p.width * 4);
    for (const g of this.tracks.keys()) this.show(g);
    for (const f of this.waiting.splice(0)) f();
  }

  private show(g: Generator): void {
    const w = this.tracks.get(g);
    if (g.readyState === 'ended' || !w) return void this.tracks.delete(g);
    if (!this.whole || (w.desiredSize ?? 0) <= 0) return;
    const { width, height, data } = this.whole;
    const frame = new VideoFrame(data, { format: 'BGRX', codedWidth: width, codedHeight: height, timestamp: Math.round(performance.now() * 1000) });
    w.write(frame).catch(() => frame.close());
  }

  /** Resolves with the first picture in it, or black if none comes in time. */
  async stream(): Promise<MediaStream> {
    if (!this.whole) await Promise.race([new Promise<void>((ok) => this.waiting.push(ok)), new Promise((ok) => setTimeout(ok, 2000))]);
    this.whole ??= { width: 1280, height: 720, data: new Uint8Array(1280 * 720 * 4) };
    const g = new Generator({ kind: 'video' });
    const { width, height } = this.whole;
    // A generated track does not know its size, and the picture is scaled by it.
    g.getSettings = () => ({ width, height });
    this.tracks.set(g, g.writable.getWriter());
    this.show(g);
    // Whoever reads the track starts a moment later and misses the first one, and a lock screen may not change for a while.
    for (const ms of [50, 200, 500, 1000]) setTimeout(() => this.show(g), ms);
    return new MediaStream([g]);
  }

  /** The secure desktop is gone; the next one starts afresh. */
  clear(): void {
    this.whole = null;
  }
}
