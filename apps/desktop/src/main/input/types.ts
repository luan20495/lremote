import type { InputEvent, MouseButton } from '@lremote/core';

export type Button = MouseButton;

/** Thin layer over the operating system's API. Coordinates use whatever unit that API uses. */
export interface Backend {
  /** `held` is the button being held, so macOS can tell a move from a drag. */
  move(x: number, y: number, held: Button | null): void;
  button(b: Button, down: boolean, x: number, y: number): void;
  /** `steps`: a wheel that turns in steps, 100 each. Otherwise pixels. */
  wheel(dx: number, dy: number, steps: boolean): void;
  /** Pinching; negative zooms in. `held`: keys that are down, so that a key already held is not released. */
  zoom(d: number, held: ReadonlySet<string>): void;
  key(code: string, down: boolean): void;
  text(s: string): void;
  /** Current pointer position. */
  cursor(): { x: number; y: number };
  /** Windows: whether the window at this point, or the one with the keyboard, belongs to a program with higher rights. The system drops input for those without an error. */
  refuses?(at: { x: number; y: number } | null): boolean;
  /** macOS: whether this very process may control the machine. */
  trusted?(): boolean;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Remembers held keys and buttons, so a broken session never leaves one stuck. */
export class Injector {
  private readonly keys = new Set<string>();
  private readonly buttons = new Set<Button>();
  private rect: Rect = { x: 0, y: 0, width: 1, height: 1 };
  private pos = { x: 0, y: 0 };

  private refused = false;
  private checkedKeys = 0;
  private checkedMoves = 0;
  /** Where the last few moves were supposed to put the pointer; the newest may still be on its way. */
  private sent: { x: number; y: number }[] = [];
  private missed = 0;

  /** `onRefused` reports when input starts or stops landing on a window that ignores it. */
  constructor(private readonly backend: Backend, private readonly onRefused?: (refused: boolean) => void) {}

  private check(at: { x: number; y: number } | null): void {
    if (!this.onRefused || !this.backend.refuses) return;
    this.report(this.backend.refuses(at) || this.missed > 1);
  }
  private report(now: boolean): void {
    if (now !== this.refused) this.onRefused?.((this.refused = now));
  }

  /**
   * With a window of higher rights in front, Windows may drop the moves of the pointer too, over any window. So look
   * whether the last move arrived. Someone at the machine can move the pointer as well, which is why the window counts.
   */
  private checkMoves(): void {
    if (!this.onRefused || !this.backend.refuses || performance.now() - this.checkedMoves < 400) return;
    this.checkedMoves = performance.now();
    const at = this.backend.cursor();
    const lost = this.sent.length > 0 && this.sent.every((p) => Math.hypot(at.x - p.x, at.y - p.y) > 4) && this.backend.refuses(null);
    if (lost) this.missed++;
    else if (this.missed) {
      this.missed = 0;
      return this.report(false);
    }
    if (this.missed > 1) this.report(true);
  }

  setRect(r: Rect): void {
    this.rect = r;
  }

  private at(x: number, y: number): { x: number; y: number } {
    const { rect: r } = this;
    // The last point is width - 1; beyond that lies the next display.
    return (this.pos = { x: r.x + x * Math.max(0, r.width - 1), y: r.y + y * Math.max(0, r.height - 1) });
  }

  apply(e: InputEvent): void {
    switch (e.t) {
      case 'm': {
        const p = this.at(e.x, e.y);
        const held = ([0, 2, 1, 3, 4] as const).find((b) => this.buttons.has(b)) ?? null;
        this.checkMoves();
        this.backend.move(p.x, p.y, held);
        this.sent = [...this.sent.slice(-7), p];
        return;
      }
      case 'b': {
        const p = this.at(e.x, e.y);
        if (e.d === this.buttons.has(e.b)) return;
        if (e.d) this.buttons.add(e.b);
        else this.buttons.delete(e.b);
        // Before pressing, because the press may close the window.
        if (e.d) this.check(p);
        return this.backend.button(e.b, e.d, p.x, p.y);
      }
      case 'w':
        return this.backend.wheel(e.dx, e.dy, e.s === true);
      case 'z':
        return this.backend.zoom(e.d, this.keys);
      case 'k':
        if (e.d) this.keys.add(e.c); // Key repeats are still passed on.
        else if (!this.keys.delete(e.c)) return;
        if (e.d && performance.now() - this.checkedKeys > 1000) {
          this.checkedKeys = performance.now();
          this.check(null);
        }
        return this.backend.key(e.c, e.d);
      case 'x':
        return this.backend.text(e.s);
      case 'r':
        return this.releaseAll();
    }
  }

  releaseAll(): void {
    for (const c of this.keys) this.backend.key(c, false);
    this.keys.clear();
    for (const b of this.buttons) this.backend.button(b, false, this.pos.x, this.pos.y);
    this.buttons.clear();
  }
}
