import type { InputEvent } from '@lremote/core';

export type Button = 0 | 1 | 2;

/** Thin layer over the operating system's API. Coordinates use whatever unit that API uses. */
export interface Backend {
  /** `held` is the button being held, so macOS can tell a move from a drag. */
  move(x: number, y: number, held: Button | null): void;
  button(b: Button, down: boolean, x: number, y: number): void;
  wheel(dx: number, dy: number): void;
  key(code: string, down: boolean): void;
  text(s: string): void;
  /** Current pointer position, for the self-test. */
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

  /** `onRefused` reports when input starts or stops landing on a window that ignores it. */
  constructor(private readonly backend: Backend, private readonly onRefused?: (refused: boolean) => void) {}

  private check(at: { x: number; y: number } | null): void {
    if (!this.onRefused || !this.backend.refuses) return;
    const now = this.backend.refuses(at);
    if (now !== this.refused) this.onRefused((this.refused = now));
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
        const held = this.buttons.has(0) ? 0 : this.buttons.has(2) ? 2 : this.buttons.has(1) ? 1 : null;
        return this.backend.move(p.x, p.y, held);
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
        return this.backend.wheel(e.dx, e.dy);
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
