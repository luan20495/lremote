/** The visible part of the remote screen: zoom, pan and coordinate mapping. Free of DOM access, so it can be unit tested. */
export interface Size { w: number; h: number }

const limit = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export class View {
  box: Size = { w: 1, h: 1 };
  /** Size of the incoming picture. {0,0} means no picture yet. */
  video: Size = { w: 0, h: 0 };
  scale = 1;
  /** Top-left corner of the picture, in px within the stage. */
  x = 0;
  y = 0;

  get fit(): number {
    return this.video.w ? Math.min(this.box.w / this.video.w, this.box.h / this.video.h) : 1;
  }
  get zoom(): number {
    return this.scale / this.fit;
  }
  private get max(): number {
    return Math.max(this.fit * 6, 2);
  }

  setVideo(w: number, h: number): void {
    if (!w || !h || (w === this.video.w && h === this.video.h)) return;
    const old = this.video;
    this.video = { w, h };
    // The remote changed resolution mid-session: keep looking at the same spot. A display with another aspect ratio is fitted again.
    if (old.w && Math.abs(old.w / old.h - w / h) < 0.02) this.scale *= old.w / w;
    else this.scale = this.fit;
    this.clamp();
  }

  /** `keep`: preserve the current text size, for when the on-screen keyboard covers part of the screen. */
  resize(w: number, h: number, keep = false): void {
    const wasFit = this.zoom < 1.01;
    // Keep the centre of the stage in place when the device rotates.
    const cx = (this.box.w / 2 - this.x) / this.scale;
    const cy = (this.box.h / 2 - this.y) / this.scale;
    this.box = { w, h };
    if (wasFit && !keep) this.scale = this.fit;
    else {
      this.scale = Math.max(this.scale, this.fit);
      this.x = w / 2 - cx * this.scale;
      this.y = h / 2 - cy * this.scale;
    }
    this.clamp();
  }

  zoomAt(px: number, py: number, factor: number): void {
    const s = limit(this.scale * factor, this.fit, this.max);
    this.x = px - ((px - this.x) / this.scale) * s;
    this.y = py - ((py - this.y) / this.scale) * s;
    this.scale = s;
    this.clamp();
  }
  reset(): void {
    this.scale = this.fit;
    this.clamp();
  }
  pan(dx: number, dy: number): void {
    this.x += dx;
    this.y += dy;
    this.clamp();
  }

  private clamp(): void {
    const w = this.video.w * this.scale;
    const h = this.video.h * this.scale;
    this.x = w <= this.box.w ? (this.box.w - w) / 2 : limit(this.x, this.box.w - w, 0);
    this.y = h <= this.box.h ? (this.box.h - h) / 2 : limit(this.y, this.box.h - h, 0);
  }

  /** Point in the stage -> 0..1 in the picture, clamped to the edges. */
  toVideo(px: number, py: number): { x: number; y: number } {
    return {
      x: limit((px - this.x) / (this.video.w * this.scale || 1), 0, 1),
      y: limit((py - this.y) / (this.video.h * this.scale || 1), 0, 1),
    };
  }
  toBox(x: number, y: number): { x: number; y: number } {
    return { x: this.x + x * this.video.w * this.scale, y: this.y + y * this.video.h * this.scale };
  }

  /** Pan so that point x, y (0..1) is inside the stage, away from the edges. */
  reveal(x: number, y: number): void {
    const p = this.toBox(x, y);
    const mx = this.box.w * 0.15;
    const my = this.box.h * 0.15;
    this.pan(p.x < mx ? mx - p.x : p.x > this.box.w - mx ? this.box.w - mx - p.x : 0,
      p.y < my ? my - p.y : p.y > this.box.h - my ? this.box.h - my - p.y : 0);
  }
}

/**
 * Pointer height in CSS px. Windows draws it about 2% as tall as the screen, so it follows the zoom, but never
 * gets too small to find on a phone or so big that it hides what it points at. Same rule as in apps/web.
 */
export const arrowHeight = (pictureHeight: number) => Math.max(14, Math.min(20, pictureHeight * 0.02));
