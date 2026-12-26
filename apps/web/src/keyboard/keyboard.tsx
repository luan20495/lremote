import { useEffect, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import { systemFirst } from '../touch/shortcuts.js';
import { compact, full, withFn, type Key, type Page } from './layouts.js';
import type { Presses } from './presses.js';

/** Narrower than this, the compact pages replace the full keyboard. */
const FULL_FROM = 600;
/** A tap that lands between keys, or beside a short row, counts for the nearest key this close. */
const NEAR = 28;

const ICONS: Record<NonNullable<Key['icon']>, ReactNode> = {
  phone: <><rect x="7" y="2.5" width="10" height="19" rx="2.5" /><path d="M10 14.5h4M10 17.5h4M11 5.5h2" /></>,
  hide: <><rect x="2.5" y="3.5" width="19" height="11.5" rx="2.5" /><path d="M6 7.5h.01M10 7.5h.01M14 7.5h.01M18 7.5h.01M8.5 11.5h7M9 18.5l3 2.5 3-2.5" /></>,
  shortcuts: <path d="M13 2.5 5 13.5h6l-1 8 8-11h-6z" />,
};

/**
 * Our own keyboard. It focuses no text field, so neither the phone's keyboard nor the browser's strip of passwords and
 * cards opens above it. Keys act when the finger lands, not when it leaves.
 */
export function Keyboard({ mac, presses, onPhone, onHide }: { mac: boolean; presses: Presses; onPhone: () => void; onHide: () => void }) {
  const [page, setPage] = useState<Page>('main');
  const [fn, setFn] = useState(false);
  const [small, setSmall] = useState(() => innerWidth < FULL_FROM);
  const box = useRef<HTMLDivElement>(null);
  const redraw = useReducer((n: number) => n + 1, 0)[1];
  // Only the keyboard, not the whole session around it: this happens with every capital letter.
  useEffect(() => {
    presses.changed = redraw;
    return () => void (presses.changed = () => undefined);
  }, [presses, redraw]);

  useEffect(() => {
    const measure = () => setSmall(innerWidth < FULL_FROM);
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);
  // Turning the phone swaps the keys under the fingers, so the ones being pressed would never be released.
  useLayoutEffect(() => {
    setPage('main');
    return () => presses.reset();
  }, [small, presses]);

  const shown = page === 'shortcuts' ? page : small ? page : 'main';
  const rows = shown === 'shortcuts' ? [] : small ? compact(shown, mac) : full(mac).map((r) => (fn ? r.map(withFn) : r));
  const keys = new Map<string, Key>();
  rows.forEach((r, y) => r.forEach((k, x) => keys.set(`${y}.${x}`, k)));

  const down = (id: number, k: Key) => {
    if (k.mod) presses.holdMod(id, k.mod);
    else if (k.code) presses.press(id, { code: k.code, ...(k.shift ? { shift: true } : {}) });
    else if (k.act === 'caps') presses.toggleCaps();
    else if (k.act === 'fn') setFn(!fn);
  };
  // Not on the way down: that would put another key under the finger, and the browser's click would press it.
  const turn = (k: Key) => k.page && setPage(k.page);
  const tools = { phone: onPhone, hide: onHide };
  // The listeners below are attached once, so they read the current keys through this ref.
  const live = useRef({ keys, down, turn });
  live.current = { keys, down, turn };

  useEffect(() => {
    const el = box.current!;
    const abort = new AbortController();
    const opts = { signal: abort.signal, passive: false };
    const pressed = new Map<number, HTMLElement>();
    let lastPointer = -1e9;
    const find = (e: PointerEvent): HTMLElement | null => {
      const hit = (e.target as Element).closest<HTMLElement>('button');
      if (hit) return hit;
      let best: HTMLElement | null = null;
      let near = NEAR;
      for (const b of el.querySelectorAll<HTMLElement>('[data-k]')) {
        const r = b.getBoundingClientRect();
        const d = Math.hypot(Math.max(r.left - e.clientX, 0, e.clientX - r.right), Math.max(r.top - e.clientY, 0, e.clientY - r.bottom));
        if (d < near) [near, best] = [d, b];
      }
      return best;
    };
    el.addEventListener('pointerdown', (e) => {
      lastPointer = performance.now();
      const b = find(e);
      const k = b?.dataset['k'] === undefined ? undefined : live.current.keys.get(b.dataset['k']);
      if (!b || !k || e.button !== 0) return;
      b.dataset['down'] = '';
      pressed.set(e.pointerId, b);
      live.current.down(e.pointerId, k);
    }, opts);
    const up = (e: PointerEvent, tap: boolean) => {
      const b = pressed.get(e.pointerId);
      if (!b) return;
      lastPointer = performance.now();
      pressed.delete(e.pointerId);
      delete b.dataset['down'];
      if (!tap) return presses.lift(e.pointerId);
      presses.release(e.pointerId);
      const k = live.current.keys.get(b.dataset['k']!);
      if (k) live.current.turn(k);
    };
    // On window: a finger may leave the keyboard, or its key may be gone after a change of page.
    window.addEventListener('pointerup', (e) => up(e, true), opts);
    window.addEventListener('pointercancel', (e) => up(e, false), opts);
    // Stops zooming, selecting and the late click. Buttons without data-k need their click: only that may open the phone's keyboard.
    el.addEventListener('touchstart', (e) => {
      const b = (e.target as Element).closest('button');
      if (!b || b.dataset['k'] !== undefined) e.preventDefault();
    }, opts);
    el.addEventListener('mousedown', (e) => e.preventDefault(), opts);
    el.addEventListener('contextmenu', (e) => e.preventDefault(), opts);
    // Screen readers press a button with a click and no pointer.
    el.addEventListener('click', (e) => {
      const b = (e.target as Element).closest<HTMLElement>('[data-k]');
      const k = b && live.current.keys.get(b.dataset['k']!);
      if (!k || performance.now() - lastPointer < 700) return;
      live.current.down(-1, k);
      presses.release(-1);
      live.current.turn(k);
    }, opts);
    const drop = () => {
      for (const b of pressed.values()) delete b.dataset['down'];
      pressed.clear();
      presses.reset();
    };
    window.addEventListener('blur', drop, opts);
    window.addEventListener('pagehide', drop, opts);
    document.addEventListener('visibilitychange', () => document.hidden && drop(), opts);
    return () => {
      abort.abort();
      drop();
    };
  }, [presses]);

  const capital = presses.caps !== presses.latched.has('shift');
  const draw = (k: Key, id: string): ReactNode => {
    if (!k.cap && !k.code && !k.icon) return <div key={id} style={{ flexGrow: k.u, flexBasis: 0 }} />;
    const latch = k.mod ? presses.latched.get(k.mod) : k.act === 'caps' ? (presses.caps ? 'locked' : undefined) : k.act === 'fn' && fn ? 'locked' : undefined;
    const isLetter = k.char && /^Key/.test(k.code!);
    const cap = isLetter && small && !capital ? k.cap!.toLowerCase() : k.cap;
    const tool = k.act === 'phone' || k.act === 'hide' ? tools[k.act] : undefined;
    return (
      <button key={id} type="button" className={`k ${k.char || k.code === 'Space' ? 'char' : k.cap && !k.sub && /^[^\w\s#]$/.test(k.cap) ? 'glyph' : ''}`} style={{ flexGrow: k.u }}
        {...(tool ? { onClick: tool } : { 'data-k': id })} data-cap={small && k.char ? cap : undefined} data-latch={latch}
        aria-label={k.say ?? (k.sub ? `${cap}, ${k.sub}` : cap)} aria-pressed={k.mod || k.act === 'caps' || k.act === 'fn' ? !!latch : undefined}>
        <span className={k.sub ? (k.char ? 'two' : 'named') : undefined}>
          {k.icon && <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICONS[k.icon]}</svg>}
          {k.char && k.sub && <small>{k.sub}</small>}
          {cap}
          {!k.char && k.sub && <small>{k.sub}</small>}
        </span>
      </button>
    );
  };
  return (
    <div ref={box} className={`kb ${small ? 'compact' : 'full'} ${mac ? 'mac' : 'win'}`} role="group" aria-label={mac ? 'Bàn phím Mac' : 'Bàn phím Windows'}>
      {rows.map((r, y) => <div key={y} className="kr">{r.map((k, x) => draw(k, `${y}.${x}`))}</div>)}
      {shown === 'shortcuts' && (
        <>
          <div className="kr head">
            <button type="button" onClick={() => setPage('main')}>ABC</button>
            <strong>Phím tắt {mac ? 'Mac' : 'Windows'}</strong>
            <button type="button" aria-label="Cất bàn phím" onClick={onHide}>Cất</button>
          </div>
          <div className="cuts">{systemFirst(mac).map((s) => <button type="button" key={s.label} onClick={() => presses.combo(s.codes)}>{s.label}<small>{s.hint}</small></button>)}</div>
        </>
      )}
    </div>
  );
}
