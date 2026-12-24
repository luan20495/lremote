import type { MouseButton } from '@lremote/protocol';
import type { ViewerSession } from './viewer.js';

/** 0..1 coordinates on the picture, without the black bars of object-fit: contain. Null outside the picture. */
export function toVideoPoint(video: HTMLVideoElement, clientX: number, clientY: number, clampOutside = false): { x: number; y: number } | null {
  const r = video.getBoundingClientRect();
  if (!video.videoWidth || !r.width) return null;
  const scale = Math.min(r.width / video.videoWidth, r.height / video.videoHeight);
  const w = video.videoWidth * scale;
  const h = video.videoHeight * scale;
  const x = (clientX - r.left - (r.width - w) / 2) / w;
  const y = (clientY - r.top - (r.height - h) / 2) / h;
  if (x >= 0 && x <= 1 && y >= 0 && y <= 1) return { x, y };
  return clampOutside ? { x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)) } : null;
}

/**
 * A wheel that turns in steps, in steps of 100; or exact pixels from a trackpad or a free-spinning wheel. The number of
 * pixels per step depends on zoom and display scaling, while wheelDelta is always 120 per step, so go by that.
 */
export function readWheel(e: Pick<WheelEvent, 'deltaX' | 'deltaY' | 'deltaMode'> & { wheelDeltaX?: number; wheelDeltaY?: number }): { dx: number; dy: number; steps: boolean } {
  const [wx, wy] = [e.wheelDeltaX ?? 0, e.wheelDeltaY ?? 0];
  const whole = (w: number, d: number) => w % 120 === 0 && (w !== 0 || d === 0);
  // Trackpads report exactly -3 per pixel, which can also land on a multiple of 120.
  const trackpad = e.deltaMode === 0 && wx === -3 * e.deltaX && wy === -3 * e.deltaY;
  if ((wx || wy) && !trackpad && whole(wx, e.deltaX) && whole(wy, e.deltaY)) return { dx: 0 - (wx / 120) * 100, dy: 0 - (wy / 120) * 100, steps: true };
  const k = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1;
  return { dx: e.deltaX * k, dy: e.deltaY * k, steps: false };
}

/** Keys that input methods such as UniKey inject without a physical position. */
const BY_NAME: Record<string, string> = { Backspace: 'Backspace', Delete: 'Delete', Enter: 'Enter', Tab: 'Tab', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight', Home: 'Home', End: 'End' };

/**
 * Connects the physical mouse and keyboard to a session. Touch is not handled here (pointerType 'touch' is ignored).
 * `surface` must be focusable (tabindex="0"). Returns a function that detaches everything.
 */
export function attachKeyboardMouse(surface: HTMLElement, video: HTMLVideoElement, session: ViewerSession): () => void {
  const abort = new AbortController();
  const on = <K extends keyof HTMLElementEventMap>(t: K, fn: (e: HTMLElementEventMap[K]) => void) =>
    surface.addEventListener(t, (e) => {
      // While no session is running, leave events to the buttons and shortcuts of the interface.
      if (session.state === 'connected' || session.state === 'unstable') fn(e);
    }, { signal: abort.signal, passive: false });
  const isMac = /Mac/.test(navigator.platform);
  const held = new Set<string>();
  const button = (b: number): MouseButton | null => (b >= 0 && b <= 4 ? (b as MouseButton) : null);
  /** Which bit of PointerEvent.buttons belongs to each button. */
  const BIT = [1, 4, 2, 8, 16];
  // pointermove waits for the next frame, at most 60 times a second on most displays. The raw event does not.
  const raw = 'onpointerrawupdate' in surface;

  // pointerdown/up only report the first and the last button; the ones in between arrive through pointermove.
  let buttons = 0;
  on('pointerdown', (e) => {
    if (e.pointerType === 'touch') return;
    surface.focus();
    const p = toVideoPoint(video, e.clientX, e.clientY);
    const b = button(e.button);
    if (!p || b === null) return;
    e.preventDefault();
    surface.setPointerCapture(e.pointerId);
    buttons = e.buttons;
    session.button(b, true, p.x, p.y);
  });
  on('pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    const p = toVideoPoint(video, e.clientX, e.clientY, e.buttons !== 0);
    if (!p) return;
    if (e.button >= 0 && e.buttons !== buttons) {
      const b = button(e.button);
      if (b !== null) session.button(b, (e.buttons & BIT[b]!) !== 0, p.x, p.y);
    } else if (!raw) session.move(p.x, p.y);
    buttons = e.buttons;
  });
  if (raw) on('pointerrawupdate' as 'pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    const p = toVideoPoint(video, e.clientX, e.clientY, e.buttons !== 0);
    if (p) session.move(p.x, p.y);
  });
  on('pointerup', (e) => {
    if (e.pointerType === 'touch') return;
    const p = toVideoPoint(video, e.clientX, e.clientY, true);
    const b = button(e.button);
    buttons = 0;
    if (p && b !== null) session.button(b, false, p.x, p.y);
  });
  on('contextmenu', (e) => e.preventDefault());
  on('wheel', (e) => {
    e.preventDefault();
    // Browsers report a pinch on a trackpad as a wheel event with ctrlKey, though nobody holds the key.
    if (e.ctrlKey && !held.has('ControlLeft') && !held.has('ControlRight')) return session.pinch(e.deltaY);
    const w = readWheel(e);
    session.wheel(w.dx, w.dy, w.steps);
  });
  on('keydown', (e) => {
    e.preventDefault();
    if (!e.code || e.code === 'Unidentified') {
      // An input method on this machine typed a finished character, such as ư, or corrected one.
      const code = BY_NAME[e.key];
      if (code) session.combo(code);
      else if ([...e.key].length === 1) session.text(e.key);
      return;
    }
    // On a Mac this key reports down when it turns on and up when it turns off. Other systems expect a full press each time.
    if (isMac && e.code === 'CapsLock') return session.combo('CapsLock');
    held.add(e.code);
    session.key(e.code, true);
  });
  on('keyup', (e) => {
    e.preventDefault();
    if (!e.code || e.code === 'Unidentified') return;
    if (isMac && e.code === 'CapsLock') return session.combo('CapsLock');
    held.delete(e.code);
    session.key(e.code, false);
    // macOS sends no keyup for other keys while Cmd is held, so release them together.
    if (isMac && (e.code === 'MetaLeft' || e.code === 'MetaRight')) {
      for (const c of held) session.key(c, false);
      held.clear();
    }
  });
  on('blur', () => {
    held.clear();
    session.releaseAll();
  });
  return () => abort.abort();
}
