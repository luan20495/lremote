import { GESTURES, type Mode } from '@lremote/core/touch';
import { useRef, useState } from 'react';

/** Outline of the usual arrow pointer. Its tip touches the top-left corner of the box, which sits on the click point. */
export const Arrow = () => (
  <svg viewBox="0 0 12.4 19.4" aria-hidden="true"><path d="M.6.6v15.6l3.7-3.3 2.5 5.9 2.5-1.1-2.5-5.7h5z" fill="#fff" stroke="#101614" strokeWidth="1.2" strokeLinejoin="round" /></svg>
);
/** Floating group in full screen: opens the keyboard and the toolbar. Draggable, so it never blocks a spot the user needs. */
export function FloatingButtons({ onKeyboard, onOpen }: { onKeyboard: (() => void) | null; onOpen: () => void }) {
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const drag = useRef<{ dx: number; dy: number; x: number; y: number } | null>(null);
  const moved = useRef(false);
  const press = (fn: () => void) => () => {
    if (!moved.current) fn();
  };
  return (
    <div className="floating" style={at ? { ...at, right: 'auto', translate: 'none' } : undefined}
      onPointerDown={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        moved.current = false;
        drag.current = { dx: e.clientX - r.left, dy: e.clientY - r.top, x: e.clientX, y: e.clientY };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        const el = e.currentTarget;
        if (!d) return;
        if (!moved.current) {
          if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < 8) return;
          moved.current = true;
          el.setPointerCapture(e.pointerId);
        }
        const box = el.parentElement!.getBoundingClientRect();
        setAt({ left: Math.max(4, Math.min(box.width - el.offsetWidth - 4, e.clientX - d.dx - box.left)), top: Math.max(4, Math.min(box.height - el.offsetHeight - 4, e.clientY - d.dy - box.top)) });
      }}
      onPointerUp={() => (drag.current = null)} onPointerCancel={() => (drag.current = null)}>
      {onKeyboard && (
        <button aria-label="Mở bàn phím" onClick={press(onKeyboard)}>
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><rect x="2" y="5" width="20" height="14" rx="3" /><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 12.5h.01M18 12.5h.01M10 12.5h.01M14 12.5h.01M8.5 16h7" /></svg>
        </button>
      )}
      <button aria-label="Mở thanh công cụ" onClick={press(onOpen)}>
        <svg width="22" height="22" viewBox="0 0 22 22" fill="currentColor" aria-hidden="true"><circle cx="5" cy="11" r="2" /><circle cx="11" cy="11" r="2" /><circle cx="17" cy="11" r="2" /></svg>
      </button>
    </div>
  );
}

export const FullIcon = ({ on }: { on: boolean }) => (
  <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={on ? 'M7 2v5H2M13 2v5h5M7 18v-5H2M13 18v-5h5' : 'M2 7V2h5M18 7V2h-5M2 13v5h5M18 13v5h-5'} />
  </svg>
);

export function Guide({ mode, onMode, onClose }: { mode: Mode; onMode: (m: Mode) => void; onClose: () => void }) {
  return (
    <div className="panel" role="group" aria-label="Cách điều khiển bằng ngón tay">
      <div className="pick">
        <button aria-pressed={mode === 'pointer'} onClick={() => onMode('pointer')}>Chế độ chuột</button>
        <button aria-pressed={mode === 'touch'} onClick={() => onMode('touch')}>Chế độ cảm ứng</button>
      </div>
      <dl className="guide">{GESTURES[mode].map(([a, b]) => <div key={a}><dt>{a}</dt><dd>{b}</dd></div>)}</dl>
      <button className="primary" onClick={onClose}>Bắt đầu</button>
    </div>
  );
}
