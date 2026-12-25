import {
  APP_NAME, attachKeyboardMouse, MAX_CLIPBOARD, reasonText, SHORTCUTS, ViewerSession,
  type DeviceView, type HostInfo, type LinkStats, type LRemoteClient, type QualityMode, type ViewerState,
} from '@lremote/core';
import type { Mode } from '@lremote/core/touch';
import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText, isTablet, needsHomeScreen, touchFirst, viewerIsMac } from './env.js';
import { attachPaste } from './paste.js';
import { shortcuts } from './touch/shortcuts.js';
import { Arrow, FloatingButtons, FullIcon, Guide, guideSeen, homeHintSeen, savedMode, savedSwap, saveMode, saveSwap, setGuideSeen, setHomeHintSeen, useTouch } from './touch/layer.js';

const REASONS: Record<string, string> = {
  'link-lost': 'Mất kết nối tới máy chủ trong lúc chờ. Kiểm tra mạng rồi kết nối lại.',
  device_pending: 'Trình duyệt này chưa được duyệt.',
  timeout: 'Máy kia không trả lời hoặc không ai bấm đồng ý.',
};
const why = (r: string) => REASONS[r] ?? reasonText(r);
const HINTS: Record<string, string> = {
  denied: 'Nếu bấm nhầm, bạn có thể gửi lại yêu cầu.',
  'no-permission': `Mở ${APP_NAME} trên máy đó và cấp quyền ghi màn hình.`,
};
/** Longest wait for someone at the host. The desktop app reports its own timeout sooner. */
const WAIT_MS = 120_000;
/** Give up if the server is lost for longer than this while waiting. For shorter gaps the core reconnects and resumes the session. */
const LINK_MS = 20_000;
/** Reconnect automatically on wake-up after sleep or a dropped network; any other reason is left to the user. */
const RETRY = new Set(['link-failed', 'disconnected']);

interface KeyboardLock { lock?(codes?: string[]): Promise<void>; unlock?(): void }
const keyboard = (navigator as { keyboard?: KeyboardLock }).keyboard;

/** Shortcuts the local browser always keeps for itself, added to the shared list in the core. */
const TAKEN = {
  windows: [{ label: 'Đóng thẻ (Ctrl + W)', codes: ['ControlLeft', 'KeyW'] }, { label: 'Thẻ mới (Ctrl + T)', codes: ['ControlLeft', 'KeyT'] }],
  mac: [{ label: 'Đóng cửa sổ (⌘ W)', codes: ['MetaLeft', 'KeyW'] }, { label: 'Thẻ mới (⌘ T)', codes: ['MetaLeft', 'KeyT'] }],
};

const HOME_TEXT = `Muốn ẩn cả thanh của trình duyệt: bấm Chia sẻ, chọn Thêm vào Màn hình chính, rồi mở ${APP_NAME} từ biểu tượng. Lần đầu có thể phải đăng nhập và duyệt lại.`;

type Panel = 'keys' | 'text' | 'more' | 'guide' | null;

export function SessionScreen({ client, host, onClose }: { client: LRemoteClient; host: DeviceView; onClose: () => void }) {
  const [attempt, setAttempt] = useState(0);
  const [blocked, setBlocked] = useState(0);
  // An edge swipe on a phone easily goes back by accident, so keep the user in the session.
  useEffect(() => {
    history.pushState({ session: true }, '');
    const stay = () => {
      history.pushState({ session: true }, '');
      setBlocked((n) => n + 1);
    };
    window.addEventListener('popstate', stay);
    return () => {
      window.removeEventListener('popstate', stay);
      history.back();
    };
  }, []);
  return <Session key={attempt} client={client} host={host} blocked={blocked} onClose={onClose} onRetry={() => setAttempt((n) => n + 1)} />;
}

function Session({ client, host, blocked, onClose, onRetry }: { client: LRemoteClient; host: DeviceView; blocked: number; onClose: () => void; onRetry: () => void }) {
  const [session] = useState(() => Object.assign(new ViewerSession(client, host, { viewerIsMac }), { swapModifiers: savedSwap() }));
  const [state, setState] = useState<ViewerState>('waiting');
  const [ended, setEnded] = useState('');
  const [info, setInfo] = useState<HostInfo | null>(null);
  const [stats, setStats] = useState<LinkStats | null>(null);
  const [picture, setPicture] = useState(false);
  const [panel, setPanel] = useState<Panel>(null);
  const [quality, setQuality] = useState<QualityMode>('auto');
  const [actualSize, setActualSize] = useState(false);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [syncClip, setSyncClip] = useState(true);
  const [swap, setSwap] = useState(savedSwap);
  const [incoming, setIncoming] = useState<string | null>(null);
  const [toast, setToast] = useState('');
  const [full, setFull] = useState(false);
  const [barOpen, setBarOpen] = useState(true);
  const [touch, setTouch] = useState(touchFirst);
  const [mode, setMode] = useState<Mode>(() => savedMode(isTablet));
  const [needTap, setNeedTap] = useState(false);
  // Full screen on touch devices: the picture fills the page and the toolbar appears only on request (peek).
  const [wide, setWide] = useState(false);
  const [peek, setPeek] = useState(false);
  const [homeHint, setHomeHint] = useState(() => needsHomeScreen && !homeHintSeen());
  const [slow, setSlow] = useState(false);
  const touchNow = useRef(touch);
  touchNow.current = touch;

  const root = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const arrow = useRef<HTMLDivElement>(null);
  const sync = useRef(true);
  sync.current = syncClip;
  // Kept in a ref: with onClose as a dependency, a re-render of App would end the session.
  const close = useRef(onClose);
  close.current = onClose;
  const retry = useRef(onRetry);
  retry.current = onRetry;
  const hostIsMac = (info?.platform ?? host.platform) === 'mac';
  const { api, typing, keyboard: softKeyboard } = useTouch({ on: touch && state !== 'ended', session, mode, mac: hostIsMac, size, stage, surface, video, arrow });

  const focus = useCallback(() => surface.current?.focus({ preventScroll: true }), []);
  const say = useCallback((t: string) => setToast(t), []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 3500);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    if (blocked) say('Bấm Ngắt khi muốn rời phiên');
  }, [blocked, say]);

  // The iPhone keyboard covers the page without resizing it, so fit the frame to the part still visible.
  useEffect(() => {
    const vv = window.visualViewport;
    if (!touch || !vv) return;
    const fit = () => {
      const el = root.current;
      if (!el) return;
      el.style.height = `${vv.height}px`;
      el.style.top = `${vv.offsetTop}px`;
    };
    fit();
    vv.addEventListener('resize', fit);
    vv.addEventListener('scroll', fit);
    return () => {
      vv.removeEventListener('resize', fit);
      vv.removeEventListener('scroll', fit);
    };
  }, [touch]);

  // Rotating a phone to landscape means the user wants a large picture, so enter full screen; portrait brings the toolbar back.
  useEffect(() => {
    if (!touch) return;
    const flat = matchMedia('(orientation: landscape) and (max-height: 500px)');
    const turn = () => {
      setWide(flat.matches);
      setPeek(false);
    };
    turn();
    flat.addEventListener('change', turn);
    return () => flat.removeEventListener('change', turn);
  }, [touch]);

  // Most hosts let the session in without asking; mention a prompt only when the host does not answer right away.
  useEffect(() => {
    if (state !== 'waiting') return;
    const t = setTimeout(() => setSlow(true), 2500);
    return () => clearTimeout(t);
  }, [state]);

  // Keep the screen on during a session. The browser drops the lock when the page is hidden, so request it again when visible.
  const running = state === 'connected' || state === 'unstable';
  useEffect(() => {
    if (!running || !touch) return;
    let lock: WakeLockSentinel | null = null;
    let over = false;
    const ask = () => {
      if (document.hidden) return;
      navigator.wakeLock?.request('screen').then((l) => { if (over) void l.release(); else lock = l; }, () => undefined);
    };
    ask();
    document.addEventListener('visibilitychange', ask);
    return () => {
      over = true;
      document.removeEventListener('visibilitychange', ask);
      void lock?.release();
    };
  }, [running, touch]);

  useEffect(() => {
    const v = video.current!;
    let last: ViewerState = 'waiting';
    let lastReason = '';
    let lostTimer: ReturnType<typeof setTimeout> | undefined;
    const play = () => v.play().then(() => setNeedTap(false), (e: unknown) => e instanceof DOMException && e.name === 'NotAllowedError' && setNeedTap(true));
    const waitTimer = setTimeout(() => last === 'waiting' && session.end('timeout'), WAIT_MS);
    const off = [
      session.on('state', ({ state: s, reason }) => {
        last = s;
        setState(s);
        if (s !== 'ended') return;
        lastReason = reason ?? '';
        setPanel(null);
        if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
        if (reason === 'viewer-ended') close.current();
        else setEnded(why(reason ?? '') || 'Phiên đã kết thúc.');
      }),
      session.on('stream', (st) => {
        v.srcObject = st;
        void play();
      }),
      session.on('info', setInfo),
      session.on('stats', setStats),
      session.on('clipboard', (text) => {
        if (!sync.current) return;
        // Firefox and Safari allow writing only right after a click, so when refused, offer a button to copy.
        navigator.clipboard.writeText(text).then(() => {
          setIncoming(null);
          say('Đã chép clipboard từ máy kia');
        }, () => setIncoming(text));
      }),
      client.on('link', (l) => {
        clearTimeout(lostTimer);
        if (l !== 'online') lostTimer = setTimeout(() => last === 'waiting' && session.end('link-lost'), LINK_MS);
      }),
      attachKeyboardMouse(surface.current!, v, session),
      attachPaste(stage.current!, session, () => sync.current && session.info?.clipboard === true),
    ];
    session.start().catch((e: unknown) => {
      if (last === 'ended') return;
      setState('ended');
      setEnded(errorText(e));
    });

    const live = () => last !== 'ended';
    const guard = (e: BeforeUnloadEvent) => live() && last !== 'waiting' && e.preventDefault();
    const leave = () => live() && session.end();
    const onFull = () => {
      const on = document.fullscreenElement === root.current;
      setFull(on);
      if (touchNow.current) setWide(on);
      else setBarOpen(!on);
      setPeek(false);
      setPanel(null);
      // Chrome and Edge: in full screen the page can also receive the Windows key, Alt+Tab and Esc.
      if (on) void keyboard?.lock?.().catch(() => undefined);
      else keyboard?.unlock?.();
      focus();
    };
    let slept = false;
    const onVisible = () => {
      if (document.hidden) {
        slept = true;
        session.releaseAll();
        return;
      }
      if (!slept) return;
      slept = false;
      client.probe();
      if (live()) void play();
      // Give WebRTC a moment to notice that the connection died during sleep.
      setTimeout(() => last === 'ended' && RETRY.has(lastReason) && retry.current(), 800);
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('beforeunload', guard);
    window.addEventListener('pagehide', leave);
    document.addEventListener('fullscreenchange', onFull);
    return () => {
      clearTimeout(waitTimer);
      clearTimeout(lostTimer);
      document.removeEventListener('visibilitychange', onVisible);
      off.forEach((f) => f());
      if (live()) session.end();
      keyboard?.unlock?.();
      window.removeEventListener('beforeunload', guard);
      window.removeEventListener('pagehide', leave);
      document.removeEventListener('fullscreenchange', onFull);
    };
  }, [client, session, focus, say]);

  useEffect(() => {
    if (picture) focus();
    if (picture && touch && !guideSeen()) setPanel('guide');
  }, [picture, touch, focus]);

  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else root.current?.requestFullscreen().catch(() => say('Trình duyệt không cho mở toàn màn hình'));
  };
  const toggleWide = () => {
    setWide(!wide);
    setPeek(false);
    setPanel(null);
    if (wide && document.fullscreenElement) void document.exitFullscreen();
    // iPhone lacks this API for web pages; the picture still fills the page there.
    else if (!wide && document.fullscreenEnabled) root.current?.requestFullscreen().catch(() => undefined);
  };
  const combo = (codes: string[]) => {
    const keep = session.swapModifiers;
    session.swapModifiers = false; // This list already names the host's own keys.
    session.combo(...codes);
    session.swapModifiers = keep;
    setPanel(null);
    focus();
  };

  if (state === 'ended') {
    return (
      <main className="narrow">
        <h1>{host.name}</h1>
        <p className="problem" role="alert">{ended}</p>
        <div className="buttons"><button onClick={onClose}>Về danh sách</button><button className="primary" autoFocus onClick={onRetry}>Kết nối lại</button></div>
        {Object.entries(HINTS).map(([r, t]) => ended === why(r) && <p key={r} className="quiet">{t}</p>)}
      </main>
    );
  }

  const live = running;
  const measure = (e: { currentTarget: HTMLVideoElement }) => setSize({ w: e.currentTarget.videoWidth, h: e.currentTarget.videoHeight });
  const typeText = (t: string) => {
    for (const [i, line] of t.normalize('NFC').split('\n').entries()) {
      if (i) session.combo('Enter');
      if (line) session.text(line);
    }
    setPanel(null);
    focus();
  };
  const sendClip = (t: string) => {
    say(session.sendClipboard(t) === false ? 'Đoạn chữ quá dài để gửi' : 'Đã đưa vào clipboard máy kia');
    setPanel(null);
    focus();
  };
  const switchMode = (next: Mode) => {
    setMode(next);
    saveMode(next);
    if (next === 'pointer') api.center();
  };
  const displayPicker = info && info.displays.length > 1 && (
    <select aria-label="Màn hình" value={info.active} onChange={(e) => { session.setDisplay(e.target.value); focus(); }}>
      {info.displays.map((d) => <option key={d.id} value={d.id}>{d.label} ({d.width}×{d.height})</option>)}
    </select>
  );
  const qualityPicker = (
    <select aria-label="Chất lượng hình" value={quality} onChange={(e) => { const m = e.target.value as QualityMode; setQuality(m); session.setQuality(m); focus(); }}>
      <option value="auto">Hình tự động</option>
      <option value="sharp">Ưu tiên nét</option>
      <option value="smooth">Ưu tiên mượt</option>
    </select>
  );
  const fullButton = document.fullscreenEnabled && <button onClick={toggleFull}>{full ? 'Thu nhỏ' : 'Toàn màn hình'}</button>;
  const showBar = touch ? !wide || peek || !live : barOpen;
  const dpr = window.devicePixelRatio || 1;
  return (
    <div className={`session ${full ? 'full' : ''} ${touch ? 'touch' : ''} ${touch && wide ? 'immersive' : ''} ${typing ? 'typing' : ''}`} ref={root}>
      {full && !touch && !barOpen && <button className="handle" aria-label="Mở thanh công cụ" onClick={() => setBarOpen(true)}><span aria-hidden="true" /></button>}
      {showBar && !(touch && typing) && (
        <div className="bar" role="toolbar" aria-label="Phiên điều khiển">
          {!(touch && live) && <strong title={host.name}>{host.name}</strong>}
          {live && touch && (
            <>
              <button disabled={info?.canInput === false} onClick={() => { setPanel(null); api.openKeyboard(); }}>Bàn phím</button>
              <button disabled={info?.canInput === false} onClick={() => {
                const next = mode === 'pointer' ? 'touch' : 'pointer';
                switchMode(next);
                say(next === 'pointer' ? 'Chế độ chuột: vuốt để đưa con trỏ, chạm để bấm' : 'Chế độ cảm ứng: chạm đâu bấm đó, giữ để bấm chuột phải');
              }} aria-label={mode === 'pointer' ? 'Đang ở chế độ chuột, đổi sang cảm ứng' : 'Đang ở chế độ cảm ứng, đổi sang chuột'}>{mode === 'pointer' ? 'Chuột' : 'Cảm ứng'}</button>
              <button aria-expanded={panel === 'keys'} disabled={info?.canInput === false} onClick={() => setPanel(panel === 'keys' ? null : 'keys')}>Phím</button>
              <button aria-expanded={panel === 'more'} onClick={() => setPanel(panel === 'more' ? null : 'more')}>Thêm</button>
              <button className="icon" aria-label={wide ? 'Thoát toàn màn hình' : 'Toàn màn hình'} onClick={toggleWide}><FullIcon on={wide} /></button>
            </>
          )}
          {live && !touch && (
            <>
              {displayPicker}
              {qualityPicker}
              <button aria-pressed={actualSize} onClick={() => { setActualSize(!actualSize); focus(); }}>{actualSize ? 'Vừa cửa sổ' : 'Cỡ thật'}</button>
              <button aria-expanded={panel === 'keys'} disabled={info?.canInput === false} onClick={() => setPanel(panel === 'keys' ? null : 'keys')}>Phím</button>
              <button aria-expanded={panel === 'text'} onClick={() => setPanel(panel === 'text' ? null : 'text')}>Văn bản</button>
              {fullButton}
              <Stats stats={stats} />
            </>
          )}
          {full && !touch && <button onClick={() => { setBarOpen(false); setPanel(null); focus(); }}>Ẩn thanh</button>}
          <button className="danger" onClick={() => session.end()}>{live ? 'Ngắt' : 'Huỷ'}</button>
        </div>
      )}

      {panel === 'keys' && (
        <div className="panel" role="group" aria-label="Gửi phím">
          <div className="grid">{touch
            ? shortcuts(hostIsMac).map((k) => <button key={k.label} onClick={() => { api.tapKeys(k.codes); setPanel(null); }}>{k.label}<small>{k.hint}</small></button>)
            : [...SHORTCUTS[hostIsMac ? 'mac' : 'windows'], ...TAKEN[hostIsMac ? 'mac' : 'windows']].map(({ label, codes }) => <button key={label} onClick={() => combo(codes)}>{label}</button>)}</div>
          {info && viewerIsMac !== hostIsMac && (
            <label className="check"><input type="checkbox" checked={swap} onChange={(e) => { setSwap(e.target.checked); saveSwap(e.target.checked); session.swapModifiers = e.target.checked; }} />Bàn phím rời: đổi Cmd và Ctrl cho khớp máy kia</label>
          )}
        </div>
      )}
      {panel === 'text' && (
        <TextPanel canType={info?.canInput !== false} canClip={info?.clipboard === true} sync={syncClip} onSync={setSyncClip}
          onType={typeText} onClip={sendClip} />
      )}
      {panel === 'more' && (
        <div className="panel" role="group" aria-label="Thêm">
          <div className="stack">
            {displayPicker}
            {qualityPicker}
            <button disabled={info?.clipboard === false} onClick={() => {
              navigator.clipboard.readText().then((t) => (t ? sendClip(t) : say('Clipboard của thiết bị này đang trống')), () => say('Chưa được phép đọc clipboard'));
            }}>Gửi clipboard sang máy kia</button>
            <button onClick={() => setPanel('text')}>Soạn cả đoạn rồi gửi</button>
            <button onClick={() => { api.fit(); setPanel(null); }}>Thu hình về vừa màn hình</button>
            <button onClick={() => setPanel('guide')}>Xem cách điều khiển</button>
          </div>
          <Stats stats={stats} />
          {needsHomeScreen && <p className="quiet">{HOME_TEXT}</p>}
        </div>
      )}
      {panel === 'guide' && <Guide mode={mode} onMode={switchMode} onClose={() => { setGuideSeen(); setPanel(null); }} />}

      <div className={`stage ${actualSize && !touch ? 'actual' : ''}`} ref={stage}>
        <div className="surface" ref={surface} tabIndex={0} role="application" aria-label={`Màn hình của ${host.name}`}
          style={actualSize && !touch && size.w ? { width: size.w / dpr, height: size.h / dpr } : undefined}
          onPointerDown={(e) => { setPanel(null); setPeek(false); if (e.pointerType === 'touch') setTouch(true); }}>
          <video ref={video} autoPlay muted playsInline disablePictureInPicture
            onPlaying={() => setPicture(true)} onLoadedMetadata={measure} onResize={measure} />
          {touch && mode === 'pointer' && live && picture && info?.canInput !== false && (
            <div className="arrow" ref={arrow}><Arrow /></div>
          )}
        </div>
        {!(live && picture) && (
          <div className="cover" role="status">
            <p>{state === 'waiting' ? 'Đang gọi máy kia…' : live ? 'Đã nối, đang đợi hình…' : 'Đang nối hai máy…'}</p>
            {needTap && live && <button className="primary" onClick={() => void video.current!.play().then(() => setNeedTap(false), () => undefined)}>Chạm để xem hình</button>}
            {state === 'waiting' && slow && <p className="quiet">Nếu {host.name} đang hiện hộp thoại, bấm cho phép ở đó.</p>}
          </div>
        )}
        {state === 'unstable' && picture && <p className="float warn" role="status">Mạng chập chờn, đang giữ kết nối…</p>}
        {live && info?.canInput === false && <p className="float" role="status">Chỉ xem được. Máy kia chưa cấp quyền điều khiển chuột và bàn phím.</p>}
        {live && info?.canInput !== false && !info?.locked && info?.refused && <p className="float" role="status">Cửa sổ này chạy bằng quyền quản trị, nên Windows không nhận bấm và gõ từ xa. Các cửa sổ khác vẫn dùng bình thường.</p>}
        {live && info?.canInput !== false && info?.locked && <p className="float" role="status">Máy kia đang ở màn hình khoá, có thể không thấy hình hoặc không gõ được.</p>}
        {incoming !== null && (
          <div className="float low" role="status">Máy kia vừa sao chép.
            <button onClick={() => { const t = incoming; setIncoming(null); navigator.clipboard.writeText(t).then(() => say('Đã chép về máy này'), () => say('Trình duyệt không cho ghi clipboard')); focus(); }}>Chép về máy này</button>
            <button className="link" onClick={() => { setIncoming(null); focus(); }}>Bỏ qua</button>
          </div>
        )}
        {wide && homeHint && !typing && live && picture && panel === null && incoming === null && !toast && (
          <div className="float low" role="status">{HOME_TEXT}
            <button onClick={() => { setHomeHintSeen(); setHomeHint(false); }}>Đã hiểu</button>
          </div>
        )}
        {toast && incoming === null && <p className="float low" role="status">{toast}</p>}
      </div>
      {touch && live && wide && !peek && !typing && <FloatingButtons onKeyboard={info?.canInput === false ? null : () => { setPanel(null); api.openKeyboard(); }} onOpen={() => setPeek(true)} />}
      {softKeyboard}
    </div>
  );
}

function Stats({ stats }: { stats: LinkStats | null }) {
  if (!stats) return <span className="stats" />;
  const parts = [stats.rttMs !== null && `${stats.rttMs} ms`, stats.fps !== null && `${Math.round(stats.fps)} hình/giây`, stats.network && { lan: 'cùng mạng', internet: 'nối thẳng qua internet', relay: 'qua máy chủ' }[stats.network]].filter(Boolean);
  const more = [stats.width && `${stats.width}×${stats.height}`, stats.codec, stats.kbps !== null && `${stats.kbps} kbps`, stats.latencyMs !== null && `trễ hình khoảng ${stats.latencyMs} ms`].filter(Boolean);
  return <span className="stats" title={more.join(', ')}>{parts.join(', ')}</span>;
}

function TextPanel({ canType, canClip, sync, onSync, onType, onClip }: {
  canType: boolean; canClip: boolean; sync: boolean; onSync: (v: boolean) => void; onType: (t: string) => void; onClip: (t: string) => void;
}) {
  const [text, setText] = useState('');
  return (
    <div className="panel" role="group" aria-label="Gửi văn bản">
      <label>Soạn ở đây rồi gửi sang máy kia
        <textarea autoFocus rows={4} maxLength={MAX_CLIPBOARD} value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <div className="buttons">
        <button disabled={!text || !canClip} onClick={() => onClip(text)}>Đưa vào clipboard</button>
        <button className="primary" disabled={!text || !canType} onClick={() => onType(text)}>Gõ vào máy kia</button>
      </div>
      {canClip
        ? <label className="check"><input type="checkbox" checked={sync} onChange={(e) => onSync(e.target.checked)} />Đồng bộ clipboard khi sao chép và dán</label>
        : <p className="quiet">Máy kia đang tắt chia sẻ clipboard.</p>}
    </div>
  );
}
