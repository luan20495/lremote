/**
 * Turns multi-finger gestures into mouse actions. Free of DOM and network access, so it can be unit tested.
 *
 * pointer: the picture acts as a trackpad; the cursor follows the swipe and a tap clicks at the cursor.
 * touch: a tap clicks where the finger lands.
 */
export type Mode = 'pointer' | 'touch';
export type Button = 0 | 1 | 2;

export interface Actions {
  mode(): Mode;
  /** Move the cursor by a distance in touch-screen px. */
  moveBy(dx: number, dy: number): void;
  /** Put the cursor at a point in the stage. */
  moveTo(x: number, y: number): void;
  press(b: Button): void;
  release(b: Button): void;
  /** Finger travel in px; positive means the finger moved down or right. */
  scroll(dx: number, dy: number): void;
  zoom(x: number, y: number, factor: number): void;
  pan(dx: number, dy: number): void;
  /** Light vibration: held for long enough. */
  held(): void;
}

export interface Clock {
  now(): number;
  after(ms: number, fn: () => void): unknown;
  /** Before the next picture of this display. */
  frame(fn: () => void): unknown;
  cancel(id: unknown): void;
}
const realClock: Clock = {
  now: () => performance.now(),
  after: (ms, fn) => setTimeout(fn, ms),
  frame: (fn) => ({ frame: requestAnimationFrame(fn) }),
  cancel: (id) => (typeof id === 'object' && id !== null && 'frame' in id ? cancelAnimationFrame(id.frame as number) : clearTimeout(id as ReturnType<typeof setTimeout>)),
};

const SLOP = 9;
/** A quick tap rolls the fingertip further than a careful one, so right after touching down more drift still counts as a tap. */
const EARLY_SLOP = 12;
const EARLY_MS = 160;
const TAP_MS = 350;
const HOLD_MS = 450;
const DOUBLE_MS = 320;
const DOUBLE_DIST = 44;

interface P { x: number; y: number }
const dist = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y);

type State = 'idle' | 'one' | 'move' | 'drag' | 'multi' | 'scroll' | 'zoom' | 'pan' | 'done';

export class Gestures {
  private state: State = 'idle';
  private readonly fingers = new Map<number, P>();
  private start: P = { x: 0, y: 0 };
  private startedAt = 0;
  /** Most fingers seen in this gesture. */
  private most = 0;
  private spread = 0;
  private center: P = { x: 0, y: 0 };
  private startSpread = 0;
  private lastTap: (P & { at: number }) | null = null;
  private lastAt = 0;
  private hold: unknown = null;
  private glide: unknown = null;
  private speed: P = { x: 0, y: 0 };

  private readonly out: Actions;
  private readonly clock: Clock;

  constructor(out: Actions, clock: Clock = realClock) {
    this.out = out;
    this.clock = clock;
  }

  down(id: number, x: number, y: number): void {
    // The OS missed the previous lift of this finger: treat it as lifted.
    if (this.fingers.has(id)) this.up(id);
    const now = this.clock.now();
    this.stopGlide();
    this.fingers.set(id, { x, y });
    this.stopHold();
    if (this.state === 'done') return;
    if (this.fingers.size === 1) {
      this.start = { x, y };
      this.startedAt = this.lastAt = now;
      this.most = 1;
      const second = this.lastTap && now - this.lastTap.at < DOUBLE_MS && dist(this.lastTap, this.start) < DOUBLE_DIST;
      if (second && this.out.mode() === 'pointer') {
        // Second tap: press at once. A quick release makes a double click; hold and swipe makes a drag.
        this.state = 'drag';
        this.out.press(0);
        return;
      }
      this.state = 'one';
      this.hold = this.clock.after(HOLD_MS, () => this.onHold());
      return;
    }
    // More fingers joined: only while the gesture is still new, to avoid jumps half-way.
    if (this.state === 'drag') this.out.release(0);
    this.most = Math.max(this.most, this.fingers.size);
    this.measure();
    this.start = this.center;
    this.startSpread = this.spread;
    this.state = 'multi';
  }

  private onHold(): void {
    this.hold = null;
    if (this.state !== 'one') return;
    this.out.held();
    if (this.out.mode() === 'pointer') {
      this.state = 'drag';
      this.out.press(0);
    } else {
      this.state = 'done';
      this.out.moveTo(this.start.x, this.start.y);
      this.out.press(2);
      this.out.release(2);
      this.lastTap = null;
    }
  }

  move(id: number, x: number, y: number): void {
    const was = this.fingers.get(id);
    if (!was) return;
    const now = this.clock.now();
    this.fingers.set(id, { x, y });
    if (this.state === 'one') {
      if (dist(this.start, { x, y }) < (now - this.startedAt < EARLY_MS ? EARLY_SLOP : SLOP)) return;
      if (this.out.mode() === 'pointer') this.state = 'move';
      else {
        // Wait a beat: two fingers landing slightly apart must not count as a drag.
        if (now - this.startedAt < 70) return;
        this.state = 'drag';
        this.out.moveTo(this.start.x, this.start.y);
        this.out.press(0);
      }
      this.stopHold();
    }
    if (this.state === 'move' || this.state === 'drag') {
      if (this.out.mode() === 'touch') this.out.moveTo(x, y);
      else {
        const dx = x - was.x;
        const dy = y - was.y;
        const v = Math.hypot(dx, dy) / Math.max(1, now - this.lastAt);
        const k = 1 + Math.min(1.6, Math.max(0, v - 0.25) * 1.2);
        this.out.moveBy(dx * k, dy * k);
      }
      this.lastAt = now;
      return;
    }
    if (this.fingers.size < 2) return;
    const before = { c: this.center, s: this.spread };
    this.measure();
    if (this.state === 'multi') {
      const travel = dist(this.start, this.center);
      const pinch = Math.abs(this.spread - this.startSpread);
      if (this.fingers.size >= 3) {
        if (travel > SLOP) this.state = 'pan';
      } else if (pinch > 16 && pinch > travel) this.state = 'zoom';
      else if (travel > SLOP) this.state = 'scroll';
      this.speed = { x: 0, y: 0 };
      this.lastAt = now;
      return;
    }
    const dx = this.center.x - before.c.x;
    const dy = this.center.y - before.c.y;
    if (this.state === 'scroll') {
      this.out.scroll(dx, dy);
      // Each finger reports separately, so smooth over a short window before deriving the speed.
      const dt = Math.max(8, now - this.lastAt);
      this.speed = { x: this.speed.x * 0.7 + (dx / dt) * 0.3, y: this.speed.y * 0.7 + (dy / dt) * 0.3 };
      this.lastAt = now;
    } else if (this.state === 'zoom') {
      this.out.pan(dx, dy);
      if (before.s > 0) this.out.zoom(this.center.x, this.center.y, this.spread / before.s);
    } else if (this.state === 'pan') this.out.pan(dx, dy);
  }

  up(id: number): void {
    const p = this.fingers.get(id);
    if (!p) return;
    const now = this.clock.now();
    this.fingers.delete(id);
    this.stopHold();
    const quick = now - this.startedAt < TAP_MS;
    if (this.state === 'one') {
      this.tap(p, now);
    } else if (this.state === 'drag') {
      this.out.release(0);
      this.lastTap = quick && dist(this.start, p) < SLOP ? { ...p, at: now } : null;
    } else if (this.state === 'multi' && quick) {
      const b: Button = this.most >= 3 ? 1 : 2;
      if (this.out.mode() === 'touch') this.out.moveTo(this.start.x, this.start.y);
      this.out.press(b);
      this.out.release(b);
      this.lastTap = null;
    } else if (this.state === 'scroll' && now - this.lastAt < 60) this.startGlide();
    // The remaining fingers must not start a new gesture.
    this.state = this.fingers.size ? 'done' : 'idle';
  }

  private tap(p: P, now: number): void {
    const near = this.lastTap && now - this.lastTap.at < DOUBLE_MS + TAP_MS && dist(this.lastTap, p) < DOUBLE_DIST;
    if (this.out.mode() === 'touch') {
      // A double click needs the same spot twice, while fingers drift by a few px.
      const at = near ? this.lastTap! : p;
      this.out.moveTo(at.x, at.y);
      this.lastTap = { x: at.x, y: at.y, at: now };
    } else this.lastTap = { ...p, at: now };
    this.out.press(0);
    this.out.release(0);
  }

  /** The OS took over the gesture, or the app went to the background. */
  cancel(): void {
    if (this.state === 'drag') this.out.release(0);
    this.stopHold();
    this.stopGlide();
    this.fingers.clear();
    this.lastTap = null;
    this.state = 'idle';
  }

  private measure(): void {
    const ps = [...this.fingers.values()];
    const c = { x: ps.reduce((a, p) => a + p.x, 0) / ps.length, y: ps.reduce((a, p) => a + p.y, 0) / ps.length };
    this.center = c;
    this.spread = (ps.reduce((a, p) => a + dist(p, c), 0) / ps.length) * 2;
  }

  private startGlide(): void {
    if (Math.hypot(this.speed.x, this.speed.y) < 0.15) return;
    // In step with the display. A timer of 16 ms drifts against it, and a phone delays timers further when it saves power,
    // so the distance follows the time that has really passed.
    let last = this.clock.now();
    const step = () => {
      this.glide = null;
      const now = this.clock.now();
      const ms = Math.min(100, now - last);
      last = now;
      const slower = 0.94 ** (ms / 16);
      this.speed = { x: this.speed.x * slower, y: this.speed.y * slower };
      if (Math.hypot(this.speed.x, this.speed.y) < 0.03) return;
      this.out.scroll(this.speed.x * ms, this.speed.y * ms);
      this.glide = this.clock.frame(step);
    };
    this.glide = this.clock.frame(step);
  }
  private stopGlide(): void {
    if (this.glide !== null) this.clock.cancel(this.glide);
    this.glide = null;
  }
  private stopHold(): void {
    if (this.hold !== null) this.clock.cancel(this.hold);
    this.hold = null;
  }
}
