import type { InputEvent } from '@noidesk/core';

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

  constructor(private readonly backend: Backend) {}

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
        return this.backend.button(e.b, e.d, p.x, p.y);
      }
      case 'w':
        return this.backend.wheel(e.dx, e.dy);
      case 'k':
        if (e.d) this.keys.add(e.c); // Key repeats are still passed on.
        else if (!this.keys.delete(e.c)) return;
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
