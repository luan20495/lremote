/** Captures a screen once for all sessions that show it at the same rate, because every capture copies each picture. */
export class SharedCapture {
  private taken: { displayId: string; fps: number; track: MediaStreamTrack }[] = [];

  constructor(private readonly capture: (displayId: string, fps: number) => Promise<MediaStream>) {}

  /** Give the tracks back by stopping them. The capture ends with the last one. */
  async get(displayId: string, fps: number): Promise<MediaStream> {
    // The rates have to be equal, or a session would think that its encoder cannot keep up.
    const same = () => this.taken.find((t) => t.displayId === displayId && t.fps === fps && t.track.readyState === 'live');
    const stream = same() ? new MediaStream([same()!.track.clone()]) : await this.capture(displayId, fps);
    this.taken = [...this.taken.filter((t) => t.track.readyState === 'live'), { displayId, fps, track: stream.getVideoTracks()[0]! }];
    return stream;
  }
}
