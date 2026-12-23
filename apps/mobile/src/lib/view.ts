/** Phần nhìn thấy của màn hình máy kia: phóng to, kéo và đổi toạ độ. Không đụng DOM nên kiểm thử được. */
export interface Size { w: number; h: number }

const limit = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export class View {
  box: Size = { w: 1, h: 1 };
  /** Cỡ khung hình đang nhận. {0,0} là chưa có hình. */
  video: Size = { w: 0, h: 0 };
  scale = 1;
  /** Góc trên trái của hình, tính theo px trong khung. */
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
    // Máy kia đổi độ nét giữa chừng: giữ nguyên chỗ đang nhìn. Đổi sang màn hình khác tỉ lệ thì vừa khung lại.
    if (old.w && Math.abs(old.w / old.h - w / h) < 0.02) this.scale *= old.w / w;
    else this.scale = this.fit;
    this.clamp();
  }

  /** `keep`: giữ cỡ chữ đang thấy, dùng khi bàn phím ảo che bớt màn hình. */
  resize(w: number, h: number, keep = false): void {
    const wasFit = this.zoom < 1.01;
    // Giữ điểm giữa khung ở nguyên chỗ khi xoay máy.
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

  /** Điểm trên khung -> 0..1 trên hình, kẹp vào mép. */
  toVideo(px: number, py: number): { x: number; y: number } {
    return {
      x: limit((px - this.x) / (this.video.w * this.scale || 1), 0, 1),
      y: limit((py - this.y) / (this.video.h * this.scale || 1), 0, 1),
    };
  }
  toBox(x: number, y: number): { x: number; y: number } {
    return { x: this.x + x * this.video.w * this.scale, y: this.y + y * this.video.h * this.scale };
  }

  /** Kéo hình để điểm x, y (0..1) nằm trong khung, cách mép một khoảng. */
  reveal(x: number, y: number): void {
    const p = this.toBox(x, y);
    const mx = this.box.w * 0.15;
    const my = this.box.h * 0.15;
    this.pan(p.x < mx ? mx - p.x : p.x > this.box.w - mx ? this.box.w - mx - p.x : 0,
      p.y < my ? my - p.y : p.y > this.box.h - my ? this.box.h - my - p.y : 0);
  }
}
