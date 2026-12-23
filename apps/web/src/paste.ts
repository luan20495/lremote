import type { ViewerSession } from '@noidesk/core';
import { viewerIsMac } from './env.js';

/**
 * Ctrl+V (Cmd+V trên Mac): đưa clipboard của máy này sang trước rồi mới bấm dán ở máy kia.
 * Dùng sự kiện `paste` của trình duyệt nên không phải xin quyền đọc clipboard. Gắn ở phần tử cha,
 * pha capture, để chạy trước attachKeyboardMouse. Trả về hàm gỡ.
 */
export function attachPaste(parent: HTMLElement, session: ViewerSession, enabled: () => boolean): () => void {
  const abort = new AbortController();
  const opts = { capture: true, signal: abort.signal };
  let waiting: ReturnType<typeof setTimeout> | null = null;
  let modifier: string | null = null;
  let swallowed = false;

  const press = () => {
    // Người dùng có thể đã thả Ctrl trong lúc chờ clipboard sang tới nơi.
    const again = modifier === null ? (viewerIsMac ? 'MetaLeft' : 'ControlLeft') : null;
    if (again) session.key(again, true);
    session.key('KeyV', true);
    session.key('KeyV', false);
    if (again) session.key(again, false);
  };

  parent.addEventListener('keydown', (e) => {
    if (/^(Meta|Control)/.test(e.code)) modifier = e.code;
    const chord = viewerIsMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    if (e.code !== 'KeyV' || !chord || e.altKey || e.shiftKey || !enabled()) return;
    swallowed = true;
    e.stopPropagation(); // Không preventDefault, để trình duyệt còn phát sự kiện paste.
    if (e.repeat || waiting) return;
    // Trình duyệt không phát paste (clipboard trống) thì vẫn bấm dán ở máy kia.
    waiting = setTimeout(() => {
      waiting = null;
      press();
    }, 200);
  }, opts);
  parent.addEventListener('keyup', (e) => {
    if (e.code === modifier) modifier = null;
    // Lần nhấn V đã bị giữ lại thì lần nhả cũng vậy; press() gửi đủ cả hai.
    if (e.code === 'KeyV' && swallowed) {
      swallowed = false;
      e.preventDefault();
      e.stopPropagation();
    }
  }, opts);
  parent.addEventListener('blur', () => {
    modifier = null;
    swallowed = false;
  }, opts);
  parent.addEventListener('paste', (e) => {
    e.preventDefault();
    if (!waiting) return;
    clearTimeout(waiting);
    const text = e.clipboardData?.getData('text/plain') ?? '';
    if (text) session.sendClipboard(text);
    // Hai kênh dữ liệu khác nhau, nên chừa thời gian cho máy kia ghi clipboard xong.
    waiting = setTimeout(() => {
      waiting = null;
      press();
    }, text ? 120 : 0);
  }, opts);
  return () => {
    if (waiting) clearTimeout(waiting);
    abort.abort();
  };
}
