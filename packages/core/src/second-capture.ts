/** One second of a capture: pictures that differ from the one before, and how many of those the encoder took. */
export interface CaptureSecond { fresh: number; encoded: number }

/** Below this share of the wanted rate a moving screen counts as held back, once it has lasted for PATIENCE seconds. */
const HELD_BACK = 0.8;
/** Fewer new pictures than this are a screen on which little moves, not a slow capture. */
const MOVES = 15;
const PATIENCE = 3;
/** The second capture takes a moment to start and to fall into step. */
const SETTLE = 2;
const TRIAL = 3;
/** Pictures that a second capture has to bring, compared with one alone, to be worth its processor time. */
const [WORTH_FRESH, WORTH_ENCODED] = [1.2, 1.1];
/** Seconds before another try, four times as long after each one that brought nothing. */
const [FIRST_WAIT, LAST_WAIT] = [30, 600];
/** Seconds with little movement after which the second capture ends. It looks at the screen all the time, moving or not. */
const REST = 10;
/** A trial that has seen too little movement for a verdict by then ends without one. */
const LONGEST_TRIAL = 15;

/**
 * Chromium captures a screen on one thread, and rests as long as each capture took. A picture of 3840×2160 takes 17 ms
 * and more, so no more than 28 to 39 a second come out, whatever the encoder could take. A second capture of the same
 * screen works while the first one rests. This decides when to start one, and whether it is worth keeping: a film with 30 pictures a
 * second looks the same from here as a slow capture, and gains nothing.
 */
export class SecondCapture {
  private state: 'alone' | 'trial' | 'kept' = 'alone';
  private seconds: CaptureSecond[] = [];
  private before: CaptureSecond = { fresh: 0, encoded: 0 };
  private rested = 0;
  private tested = 0;
  private wait = FIRST_WAIT;
  private since = Infinity;

  /** What to do now with the second capture. `wanted`: pictures a second that were asked of the first. */
  second(s: CaptureSecond, wanted: number): 'start' | 'stop' | null {
    this.since++;
    if (this.state === 'alone') {
      const slow = s.fresh >= MOVES && s.fresh < wanted * HELD_BACK;
      this.seconds = slow ? [...this.seconds, s] : [];
      if (this.seconds.length < PATIENCE || this.since < this.wait) return null;
      this.before = mean(this.seconds);
      this.seconds = [];
      this.tested = 0;
      this.state = 'trial';
      return 'start';
    }
    this.rested = s.fresh < MOVES ? this.rested + 1 : 0;
    if (this.state === 'kept') return this.rested >= REST ? this.end() : null;
    if (this.rested >= REST || ++this.tested >= LONGEST_TRIAL) {
      this.since = 0;
      return this.end();
    }
    // A screen that came to rest in the middle says nothing about either.
    if (s.fresh < MOVES) return null;
    this.seconds.push(s);
    if (this.seconds.length < SETTLE + TRIAL) return null;
    const now = mean(this.seconds.slice(SETTLE));
    if (now.fresh >= this.before.fresh * WORTH_FRESH && now.encoded >= this.before.encoded * WORTH_ENCODED) {
      this.state = 'kept';
      this.wait = FIRST_WAIT;
      return null;
    }
    this.end();
    this.since = 0;
    this.wait = Math.min(LAST_WAIT, this.wait * (this.tried ? 4 : 1));
    this.tried = true;
    return 'stop';
  }
  private tried = false;
  /** Whether a second capture is wanted right now. */
  get active(): boolean {
    return this.state !== 'alone';
  }

  /** The capture was replaced, or pauses. */
  reset(): void {
    this.end();
  }

  /** The second one ended by itself. Something is wrong with it, so the next try waits, ever longer. */
  broke(): void {
    if (this.state === 'alone') return;
    this.end();
    this.since = 0;
    this.wait = Math.min(LAST_WAIT, this.wait * 4);
  }

  private end(): 'stop' {
    this.state = 'alone';
    this.seconds = [];
    this.rested = 0;
    return 'stop';
  }
}

function mean(l: CaptureSecond[]): CaptureSecond {
  const of = (k: keyof CaptureSecond) => l.reduce((n, s) => n + s[k], 0) / l.length;
  return { fresh: of('fresh'), encoded: of('encoded') };
}

/** Five stripes from top to bottom, 16 pixels wide: enough to see whether text scrolled, at a fraction of the cost of the whole picture. */
export async function fingerprint(frame: VideoFrame): Promise<number> {
  const { width, height } = frame.visibleRect!;
  let h = 0;
  for (const part of [0.1, 0.3, 0.5, 0.7, 0.9]) {
    const rect = { x: Math.floor((width * part) / 2) * 2, y: 0, width: Math.min(16, width & ~1), height: height & ~1 };
    const bytes = new Uint8Array(frame.allocationSize({ rect }));
    await frame.copyTo(bytes, { rect });
    for (let i = 0; i < bytes.length; i += 3) h = (h * 31 + bytes[i]!) | 0;
  }
  return h;
}
