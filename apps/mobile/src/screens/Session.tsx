import type { ComponentChildren } from 'preact';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { attachKeyboardMouse, KEYS, reasonText, toVideoPoint, ViewerSession, type DeviceView, type HostInfo, type LinkStats, type LRemoteClient, type QualityMode, type ViewerState } from '@lremote/core';
import { Gestures, type Button as MouseButton, type Mode } from '../lib/gestures.ts';
import { charToKey, extraKeys, MOD_CODE, modLabel, modOrder, shortcuts, systemFirst, type Mod } from '../lib/keys.ts';
import { buzz, isApple, isTablet, keepAwake, onBack, onKeyboardHidden, readClipboard, writeClipboard } from '../lib/native.ts';
import { prefs, usePref } from '../lib/prefs.ts';
import { PAD, TypeBuffer } from '../lib/typing.ts';
import { arrowHeight, View } from '../lib/view.ts';
import { Button, Icon, Sheet, type IconName } from '../ui.tsx';

type Panel = 'keys' | 'screens' | 'more' | 'gestures' | 'compose' | 'leave' | null;
/** Reconnect automatically only for reasons caused by backgrounding or a flaky network. */
const RETRY = new Set(['link-failed', 'disconnected']);

export function Session({ client, device, onExit }: { client: LRemoteClient; device: DeviceView; onExit: () => void }) {
  const [attempt, setAttempt] = useState(0);
  const session = useMemo(() => {
    const s = new ViewerSession(client, device, { viewerIsMac: isApple });
    s.swapModifiers = prefs.swapKeys;
    return s;
  }, [attempt]);
  const [state, setState] = useState<{ state: ViewerState; reason?: string }>({ state: 'waiting' });
  const [info, setInfo] = useState<HostInfo | null>(null);
  const [stats, setStats] = useState<LinkStats | null>(null);
  const [hasPicture, setHasPicture] = useState(false);
  const [panel, setPanel] = useState<Panel>(prefs.hintSeen ? null : 'gestures');
  const [typing, setTyping] = useState(false);
  // once: applies to the next key. hold: really held down on the remote until tapped again.
  const [mods, setMods] = useState<ReadonlyMap<Mod, 'once' | 'hold'>>(new Map());
  const [combos, setCombos] = useState(false);
  const [toast, setToast] = useState('');
  const [remoteClip, setRemoteClip] = useState('');
  const [savedMode, setMode] = usePref('mode');
  const [quality, setQuality] = usePref('quality');
  const [, setHintSeen] = usePref('hintSeen');
  const [swapKeys, setSwapKeys] = usePref('swapKeys');
  const mode: Mode = savedMode || (isTablet ? 'touch' : 'pointer');

  const stage = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const arrow = useRef<HTMLDivElement>(null);
  const glow = useRef<ReturnType<typeof setTimeout>>();
  const field = useRef<HTMLTextAreaElement>(null);
  const view = useRef(new View()).current;
  const buffer = useRef(new TypeBuffer()).current;
  const cursor = useRef({ x: 0.5, y: 0.5 }).current;
  // The functions below run from DOM events, so they read current values through `live` instead of render-time snapshots.
  const live = useRef({ session, mode, mods, typing });
  live.current = { session, mode, mods, typing };
  const mac = info ? info.platform === 'mac' : device.platform === 'mac';

  const say = useCallback((s: string) => setToast(s), []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 3500);
    return () => clearTimeout(t);
  }, [toast]);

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
  }, []);

  // Most hosts accept without asking, so mention the consent dialog only when the answer is slow.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    const t = setTimeout(() => setSlow(true), 2000);
    return () => clearTimeout(t);
  }, [session]);

  // --- Session ---
  useEffect(() => {
    setState({ state: 'waiting' });
    setInfo(null);
    setHasPicture(false);
    const offs = [
      session.on('state', (s) => {
        setState(s);
        if (s.state === 'connected') session.setQuality(prefs.quality);
      }),
      session.on('stream', (st) => {
        const v = video.current!;
        v.srcObject = st;
        void v.play().catch(() => undefined);
      }),
      session.on('info', (i) => {
        setInfo(i);
        // The control channel opens after the connection, so send the quality again here.
        session.setQuality(prefs.quality);
      }),
      session.on('stats', setStats),
      session.on('clipboard', (t) => {
        setRemoteClip(t);
        say('Máy kia vừa chép chữ. Lấy về trong mục Thêm.');
      }),
    ];
    session.start().catch(() => setState({ state: 'ended', reason: 'disconnected' }));
    const v = video.current!;
    const detach = attachKeyboardMouse(surface.current!, v, session);
    if (import.meta.env.MODE === 'e2e') Object.assign(window, { session, view });
    return () => {
      detach();
      offs.forEach((f) => f());
      session.end();
      v.srcObject = null;
    };
  }, [session]);

  const ended = state.state === 'ended';
  useEffect(() => {
    if (ended) return;
    keepAwake(true);
    return () => keepAwake(false);
  }, [ended]);

  // --- App in background ---
  useEffect(() => {
    let slept = false;
    const onChange = () => {
      const s = live.current.session;
      if (document.hidden) {
        slept = true;
        gestures.cancel();
        s.releaseAll();
        field.current?.blur();
      } else if (slept) {
        void video.current?.play().catch(() => undefined);
        // Give WebRTC a moment to notice that the connection died during sleep.
        setTimeout(() => {
          if (live.current.session.state === 'ended' && wake.current) setAttempt((n) => n + 1);
        }, 800);
      }
    };
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);
  const wake = useRef(false);
  wake.current = state.state === 'ended' && RETRY.has(state.reason ?? '');

  // --- One-shot modifiers: turn on Ctrl, Alt..., then type, press a key or click ---
  const raw = useCallback((fn: (s: ViewerSession) => void) => {
    const s = live.current.session;
    // On-screen keys already carry the remote's key names, so Cmd and Ctrl are not swapped again.
    const swap = s.swapModifiers;
    s.swapModifiers = false;
    fn(s);
    s.swapModifiers = swap;
  }, []);
  const codesOf = (kind: 'once' | 'hold') => modOrder(mac).filter((m) => live.current.mods.get(m) === kind).map((m) => MOD_CODE[m]);
  const held = () => codesOf('once');
  const dropMods = () => {
    const left = new Map([...live.current.mods].filter(([, v]) => v === 'hold'));
    if (left.size !== live.current.mods.size) setMods((live.current.mods = left));
  };
  /** First tap: applies to the next key. Second tap: keep holding. Third tap: release. */
  const tapMod = (m: Mod) => {
    const next = new Map(live.current.mods);
    const now = next.get(m);
    if (!now) next.set(m, 'once');
    else if (now === 'once') {
      next.set(m, 'hold');
      raw((s) => s.key(MOD_CODE[m], true));
    } else {
      next.delete(m);
      raw((s) => s.key(MOD_CODE[m], false));
    }
    setMods((live.current.mods = next));
  };
  /** Every key has been released on the remote. */
  const clearMods = () => {
    if (live.current.mods.size) setMods((live.current.mods = new Map()));
  };
  const tapKeys = useCallback((codes: string[]) => {
    const down = new Set(codesOf('hold'));
    const all = [...new Set([...held(), ...codes])].filter((c) => !down.has(c));
    raw((s) => s.combo(...all));
    dropMods();
  }, []);

  // --- Touch ---
  const gestures = useMemo(() => {
    let modsDown: string[] = [];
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
        live.current.session.move(cursor.x, cursor.y);
        paint();
      },
      moveTo(px, py) {
        const p = view.toVideo(px, py);
        place(p.x, p.y);
        live.current.session.move(cursor.x, cursor.y);
        paint();
      },
      press(b: MouseButton) {
        modsDown = held();
        raw((s) => {
          for (const c of modsDown) s.key(c, true);
          s.button(b, true, cursor.x, cursor.y);
        });
        clearTimeout(glow.current);
        arrow.current?.classList.add('down');
      },
      release(b: MouseButton) {
        raw((s) => {
          s.button(b, false, cursor.x, cursor.y);
          for (const c of modsDown.splice(0).reverse()) s.key(c, false);
        });
        // A tap presses and releases at once, so keep the colour long enough to be seen.
        clearTimeout(glow.current);
        glow.current = setTimeout(() => arrow.current?.classList.remove('down'), 120);
        dropMods();
      },
      scroll(dx, dy) {
        // Content follows the finger: swiping up scrolls down. The smaller the picture, the larger the scroll.
        const k = Math.max(1, Math.min(3, 1 / view.scale));
        live.current.session.wheel(-dx * k, -dy * k);
      },
      zoom(x, y, f) {
        view.zoomAt(x, y, f);
        paint();
      },
      pan(dx, dy) {
        view.pan(dx, dy);
        paint();
      },
      held: buzz,
    });
  }, []);

  useEffect(() => {
    const el = surface.current!;
    const at = (e: PointerEvent): [number, number, number] => {
      const r = el.getBoundingClientRect();
      return [e.pointerId, e.clientX - r.left, e.clientY - r.top];
    };
    const abort = new AbortController();
    const on = (t: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel', fn: (e: PointerEvent) => void) =>
      el.addEventListener(t, (e) => {
        if (e.pointerType !== 'touch') return;
        e.preventDefault();
        fn(e);
      }, { signal: abort.signal });
    on('pointerdown', (e) => {
      el.setPointerCapture(e.pointerId);
      gestures.down(...at(e));
    });
    on('pointermove', (e) => gestures.move(...at(e)));
    on('pointerup', (e) => gestures.up(e.pointerId));
    on('pointercancel', () => gestures.cancel());
    // Touching the picture must not dismiss the on-screen keyboard.
    el.addEventListener('mousedown', (e) => e.preventDefault(), { signal: abort.signal });
    // iOS: block system scrolling, zooming and callouts on the picture.
    el.addEventListener('touchstart', (e) => e.preventDefault(), { signal: abort.signal, passive: false });
    // The locally drawn cursor follows a real mouse connected to an iPad.
    el.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') return;
      const p = toVideoPoint(video.current!, e.clientX, e.clientY);
      if (!p) return;
      Object.assign(cursor, p);
      paint();
    }, { signal: abort.signal });
    return () => {
      abort.abort();
      gestures.cancel();
    };
  }, []);

  useLayoutEffect(() => {
    const el = stage.current!;
    const ro = new ResizeObserver(() => {
      const keyboard = live.current.typing;
      view.resize(el.clientWidth, el.clientHeight, keyboard);
      if (keyboard) view.reveal(cursor.x, cursor.y);
      paint();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const onVideoSize = () => {
    const v = video.current!;
    view.setVideo(v.videoWidth, v.videoHeight);
    setHasPicture(v.videoWidth > 0);
    paint();
  };

  // --- On-screen keyboard ---
  const wasFit = useRef(true);
  const refill = () => {
    const f = field.current;
    if (!f) return;
    f.value = buffer.reset();
    f.setSelectionRange(PAD.length, PAD.length);
  };
  const openKeyboard = () => {
    refill();
    // iOS opens the keyboard only when focus() runs inside the user's tap.
    field.current?.focus({ preventScroll: true });
  };
  const closeKeyboard = () => field.current?.blur();
  const sendText = (text: string) => {
    const [first, ...more] = Array.from(text);
    if (live.current.mods.size && first !== undefined && !more.length) {
      const k = charToKey(first);
      if (k) return tapKeys(k.shift ? ['ShiftLeft', k.code] : [k.code]);
    }
    live.current.session.text(text);
  };
  const onInput = (e: InputEvent) => {
    const f = field.current!;
    const armed = live.current.mods.size > 0;
    for (const t of buffer.input(f.value)) {
      if ('text' in t) sendText(t.text);
      else for (let i = 0; i < t.times; i++) tapKeys([t.key]);
    }
    if (armed || (!e.isComposing && buffer.shouldReset(f.value))) refill();
  };
  // Physical keys while the field is focused: text goes through onInput so input methods work; function keys and combinations go straight through.
  const down = useRef(new Set<string>()).current;
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing || !e.code || !Object.hasOwn(KEYS, e.code)) return;
    const special = /^(Arrow|F\d|Escape|Tab|Home|End|Page|Delete|Insert)/.test(e.code);
    const modifier = /^(Control|Alt|Meta)/.test(e.code);
    if (!special && !modifier && !e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    down.add(e.code);
    live.current.session.key(e.code, true);
  };
  const onKeyUp = (e: KeyboardEvent) => {
    if (!down.delete(e.code)) return;
    live.current.session.key(e.code, false);
    if (/^Meta/.test(e.code)) {
      for (const c of down) live.current.session.key(c, false);
      down.clear();
    }
  };
  useEffect(() => onKeyboardHidden(closeKeyboard), []);

  const leave = () => {
    session.end();
    onExit();
  };
  const back = useRef(() => {});
  back.current = () => {
    if (typing) closeKeyboard();
    else if (state.state === 'ended') onExit();
    else setPanel('leave');
  };
  useEffect(() => onBack(() => back.current()), []);

  const switchMode = () => {
    const next = mode === 'pointer' ? 'touch' : 'pointer';
    setMode(next);
    if (next === 'pointer') {
      const mid = view.toVideo(view.box.w / 2, view.box.h / 2);
      Object.assign(cursor, mid);
      paint();
    }
    say(next === 'pointer' ? 'Chế độ chuột: vuốt để đưa con trỏ, chạm để bấm.' : 'Chế độ cảm ứng: chạm đâu bấm đó, giữ để bấm chuột phải.');
  };
  const running = state.state === 'connected' || state.state === 'unstable';
  const shown = running && hasPicture;
  const viewOnly = info?.canInput === false;
  const close = () => setPanel(null);

  return (
    <main class={`session ${typing ? 'typing' : ''}`}>
      <div class="stage" ref={stage}>
        <div class="surface" ref={surface} tabIndex={0} aria-label={`Màn hình của ${device.name}`}>
          <video ref={video} class={shown ? '' : 'off'} muted autoplay playsInline disablePictureInPicture onResize={onVideoSize} onLoadedMetadata={onVideoSize} />
          <div class="arrow" ref={arrow} hidden={!shown || mode !== 'pointer' || viewOnly}>
            {/* The tip touches the top-left corner of the box, which sits on the click point. */}
            <svg viewBox="0 0 12.4 19.4" aria-hidden="true"><path d="M.6.6v15.6l3.7-3.3 2.5 5.9 2.5-1.1-2.5-5.7h5z" fill="#fff" stroke="#101614" stroke-width="1.2" stroke-linejoin="round" /></svg>
          </div>
        </div>
        {state.state !== 'ended' && !shown && (
          <div class="cover" role="status">
            <h1>{device.name}</h1>
            <p>{state.state !== 'waiting' ? 'Đang nối hình ảnh…' : slow ? 'Đang chờ máy kia nhận phiên. Nếu có hộp thoại trên máy đó, hãy bấm đồng ý.' : 'Đang gọi máy kia…'}</p>
            <Button kind="plain" onClick={leave}>Huỷ</Button>
          </div>
        )}
        {state.state === 'ended' && (
          <div class="cover">
            <h1>Phiên đã kết thúc</h1>
            <p role="alert">{reasonText(state.reason)}</p>
            <Button onClick={() => setAttempt((n) => n + 1)}>Kết nối lại</Button>
            <Button kind="plain" onClick={onExit}>Về danh sách máy</Button>
          </div>
        )}
        {state.state === 'unstable' && <p class="strip" role="status">Mạng chập chờn, đang giữ phiên…</p>}
        {shown && viewOnly && <p class="strip">Máy kia chưa cấp quyền điều khiển, nên chỉ xem được.</p>}
        {shown && !viewOnly && info?.locked && state.state !== 'unstable' && <p class="strip">Máy kia đang ở màn hình khoá, có thể chưa gõ được.</p>}
        {shown && !viewOnly && !info?.locked && info?.refused && state.state !== 'unstable' && <p class="strip">Cửa sổ này chạy bằng quyền quản trị, nên Windows không nhận bấm và gõ từ xa.</p>}
        {toast && <p class="toast" role="status">{toast}</p>}
      </div>

      <textarea ref={field} class="field" aria-label="Gõ sang máy kia" autocapitalize="off" autocomplete="off" autocorrect="off" spellcheck={false}
        onInput={(e) => onInput(e as unknown as InputEvent)} onCompositionEnd={() => setTimeout(() => field.current && buffer.shouldReset(field.current.value) && refill())}
        onKeyDown={onKeyDown} onKeyUp={onKeyUp}
        onFocus={() => {
          wasFit.current = view.zoom < 1.01;
          setTyping((live.current.typing = true));
        }}
        onBlur={() => {
          setTyping((live.current.typing = false));
          down.clear();
          clearMods();
          setCombos(false);
          session.releaseAll();
          // If the picture was fitted before the keyboard opened, fit it again after the keyboard closes.
          if (wasFit.current) view.reset();
          paint();
        }} />

      {typing ? (
        // Block mousedown so that tapping the key row does not take focus from the field.
        <div class="keys" role="toolbar" aria-label="Phím bổ trợ" onMouseDown={(e) => e.preventDefault()}>
          <button type="button" class="hide" aria-label="Cất bàn phím" onClick={closeKeyboard}><Icon name="down" size={20} /></button>
          <button type="button" class="hide" aria-label="Tổ hợp phím" aria-pressed={combos} onClick={() => setCombos(!combos)}><Icon name="command" size={20} /></button>
          <div class="row">
            {!combos && modOrder(mac).map((m) => (
              <button type="button" key={m} class="mod" aria-pressed={mods.has(m)} data-hold={mods.get(m) === 'hold'} onClick={() => tapMod(m)}>{modLabel(m, mac)}</button>
            ))}
            {combos
              ? systemFirst(mac).map((k) => <button type="button" key={k.label} onClick={() => tapKeys(k.codes)}>{k.label}</button>)
              : extraKeys(mac).map((k) => <button type="button" key={k.code} aria-label={k.name} onClick={() => tapKeys([k.code])}>{k.label}</button>)}
          </div>
        </div>
      ) : running && (
        <nav class="bar" aria-label="Công cụ điều khiển">
          <Tool icon="keyboard" onClick={openKeyboard} disabled={viewOnly}>Bàn phím</Tool>
          <Tool icon={mode === 'pointer' ? 'pointer' : 'finger'} onClick={switchMode} disabled={viewOnly}>{mode === 'pointer' ? 'Chuột' : 'Cảm ứng'}</Tool>
          <Tool icon="command" onClick={() => setPanel('keys')} disabled={viewOnly}>Phím tắt</Tool>
          {(info?.displays.length ?? 0) > 1 && <Tool icon="screens" onClick={() => setPanel('screens')}>Màn hình</Tool>}
          <Tool icon="more" onClick={() => setPanel('more')}>Thêm</Tool>
          <Tool icon="end" danger onClick={leave}>Ngắt</Tool>
        </nav>
      )}

      {panel === 'keys' && (
        <Sheet title="Phím tắt" onClose={close}>
          <div class="grid">
            {shortcuts(mac).map((s) => (
              <button type="button" key={s.label} onClick={() => { tapKeys(s.codes); close(); }}><strong>{s.label}</strong><span>{s.hint}</span></button>
            ))}
          </div>
          <p class="muted small">Tổ hợp khác: mở bàn phím, chạm {mac ? 'Command, Option' : 'Ctrl, Win'} hoặc phím bổ trợ khác rồi gõ. Chạm hai lần để giữ phím đó.</p>
        </Sheet>
      )}
      {panel === 'screens' && info && (
        <Sheet title="Chọn màn hình" onClose={close}>
          <div class="grid wide">
            {info.displays.map((d) => (
              <button type="button" key={d.id} aria-pressed={d.id === info.active} onClick={() => {
                session.setDisplay(d.id);
                Object.assign(cursor, { x: 0.5, y: 0.5 });
                close();
              }}><strong>{d.label}</strong><span>{d.width} × {d.height}{d.primary ? ', màn hình chính' : ''}</span></button>
            ))}
          </div>
        </Sheet>
      )}
      {panel === 'more' && (
        <Sheet title={device.name} onClose={close}>
          <h3>Độ nét</h3>
          <div class="pick" role="group" aria-label="Độ nét">
            {([['auto', 'Tự động'], ['sharp', 'Nét chữ'], ['smooth', 'Mượt']] as [QualityMode, string][]).map(([q, label]) => (
              <button type="button" key={q} aria-pressed={quality === q} onClick={() => { setQuality(q); session.setQuality(q); }}>{label}</button>
            ))}
          </div>
          {isApple !== mac && (
            <label class="switch">
              <input type="checkbox" checked={swapKeys} onChange={(e) => { setSwapKeys(e.currentTarget.checked); session.swapModifiers = e.currentTarget.checked; }} />
              <span>{isApple ? 'Bàn phím rời: dùng Command như Ctrl' : 'Bàn phím rời: dùng Ctrl như Command'}</span>
            </label>
          )}
          <div class="list">
            <button type="button" onClick={() => setPanel('compose')}>Soạn cả đoạn rồi gửi</button>
            <button type="button" disabled={info?.clipboard === false} onClick={() => {
              close();
              readClipboard().then((t) => {
                if (!t) return say('Clipboard của thiết bị này đang trống.');
                say(session.sendClipboard(t) === false ? 'Đoạn chữ quá dài để gửi.' : 'Đã gửi clipboard. Bấm Dán trên máy kia.');
              }).catch(() => say('Chưa được phép đọc clipboard.'));
            }}>Gửi clipboard sang máy kia</button>
            <button type="button" disabled={!remoteClip} onClick={() => {
              close();
              writeClipboard(remoteClip).then(() => say('Đã chép về thiết bị này.')).catch(() => say('Không chép được.'));
            }}>Lấy clipboard của máy kia</button>
            <button type="button" onClick={() => { view.reset(); paint(); close(); }}>Thu về vừa màn hình</button>
            <button type="button" onClick={() => setPanel('gestures')}>Xem lại cử chỉ</button>
          </div>
          {stats && <p class="muted small stats">{[
            stats.width && `${stats.width} × ${stats.height}`, stats.fps !== null && `${Math.round(stats.fps)} hình/giây`,
            stats.rttMs !== null && `trễ ${stats.rttMs} ms`, stats.route && (stats.route === 'relay' ? 'qua máy chuyển tiếp' : 'nối thẳng'),
          ].filter(Boolean).join(' · ')}</p>}
        </Sheet>
      )}
      {panel === 'gestures' && <Guide mode={mode} onMode={setMode} onClose={() => { setHintSeen(true); close(); }} />}
      {panel === 'compose' && <Compose onClose={close} onSend={(t, enter) => {
        for (const [i, line] of t.split('\n').entries()) {
          if (i) session.combo('Enter');
          if (line) session.text(line);
        }
        if (enter) session.combo('Enter');
        close();
      }} />}
      {panel === 'leave' && (
        <Sheet title="Ngắt điều khiển?" onClose={close}>
          <div class="pair"><Button kind="danger" onClick={leave}>Ngắt</Button><Button kind="plain" onClick={close}>Ở lại</Button></div>
        </Sheet>
      )}
    </main>
  );
}

function Tool({ icon, danger, children, ...p }: { icon: IconName; danger?: boolean; disabled?: boolean; onClick: () => void; children: ComponentChildren }) {
  return <button type="button" class={danger ? 'danger' : ''} {...p}><Icon name={icon} /><span>{children}</span></button>;
}

const GUIDE: Record<Mode, [string, string][]> = {
  pointer: [['Vuốt một ngón', 'đưa con trỏ'], ['Chạm', 'bấm chuột trái'], ['Chạm hai ngón', 'bấm chuột phải'], ['Giữ rồi vuốt', 'kéo, chọn chữ'], ['Vuốt hai ngón', 'cuộn'], ['Chụm hoặc mở hai ngón', 'thu, phóng'], ['Vuốt ba ngón', 'dời hình khi đang phóng']],
  touch: [['Chạm', 'bấm chuột trái tại đó'], ['Giữ', 'bấm chuột phải'], ['Vuốt một ngón', 'kéo, chọn chữ'], ['Vuốt hai ngón', 'cuộn'], ['Chụm hoặc mở hai ngón', 'thu, phóng'], ['Vuốt ba ngón', 'dời hình khi đang phóng']],
};
function Guide({ mode, onMode, onClose }: { mode: Mode; onMode: (m: Mode) => void; onClose: () => void }) {
  return (
    <Sheet title="Cách điều khiển" onClose={onClose}>
      <div class="pick" role="group" aria-label="Kiểu cảm ứng">
        <button type="button" aria-pressed={mode === 'pointer'} onClick={() => onMode('pointer')}>Chuột</button>
        <button type="button" aria-pressed={mode === 'touch'} onClick={() => onMode('touch')}>Cảm ứng</button>
      </div>
      <dl class="guide">{GUIDE[mode].map(([a, b]) => <div key={a}><dt>{a}</dt><dd>{b}</dd></div>)}</dl>
      <Button onClick={onClose}>Bắt đầu</Button>
    </Sheet>
  );
}

/** Full composer: see the text before sending. Suits long text and apps whose autocomplete interferes with backspaces. */
function Compose({ onClose, onSend }: { onClose: () => void; onSend: (text: string, enter: boolean) => void }) {
  const [text, setText] = useState('');
  return (
    <Sheet title="Soạn rồi gửi" onClose={onClose}>
      <textarea class="compose" rows={4} value={text} onInput={(e) => setText(e.currentTarget.value)} aria-label="Nội dung gửi" />
      <div class="pair">
        <Button disabled={!text} onClick={() => onSend(text.normalize('NFC'), false)}>Gửi</Button>
        <Button kind="plain" disabled={!text} onClick={() => onSend(text.normalize('NFC'), true)}>Gửi và Enter</Button>
      </div>
    </Sheet>
  );
}
