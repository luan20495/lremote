import type { InputEvent } from '@noidesk/core';

export type Button = 0 | 1 | 2;

/** Lớp mỏng gọi thẳng API của hệ điều hành. Toạ độ theo đơn vị mà API đó dùng. */
export interface Backend {
  /** `held` là nút đang giữ, để macOS phân biệt di chuột và kéo. */
  move(x: number, y: number, held: Button | null): void;
  button(b: Button, down: boolean, x: number, y: number): void;
  wheel(dx: number, dy: number): void;
  key(code: string, down: boolean): void;
  text(s: string): void;
  /** Vị trí con trỏ hiện tại, dùng cho tự kiểm tra. */
  cursor(): { x: number; y: number };
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Nhớ phím và nút đang giữ, để không bao giờ để lại một phím kẹt khi phiên đứt. */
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
    // Điểm cuối cùng là width - 1; vượt qua là sang màn hình bên cạnh.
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
        if (e.d) this.keys.add(e.c); // Lặp phím vẫn được chuyển tiếp.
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
