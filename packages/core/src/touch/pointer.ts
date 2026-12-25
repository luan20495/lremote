import { toVideoPoint } from '../keyboard-mouse.js';
import type { ViewerSession } from '../viewer.js';
import { Gestures, type Button, type Mode } from './gestures.js';
import { arrowHeight, View } from './view.js';

/** On-screen keys already carry the other machine's key names, so Cmd and Ctrl must not be swapped again. */
export function asNamed(session: ViewerSession, fn: (s: ViewerSession) => void): void {
  const swap = session.swapModifiers;
  session.swapModifiers = false;
  fn(session);
  session.swapModifiers = swap;
}

/** What an app lends to the pointer. Functions, because these change while the page lives. */
export interface PointerParts {
  session(): ViewerSession;
  mode(): Mode;
  video(): HTMLVideoElement | null;
  /** The pointer drawn here; it gets the class `down` while a button is pressed. */
  arrow(): HTMLElement | null;
  /** Keys to hold down during the click that starts now. */
  heldKeys(): string[];
  /** The click is over, so keys meant for one use can go. */
  clicked(): void;
  buzz(): void;
}

/** Turns fingers on the picture into mouse actions, and keeps the picture and the drawn pointer in place. */
export class TouchPointer {
  readonly view = new View();
  /** Within 0..1 of the display. */
  readonly cursor = { x: 0.5, y: 0.5 };
  private readonly gestures: Gestures;
  private keysDown: string[] = [];
  private glow?: ReturnType<typeof setTimeout>;

  constructor(private readonly parts: PointerParts) {
    const { view, cursor } = this;
    this.gestures = new Gestures({
      mode: () => parts.mode(),
      moveBy: (dx, dy) => {
        if (!view.video.w) return;
        this.place(cursor.x + dx / (view.video.w * view.scale), cursor.y + dy / (view.video.h * view.scale));
        view.reveal(cursor.x, cursor.y);
        this.send();
      },
      moveTo: (px, py) => {
        const p = view.toVideo(px, py);
        this.place(p.x, p.y);
        this.send();
      },
      press: (b) => this.press(b),
      release: (b) => this.release(b),
      scroll: (dx, dy) => {
        // Content follows the finger: swiping up scrolls down. The smaller the picture, the further it scrolls.
        const k = Math.max(1, Math.min(3, 1 / view.scale));
        parts.session().wheel(-dx * k, -dy * k);
      },
      zoom: (x, y, f) => {
        view.zoomAt(x, y, f);
        this.paint();
      },
      pan: (dx, dy) => {
        view.pan(dx, dy);
        this.paint();
      },
      held: () => parts.buzz(),
    });
  }

  paint(): void {
    const { view, cursor } = this;
    const v = this.parts.video();
    if (!v) return;
    v.style.width = `${view.video.w}px`;
    v.style.height = `${view.video.h}px`;
    v.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
    const p = view.toBox(cursor.x, cursor.y);
    const a = this.parts.arrow();
    if (!a) return;
    a.style.transform = `translate(${p.x}px, ${p.y}px)`;
    a.style.height = `${arrowHeight(view.video.h * view.scale)}px`;
  }

  /** The room for the picture changed. With a keyboard open the picture keeps its zoom and the pointer stays in sight. */
  resize(width: number, height: number, typing: boolean): void {
    this.view.resize(width, height, typing);
    if (typing) this.view.reveal(this.cursor.x, this.cursor.y);
    this.paint();
  }
  setVideo(width: number, height: number): void {
    this.view.setVideo(width, height);
    this.paint();
  }
  /** Shows the whole picture. */
  fit(): void {
    this.view.reset();
    this.paint();
  }
  /** Brings the pointer to the middle of what is visible. */
  center(): void {
    const { view } = this;
    Object.assign(this.cursor, view.toVideo(view.box.w / 2, view.box.h / 2));
    this.paint();
  }
  /** Lets go of whatever the fingers hold. */
  cancel(): void {
    this.gestures.cancel();
  }

  /** Listens on the element that holds the picture. Returns a function that stops listening. */
  attach(el: HTMLElement): () => void {
    const abort = new AbortController();
    const opts = { signal: abort.signal, passive: false };
    const at = (e: PointerEvent): [number, number, number] => {
      const r = el.getBoundingClientRect();
      return [e.pointerId, e.clientX - r.left, e.clientY - r.top];
    };
    const finger = (t: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel', fn: (e: PointerEvent) => void) =>
      el.addEventListener(t, (e) => {
        if (e.pointerType !== 'touch') return;
        e.preventDefault();
        fn(e);
      }, opts);
    finger('pointerdown', (e) => {
      el.setPointerCapture(e.pointerId);
      this.gestures.down(...at(e));
    });
    finger('pointermove', (e) => this.gestures.move(...at(e)));
    finger('pointerup', (e) => this.gestures.up(e.pointerId));
    finger('pointercancel', () => this.gestures.cancel());
    // Touching the picture must not dismiss the on-screen keyboard, and iOS must not scroll or zoom the page or open a menu.
    el.addEventListener('mousedown', (e) => e.preventDefault(), opts);
    el.addEventListener('touchstart', (e) => e.preventDefault(), opts);
    // The drawn pointer follows a real mouse attached to an iPad.
    el.addEventListener('pointermove', (e) => {
      const v = this.parts.video();
      if (e.pointerType === 'touch' || !v) return;
      const p = toVideoPoint(v, e.clientX, e.clientY);
      if (!p) return;
      Object.assign(this.cursor, p);
      this.paint();
    }, opts);
    return () => {
      abort.abort();
      this.gestures.cancel();
    };
  }

  private place(x: number, y: number): void {
    this.cursor.x = Math.max(0, Math.min(1, x));
    this.cursor.y = Math.max(0, Math.min(1, y));
  }
  private send(): void {
    this.parts.session().move(this.cursor.x, this.cursor.y);
    this.paint();
  }
  private press(b: Button): void {
    this.keysDown = this.parts.heldKeys();
    asNamed(this.parts.session(), (s) => {
      for (const c of this.keysDown) s.key(c, true);
      s.button(b, true, this.cursor.x, this.cursor.y);
    });
    clearTimeout(this.glow);
    this.parts.arrow()?.classList.add('down');
  }
  private release(b: Button): void {
    asNamed(this.parts.session(), (s) => {
      s.button(b, false, this.cursor.x, this.cursor.y);
      for (const c of this.keysDown.splice(0).reverse()) s.key(c, false);
    });
    // A tap presses and releases at once, so keep the colour long enough to be seen.
    clearTimeout(this.glow);
    this.glow = setTimeout(() => this.parts.arrow()?.classList.remove('down'), 120);
    this.parts.clicked();
  }
}
