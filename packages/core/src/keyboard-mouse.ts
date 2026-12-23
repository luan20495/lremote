import type { ViewerSession } from './viewer.js';

/** Toạ độ 0..1 trên hình, đã trừ viền đen khi object-fit là contain. Ngoài hình trả về null. */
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
 * Nối chuột và bàn phím vật lý vào phiên. Cảm ứng không xử lý ở đây (pointerType 'touch' được bỏ qua).
 * `surface` phải nhận được tiêu điểm (tabindex="0"). Trả về hàm gỡ.
 */
export function attachKeyboardMouse(surface: HTMLElement, video: HTMLVideoElement, session: ViewerSession): () => void {
  const abort = new AbortController();
  const on = <K extends keyof HTMLElementEventMap>(t: K, fn: (e: HTMLElementEventMap[K]) => void) =>
    surface.addEventListener(t, (e) => {
      // Khi phiên không chạy thì để nguyên sự kiện cho nút bấm và phím tắt của giao diện.
      if (session.state === 'connected' || session.state === 'unstable') fn(e);
    }, { signal: abort.signal, passive: false });
  const isMac = /Mac/.test(navigator.platform);
  const held = new Set<string>();
  const button = (b: number): 0 | 1 | 2 | null => (b === 0 || b === 1 || b === 2 ? b : null);

  // pointerdown/up chỉ báo nút đầu và nút cuối; các nút giữa chừng đến qua pointermove.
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
    // macOS không gửi keyup của các phím khác khi đang giữ Cmd, nên nhả chúng cùng lúc.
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
