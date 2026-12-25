import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { attachKeyboardMouse, reasonText, ViewerSession, type DeviceView, type HostInfo, type LinkStats, type LRemoteClient, type QualityMode, type ViewerState } from '@lremote/core';
import { asNamed, FieldTyping, MOD_CODE, modOrder, TouchPointer, type Mod, type Mode } from '@lremote/core/touch';
import { buzz, isApple, isTablet, keepAwake, onBack, onKeyboardHidden, readClipboard, writeClipboard } from '../lib/native.ts';
import { prefs, usePref } from '../lib/prefs.ts';
import { Button, Sheet } from '../ui.tsx';
import { Compose, Guide, KeyRow, ShortcutsSheet, Stats, Tool } from './session-parts.tsx';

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
  const field = useRef<HTMLTextAreaElement>(null);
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
    if (import.meta.env.MODE === 'e2e') Object.assign(window, { session, view: pointer.view });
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
        pointer.cancel();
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
      asNamed(live.current.session, (s) => s.key(MOD_CODE[m], true));
    } else {
      next.delete(m);
      asNamed(live.current.session, (s) => s.key(MOD_CODE[m], false));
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
    asNamed(live.current.session, (s) => s.combo(...all));
    dropMods();
  }, []);

  // --- Touch ---
  const [pointer] = useState(() => new TouchPointer({
    session: () => live.current.session,
    mode: () => live.current.mode,
    video: () => video.current,
    arrow: () => arrow.current,
    heldKeys: held,
    clicked: dropMods,
    buzz,
  }));
  useEffect(() => pointer.attach(surface.current!), []);

  useLayoutEffect(() => {
    const el = stage.current!;
    const ro = new ResizeObserver(() => pointer.resize(el.clientWidth, el.clientHeight, live.current.typing));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const onVideoSize = () => {
    const v = video.current!;
    pointer.setVideo(v.videoWidth, v.videoHeight);
    setHasPicture(v.videoWidth > 0);
  };

  // --- On-screen keyboard ---
  const wasFit = useRef(true);
  const [typed] = useState(() => new FieldTyping({
    session: () => live.current.session, field: () => field.current, armed: () => live.current.mods.size > 0, tapKeys,
  }));
  const closeKeyboard = () => field.current?.blur();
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
    if (next === 'pointer') pointer.center();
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
        onInput={(e) => typed.input((e as unknown as InputEvent).isComposing)} onCompositionEnd={() => typed.composed()}
        onKeyDown={(e) => typed.keyDown(e)} onKeyUp={(e) => typed.keyUp(e)}
        onFocus={() => {
          wasFit.current = pointer.view.zoom < 1.01;
          setTyping((live.current.typing = true));
        }}
        onBlur={() => {
          setTyping((live.current.typing = false));
          typed.closed();
          clearMods();
          setCombos(false);
          session.releaseAll();
          // If the picture was fitted before the keyboard opened, fit it again after the keyboard closes.
          if (wasFit.current) pointer.fit();
          else pointer.paint();
        }} />

      {typing ? (
        <KeyRow mac={mac} mods={mods} combos={combos} onCombos={setCombos} onHide={closeKeyboard} onMod={tapMod} onKeys={tapKeys} />
      ) : running && (
        <nav class="bar" aria-label="Công cụ điều khiển">
          <Tool icon="keyboard" onClick={() => typed.open()} disabled={viewOnly}>Bàn phím</Tool>
          <Tool icon={mode === 'pointer' ? 'pointer' : 'finger'} onClick={switchMode} disabled={viewOnly}>{mode === 'pointer' ? 'Chuột' : 'Cảm ứng'}</Tool>
          <Tool icon="command" onClick={() => setPanel('keys')} disabled={viewOnly}>Phím tắt</Tool>
          {(info?.displays.length ?? 0) > 1 && <Tool icon="screens" onClick={() => setPanel('screens')}>Màn hình</Tool>}
          <Tool icon="more" onClick={() => setPanel('more')}>Thêm</Tool>
          <Tool icon="end" danger onClick={leave}>Ngắt</Tool>
        </nav>
      )}

      {panel === 'keys' && <ShortcutsSheet mac={mac} onClose={close} onKeys={(codes) => { tapKeys(codes); close(); }} />}
      {panel === 'screens' && info && (
        <Sheet title="Chọn màn hình" onClose={close}>
          <div class="grid wide">
            {info.displays.map((d) => (
              <button type="button" key={d.id} aria-pressed={d.id === info.active} onClick={() => {
                session.setDisplay(d.id);
                Object.assign(pointer.cursor, { x: 0.5, y: 0.5 });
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
            <button type="button" onClick={() => { pointer.fit(); close(); }}>Thu về vừa màn hình</button>
            <button type="button" onClick={() => setPanel('gestures')}>Xem lại cử chỉ</button>
          </div>
          {stats && <Stats stats={stats} />}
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
