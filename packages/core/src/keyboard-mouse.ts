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
  const button = (b: number): 0 | 1 | 2 | null => (b === 0 || b === 1 || b === 2 ? b : null);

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
      if (b !== null) session.button(b, (e.buttons & (b === 1 ? 4 : b === 2 ? 2 : 1)) !== 0, p.x, p.y);
    } else session.move(p.x, p.y);
    buttons = e.buttons;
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
    const k = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1;
    session.wheel(e.deltaX * k, e.deltaY * k);
  });
  on('keydown', (e) => {
    e.preventDefault();
    if (!e.code) return;
    held.add(e.code);
    session.key(e.code, true);
  });
  on('keyup', (e) => {
    e.preventDefault();
    if (!e.code) return;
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
