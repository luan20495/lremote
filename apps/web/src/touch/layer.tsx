import type { ViewerSession } from '@lremote/core';
import { asNamed, FieldTyping, mainKeys, MOD_CODE, modLabel, modOrder, moreKeys, TouchPointer, type Mod, type Mode, type SingleKey } from '@lremote/core/touch';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Keyboard, useRedraw } from '../keyboard/keyboard.js';
import { Presses } from '../keyboard/presses.js';
import { systemFirst } from './shortcuts.js';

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
  // The functions below run from DOM events, so they read current values through live instead of the render snapshot.
  const live = useRef({ mode, mods, typing, mac, board });
  live.current = { mode, mods, typing, mac, board };

  const [presses] = useState(() => new Presses((code, down) => asNamed(session, (s) => s.key(code, down)), redraw));
  const held = () => modOrder(live.current.mac).filter((m) => live.current.mods.has(m)).map((m) => MOD_CODE[m]);
  const dropMods = useCallback(() => {
    if (live.current.mods.size) setMods((live.current.mods = new Set()));
  }, []);
  const tapKeys = useCallback((codes: string[]) => {
    const all = [...new Set([...held(), ...codes])];
    asNamed(session, (s) => s.combo(...all));
    dropMods();
  }, [session, dropMods]);

  const [pointer] = useState(() => new TouchPointer({
    session: () => session,
    mode: () => live.current.mode,
    video: () => video.current,
    arrow: () => arrow.current,
    heldKeys: () => [...held(), ...presses.forClick()],
    clicked() {
      dropMods();
      presses.dropOnce();
    },
    buzz: () => void navigator.vibrate?.(15),
  }));
  const [typed] = useState(() => new FieldTyping({
    session: () => session, field: () => field.current, armed: () => live.current.mods.size > 0, tapKeys,
  }));

  useEffect(() => {
    if (!on) return;
    const el = surface.current!;
    const detach = pointer.attach(el);
    const abort = new AbortController();
    const opts = { signal: abort.signal, passive: false };
    // iOS must not zoom the page either.
    el.closest('.session')!.addEventListener('gesturestart', (e) => e.preventDefault(), opts);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) return;
      pointer.cancel();
      field.current?.blur();
    }, opts);
    return () => {
      abort.abort();
      detach();
    };
  }, [on, pointer, surface]);

  useLayoutEffect(() => {
    if (!on) return;
    const el = stage.current!;
    const fit = () => pointer.resize(el.clientWidth, el.clientHeight, live.current.typing);
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [on, pointer, stage]);

  useLayoutEffect(() => {
    if (on) pointer.setVideo(size.w, size.h);
  }, [on, size, pointer]);

  // The cursor may have been mounted in this very render.
  useLayoutEffect(() => {
    if (on) pointer.paint();
  });

  // --- On-screen keyboard ---
  const wasFit = useRef(true);
  const show = (next: 'own' | 'phone' | null) => {
    const was = live.current.board;
    if (was === next) return;
    if (!was) wasFit.current = pointer.view.zoom < 1.01;
    live.current.board = next;
    live.current.typing = next !== null;
    setBoard(next);
    if (next) return;
    // If the picture fitted the stage before the keyboard opened, fit it again after the keyboard closes.
    if (wasFit.current) pointer.fit();
    else pointer.paint();
  };
  // The other machine lets go of every key when the connection breaks, so nothing here may still look held.
  useEffect(() => session.on('state', ({ state }) => state !== 'connected' && presses.reset()), [session, presses]);

  const api = useMemo<TouchApi>(() => ({
    openKeyboard: () => show('own'),
    fit: () => pointer.fit(),
    tapKeys,
    center() {
      pointer.center();
      session.move(pointer.cursor.x, pointer.cursor.y);
    },
    // `show` is new on every render but reads everything through refs, so the first one stays right.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [session, pointer, tapKeys]);

  const single = (k: SingleKey) => <button key={k.code} aria-label={k.name ?? k.label} onClick={() => tapKeys([k.code])}>{k.label}</button>;
  const keyboard = on && (
    <>
      <textarea ref={field} className="ghost" tabIndex={-1} aria-label="Gõ sang máy kia" autoCapitalize="off" autoComplete="off" autoCorrect="off" spellCheck={false}
        onInput={(e) => typed.input((e.nativeEvent as InputEvent).isComposing)} onCompositionEnd={() => typed.composed()}
        onKeyDown={(e) => typed.keyDown(e.nativeEvent)} onKeyUp={(e) => typed.keyUp(e.nativeEvent)}
        onFocus={() => show('phone')}
        onBlur={() => {
          typed.closed();
          dropMods();
          session.releaseAll();
          if (live.current.board === 'phone') show(null);
        }} />
      {board === 'own' && <Keyboard mac={mac} presses={presses} onPhone={() => typed.open()} onHide={() => show(null)} />}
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
