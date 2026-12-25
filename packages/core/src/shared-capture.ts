/** Captures a screen once for all sessions that show it at the same rate, because every capture copies each picture. */
export class SharedCapture {
  private taken: { displayId: string; fps: number; track: MediaStreamTrack }[] = [];
  /** Captures on their way, by display and rate. */
  private readonly opening = new Map<string, Promise<unknown>>();

  constructor(private readonly capture: (displayId: string, fps: number) => Promise<MediaStream>) {}

  /** Give the tracks back by stopping them. The capture ends with the last one. */
  async get(displayId: string, fps: number): Promise<MediaStream> {
    // The rates have to be equal, or a session would think that its encoder cannot keep up.
    const key = `${fps} ${displayId}`;
    for (let wait; (wait = this.opening.get(key)); ) await wait.catch(() => undefined);
    this.taken = this.taken.filter((t) => t.track.readyState === 'live');
    const running = this.taken.find((t) => t.displayId === displayId && t.fps === fps);
    if (running) return this.keep(displayId, fps, new MediaStream([running.track.clone()]));
    const opening = this.capture(displayId, fps).then((stream) => this.keep(displayId, fps, stream));
    this.opening.set(key, opening);
    return opening.finally(() => this.opening.delete(key));
  }

  private keep(displayId: string, fps: number, stream: MediaStream): MediaStream {
    this.taken.push({ displayId, fps, track: stream.getVideoTracks()[0]! });
    return stream;
  }
}
