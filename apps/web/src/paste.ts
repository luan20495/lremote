import type { ViewerSession } from '@noidesk/core';
import { viewerIsMac } from './env.js';

/**
 * Ctrl+V (Cmd+V on Mac): send the local clipboard first, then press paste on the host.
 * Uses the browser's `paste` event, so no clipboard-read permission is needed. Attached to the parent
 * in the capture phase, so it runs before attachKeyboardMouse. Returns a detach function.
 */
export function attachPaste(parent: HTMLElement, session: ViewerSession, enabled: () => boolean): () => void {
  const abort = new AbortController();
  const opts = { capture: true, signal: abort.signal };
  let waiting: ReturnType<typeof setTimeout> | null = null;
  let modifier: string | null = null;
  let swallowed = false;

  const press = () => {
    // The user may have released Ctrl while the clipboard was in transit.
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
    e.stopPropagation(); // No preventDefault, so the browser still fires the paste event.
    if (e.repeat || waiting) return;
    // If the browser fires no paste event (empty clipboard), still press paste on the host.
    waiting = setTimeout(() => {
      waiting = null;
      press();
    }, 200);
  }, opts);
  parent.addEventListener('keyup', (e) => {
    if (e.code === modifier) modifier = null;
    // The V keydown was withheld, so withhold its keyup too; press() sends both.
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
    // These are two separate data channels, so give the host time to write its clipboard.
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
