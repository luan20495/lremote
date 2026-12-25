import { KEYS, toVideoPoint, type ViewerSession } from '@lremote/core';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react';
import { Keyboard, useRedraw } from '../keyboard/keyboard.js';
import { Presses } from '../keyboard/presses.js';
import { Gestures, type Button, type Mode } from './gestures.js';
import { charToKey, mainKeys, MOD_CODE, modLabel, modOrder, moreKeys, systemFirst, type Mod, type SingleKey } from './keys.js';
import { PAD, TypeBuffer } from './typing.js';
import { View } from './view.js';

/** Preferences kept in this browser. Private mode may forbid writes, in which case only the preference is lost. */
const store = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* ignored */ } },
};
// Preferences were saved under the app's first name until 0.1.4.
for (const k of ['mode', 'guide', 'swap', 'home-hint']) {
  const old = store.get(`noidesk-${k}`);
  if (old !== null && store.get(`lremote-${k}`) === null) store.set(`lremote-${k}`, old);
}

export const savedMode = (tablet: boolean): Mode => (store.get('lremote-mode') as Mode | null) ?? (tablet ? 'touch' : 'pointer');
export const saveMode = (m: Mode) => store.set('lremote-mode', m);
export const guideSeen = () => store.get('lremote-guide') === '1';
export const setGuideSeen = () => store.set('lremote-guide', '1');

export const savedSwap = () => store.get('lremote-swap') !== '0';
export const saveSwap = (on: boolean) => store.set('lremote-swap', on ? '1' : '0');
export const homeHintSeen = () => store.get('lremote-home-hint') === '1';
export const setHomeHintSeen = () => store.set('lremote-home-hint', '1');

/** Outline of the usual arrow pointer. Its tip touches the top-left corner of the box, which sits on the click point. */
export const Arrow = () => (
  <svg viewBox="0 0 12.4 19.4" aria-hidden="true"><path d="M.6.6v15.6l3.7-3.3 2.5 5.9 2.5-1.1-2.5-5.7h5z" fill="#fff" stroke="#101614" strokeWidth="1.2" strokeLinejoin="round" /></svg>
);
/**
 * Pointer height in CSS px. Windows draws it about 2% as tall as the screen, so it follows the zoom, but never
 * gets too small to find on a phone or so big that it hides what it points at.
 */
export const arrowHeight = (pictureHeight: number) => Math.max(14, Math.min(20, pictureHeight * 0.02));

export interface TouchApi {
  openKeyboard(): void;
  /** Fit the picture to the stage. */
  fit(): void;
  tapKeys(codes: string[]): void;
  center(): void;
}

/**
 * Finger control: gestures, zoom, a locally drawn cursor and the on-screen keyboard.
 * Behaves like the mobile app (apps/mobile). An attached mouse or keyboard still goes through attachKeyboardMouse.
 */
export function useTouch({ on, session, mode, mac, size, stage, surface, video, arrow }: {
  on: boolean; session: ViewerSession; mode: Mode; mac: boolean; size: { w: number; h: number };
  stage: RefObject<HTMLDivElement | null>; surface: RefObject<HTMLDivElement | null>; video: RefObject<HTMLVideoElement | null>; arrow: RefObject<HTMLDivElement | null>;
}): { api: TouchApi; typing: boolean; keyboard: ReactNode } {
  /** Our own keyboard, or the phone's with a hidden text field, for dictation, emoji and accents typed on the phone. */
  const [board, setBoard] = useState<'own' | 'phone' | null>(null);
  const typing = board !== null;
  const redraw = useRedraw();
  const [mods, setMods] = useState<ReadonlySet<Mod>>(new Set());
  const field = useRef<HTMLTextAreaElement>(null);
  const [view] = useState(() => new View());
  const [buffer] = useState(() => new TypeBuffer());
  const [cursor] = useState(() => ({ x: 0.5, y: 0.5 }));
  const [down] = useState(() => new Set<string>());
  // The functions below run from DOM events, so they read current values through live instead of the render snapshot.
  const live = useRef({ mode, mods, typing, mac, board });
  live.current = { mode, mods, typing, mac, board };

  const paint = useCallback(() => {
    const v = video.current;
    if (!v) return;
    v.style.width = `${view.video.w}px`;
    v.style.height = `${view.video.h}px`;
    v.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
    const p = view.toBox(cursor.x, cursor.y);
    const a = arrow.current;
    if (!a) return;
    a.style.transform = `translate(${p.x}px, ${p.y}px)`;
    a.style.height = `${arrowHeight(view.video.h * view.scale)}px`;
  }, [view, cursor, video, arrow]);

  // On-screen keys already carry the host's key names, so Cmd and Ctrl are not swapped again.
  const raw = useCallback((fn: () => void) => {
    const swap = session.swapModifiers;
    session.swapModifiers = false;
    fn();
    session.swapModifiers = swap;
  }, [session]);
  const [presses] = useState(() => new Presses((code, down) => raw(() => session.key(code, down)), redraw));
  const held = () => modOrder(live.current.mac).filter((m) => live.current.mods.has(m)).map((m) => MOD_CODE[m]);
  const dropMods = useCallback(() => {
    if (live.current.mods.size) setMods((live.current.mods = new Set()));
  }, []);
  const tapKeys = useCallback((codes: string[]) => {
    const all = [...new Set([...held(), ...codes])];
    raw(() => session.combo(...all));
    dropMods();
  }, [raw, session, dropMods]);

  const gestures = useMemo(() => {
    let modsDown: string[] = [];
    let glow: ReturnType<typeof setTimeout> | undefined;
    const place = (x: number, y: number) => {
      cursor.x = Math.max(0, Math.min(1, x));
      cursor.y = Math.max(0, Math.min(1, y));
    };
    return new Gestures({
      mode: () => live.current.mode,
      moveBy(dx, dy) {
        if (!view.video.w) return;
        place(cursor.x + dx / (view.video.w * view.scale), cursor.y + dy / (view.video.h * view.scale));
        view.reveal(cursor.x, cursor.y);
        session.move(cursor.x, cursor.y);
        paint();
      },
      moveTo(px, py) {
        const p = view.toVideo(px, py);
        place(p.x, p.y);
        session.move(cursor.x, cursor.y);
        paint();
      },
      press(b: Button) {
        modsDown = [...held(), ...presses.forClick()];
        raw(() => {
          for (const c of modsDown) session.key(c, true);
          session.button(b, true, cursor.x, cursor.y);
        });
        clearTimeout(glow);
        arrow.current?.classList.add('down');
      },
      release(b: Button) {
        raw(() => {
          session.button(b, false, cursor.x, cursor.y);
          for (const c of modsDown.splice(0).reverse()) session.key(c, false);
        });
        // A tap presses and releases at once, so keep the colour long enough to be seen.
        glow = setTimeout(() => arrow.current?.classList.remove('down'), 120);
        dropMods();
        presses.dropOnce();
      },
      scroll(dx, dy) {
        // Content follows the finger: swiping up scrolls down. The smaller the picture, the further it scrolls.
        const k = Math.max(1, Math.min(3, 1 / view.scale));
        session.wheel(-dx * k, -dy * k);
      },
      zoom(x, y, f) {
        view.zoomAt(x, y, f);
        paint();
      },
      pan(dx, dy) {
        view.pan(dx, dy);
        paint();
      },
      held: () => void navigator.vibrate?.(15),
    });
  }, [session, view, cursor, paint, raw, dropMods, arrow, presses]);

  useEffect(() => {
    if (!on) return;
    const el = surface.current!;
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
      gestures.down(...at(e));
    });
    finger('pointermove', (e) => gestures.move(...at(e)));
    finger('pointerup', (e) => gestures.up(e.pointerId));
    finger('pointercancel', () => gestures.cancel());
    // Touching the picture must not dismiss the on-screen keyboard, and iOS must not scroll or zoom the page or open a menu.
    el.addEventListener('mousedown', (e) => e.preventDefault(), opts);
    el.addEventListener('touchstart', (e) => e.preventDefault(), opts);
    const root = el.closest('.session')!;
    root.addEventListener('gesturestart', (e) => e.preventDefault(), opts);
    // The local cursor follows a real mouse attached to an iPad.
    el.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') return;
      const p = toVideoPoint(video.current!, e.clientX, e.clientY);
      if (!p) return;
      Object.assign(cursor, p);
      paint();
    }, opts);
    const onHide = () => {
      if (!document.hidden) return;
      gestures.cancel();
      field.current?.blur();
    };
    document.addEventListener('visibilitychange', onHide, opts);
    return () => {
      abort.abort();
      gestures.cancel();
    };
  }, [on, gestures, cursor, paint, surface, video]);

  useLayoutEffect(() => {
    if (!on) return;
    const el = stage.current!;
    const fit = () => {
      const keyboard = live.current.typing;
      view.resize(el.clientWidth, el.clientHeight, keyboard);
      if (keyboard) view.reveal(cursor.x, cursor.y);
      paint();
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [on, view, cursor, paint, stage]);

  useLayoutEffect(() => {
    if (!on) return;
    view.setVideo(size.w, size.h);
    paint();
  }, [on, size, view, paint]);

  // The cursor may have been mounted in this very render.
  useLayoutEffect(() => {
    if (on) paint();
  });

  // --- On-screen keyboard ---
  const wasFit = useRef(true);
  const refill = () => {
    const f = field.current;
    if (!f) return;
    f.value = buffer.reset();
    f.setSelectionRange(PAD.length, PAD.length);
  };
  const sendText = (text: string) => {
    const [first, ...more] = Array.from(text);
    if (live.current.mods.size && first !== undefined && !more.length) {
      const k = charToKey(first);
      if (k) return tapKeys(k.shift ? ['ShiftLeft', k.code] : [k.code]);
    }
    session.text(text);
  };
  const onInput = (composing: boolean) => {
    const f = field.current!;
    const armed = live.current.mods.size > 0;
    for (const t of buffer.input(f.value)) {
      if ('text' in t) sendText(t.text);
      else for (let i = 0; i < t.times; i++) tapKeys([t.key]);
    }
    if (armed || (!composing && buffer.shouldReset(f.value))) refill();
  };
  // Physical keys while the input is open: text goes through onInput so input methods keep working; function keys and combinations go straight through.
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.nativeEvent.isComposing || !e.code || !Object.hasOwn(KEYS, e.code)) return;
    const special = /^(Arrow|F\d|Escape|Tab|Home|End|Page|Delete|Insert)/.test(e.code);
    const modifier = /^(Control|Alt|Meta)/.test(e.code);
    if (!special && !modifier && !e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    down.add(e.code);
    session.key(e.code, true);
  };
  const onKeyUp = (e: ReactKeyboardEvent) => {
    if (!down.delete(e.code)) return;
    session.key(e.code, false);
    if (/^Meta/.test(e.code)) {
      for (const c of down) session.key(c, false);
      down.clear();
    }
  };

  const show = (next: 'own' | 'phone' | null) => {
    const was = live.current.board;
    if (was === next) return;
    if (!was) wasFit.current = view.zoom < 1.01;
    live.current.board = next;
    live.current.typing = next !== null;
    setBoard(next);
    if (next) return;
    // If the picture fitted the stage before the keyboard opened, fit it again after the keyboard closes.
    if (wasFit.current) view.reset();
    paint();
  };
  const openPhoneKeyboard = () => {
    refill();
    // iOS opens the keyboard only when focus() runs inside the user's tap.
    field.current?.focus({ preventScroll: true });
  };

  // The other machine lets go of every key when the connection breaks, so nothing here may still look held.
  useEffect(() => session.on('state', ({ state }) => state !== 'connected' && presses.reset()), [session, presses]);

  const api = useMemo<TouchApi>(() => ({
    openKeyboard: () => show('own'),
    fit() {
      view.reset();
      paint();
    },
    tapKeys,
    center() {
      Object.assign(cursor, view.toVideo(view.box.w / 2, view.box.h / 2));
      session.move(cursor.x, cursor.y);
      paint();
    },
  }), [session, view, cursor, paint, tapKeys]);

  const single = (k: SingleKey) => <button key={k.code} aria-label={k.name ?? k.label} onClick={() => tapKeys([k.code])}>{k.label}</button>;
  const keyboard = on && (
    <>
      <textarea ref={field} className="ghost" tabIndex={-1} aria-label="Gõ sang máy kia" autoCapitalize="off" autoComplete="off" autoCorrect="off" spellCheck={false}
        onInput={(e) => onInput((e.nativeEvent as InputEvent).isComposing)}
        onCompositionEnd={() => setTimeout(() => field.current && buffer.shouldReset(field.current.value) && refill())}
        onKeyDown={onKeyDown} onKeyUp={onKeyUp}
        onFocus={() => show('phone')}
        onBlur={() => {
          down.clear();
          dropMods();
          session.releaseAll();
          if (live.current.board === 'phone') show(null);
        }} />
      {board === 'own' && <Keyboard mac={mac} presses={presses} onPhone={openPhoneKeyboard} onHide={() => show(null)} />}
      {board === 'phone' && (
        // Block mousedown so that touching the key row does not blur the input.
        <div className="keys" role="toolbar" aria-label="Phím bổ trợ" onMouseDown={(e) => e.preventDefault()}>
          <button className="hide" onClick={() => field.current?.blur()}>Cất</button>
          <button className="hide" aria-label="Dùng bàn phím máy tính" onClick={() => {
            show('own');
            field.current?.blur();
          }}>Phím {mac ? 'Mac' : 'PC'}</button>
          {/* One row that scrolls sideways: the on-screen keyboard already takes half the height. */}
          <div className="row">
            {modOrder(mac).map((m) => (
              <button key={m} aria-pressed={mods.has(m)} onClick={() => {
                const next = new Set(live.current.mods);
                if (!next.delete(m)) next.add(m);
                setMods((live.current.mods = next));
              }}>{modLabel(m, mac)}</button>
            ))}
            {mainKeys.map(single)}
            {systemFirst(mac).map((k) => <button key={k.label} title={k.hint} onClick={() => tapKeys(k.codes)}>{k.label}</button>)}
            {moreKeys(mac).map(single)}
          </div>
        </div>
      )}
    </>
  );
  return { api, typing, keyboard };
}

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

const GUIDE: Record<Mode, [string, string][]> = {
  pointer: [['Vuốt một ngón', 'đưa con trỏ'], ['Chạm', 'bấm chuột trái'], ['Chạm hai ngón', 'bấm chuột phải'], ['Giữ rồi vuốt', 'kéo, chọn chữ'], ['Vuốt hai ngón', 'cuộn'], ['Chụm hoặc mở hai ngón', 'thu, phóng'], ['Vuốt ba ngón', 'dời hình khi đang phóng']],
  touch: [['Chạm', 'bấm chuột trái tại đó'], ['Giữ', 'bấm chuột phải'], ['Vuốt một ngón', 'kéo, chọn chữ'], ['Vuốt hai ngón', 'cuộn'], ['Chụm hoặc mở hai ngón', 'thu, phóng'], ['Vuốt ba ngón', 'dời hình khi đang phóng']],
};
export function Guide({ mode, onMode, onClose }: { mode: Mode; onMode: (m: Mode) => void; onClose: () => void }) {
  return (
    <div className="panel" role="group" aria-label="Cách điều khiển bằng ngón tay">
      <div className="pick">
        <button aria-pressed={mode === 'pointer'} onClick={() => onMode('pointer')}>Chế độ chuột</button>
        <button aria-pressed={mode === 'touch'} onClick={() => onMode('touch')}>Chế độ cảm ứng</button>
      </div>
      <dl className="guide">{GUIDE[mode].map(([a, b]) => <div key={a}><dt>{a}</dt><dd>{b}</dd></div>)}</dl>
      <button className="primary" onClick={onClose}>Bắt đầu</button>
    </div>
  );
}
