import {
  attachKeyboardMouse, MAX_CLIPBOARD, reasonText, ViewerSession,
  type DeviceView, type HostInfo, type LinkStats, type NoiDeskClient, type QualityMode, type ViewerState,
} from '@noidesk/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText, viewerIsMac } from './env.js';
import { attachPaste } from './paste.js';

const REASONS: Record<string, string> = {
  'link-lost': 'Mất kết nối tới máy chủ trong lúc chờ. Kiểm tra mạng rồi kết nối lại.',
  device_pending: 'Trình duyệt này chưa được duyệt.',
  timeout: 'Máy kia không trả lời hoặc không ai bấm đồng ý.',
};
const why = (r: string) => REASONS[r] ?? reasonText(r);
const HINTS: Record<string, string> = {
  denied: 'Nếu bấm nhầm, bạn có thể gửi lại yêu cầu.',
  'no-permission': 'Mở NoiDesk trên máy đó và cấp quyền ghi màn hình.',
};
/** Chờ người ở máy kia lâu nhất chừng này. App máy tính tự báo hết giờ sớm hơn. */
const WAIT_MS = 120_000;

interface KeyboardLock { lock?(codes?: string[]): Promise<void>; unlock?(): void }
const keyboard = (navigator as { keyboard?: KeyboardLock }).keyboard;

/** Phím mà trình duyệt hoặc hệ điều hành bên này thường giữ lại, tính theo phím thật của máy kia. */
const SHORTCUTS: Record<'mac' | 'windows', [string, ...string[]][]> = {
  windows: [['Phím Windows', 'MetaLeft'], ['Alt + Tab', 'AltLeft', 'Tab'], ['Alt + F4', 'AltLeft', 'F4'], ['Trình quản lý tác vụ', 'ControlLeft', 'ShiftLeft', 'Escape'],
    ['Hiện màn hình nền', 'MetaLeft', 'KeyD'], ['Ctrl + W', 'ControlLeft', 'KeyW'], ['Ctrl + T', 'ControlLeft', 'KeyT'], ['Esc', 'Escape']],
  mac: [['Spotlight', 'MetaLeft', 'Space'], ['Cmd + Tab', 'MetaLeft', 'Tab'], ['Cmd + Q', 'MetaLeft', 'KeyQ'], ['Mission Control', 'ControlLeft', 'ArrowUp'],
    ['Buộc thoát ứng dụng', 'MetaLeft', 'AltLeft', 'Escape'], ['Cmd + W', 'MetaLeft', 'KeyW'], ['Cmd + T', 'MetaLeft', 'KeyT'], ['Esc', 'Escape']],
};

type Panel = 'keys' | 'text' | null;

export function SessionScreen({ client, host, onClose }: { client: NoiDeskClient; host: DeviceView; onClose: () => void }) {
  const [attempt, setAttempt] = useState(0);
  return <Session key={attempt} client={client} host={host} onClose={onClose} onRetry={() => setAttempt((n) => n + 1)} />;
}

function Session({ client, host, onClose, onRetry }: { client: NoiDeskClient; host: DeviceView; onClose: () => void; onRetry: () => void }) {
  const [session] = useState(() => new ViewerSession(client, host, { viewerIsMac }));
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
  const [swap, setSwap] = useState(true);
  const [incoming, setIncoming] = useState<string | null>(null);
  const [toast, setToast] = useState('');
  const [full, setFull] = useState(false);
  const [barOpen, setBarOpen] = useState(true);

  const root = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const sync = useRef(true);
  sync.current = syncClip;
  // Giữ trong ref: nếu để onClose vào danh sách phụ thuộc, App vẽ lại là phiên bị ngắt.
  const close = useRef(onClose);
  close.current = onClose;

  const focus = useCallback(() => surface.current?.focus({ preventScroll: true }), []);
  const say = useCallback((t: string) => setToast(t), []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    const v = video.current!;
    let last: ViewerState = 'waiting';
    const waitTimer = setTimeout(() => last === 'waiting' && session.end('timeout'), WAIT_MS);
    const off = [
      session.on('state', ({ state: s, reason }) => {
        last = s;
        setState(s);
        if (s !== 'ended') return;
        setPanel(null);
        if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
        if (reason === 'viewer-ended') close.current();
        else setEnded(why(reason ?? '') || 'Phiên đã kết thúc.');
      }),
      session.on('stream', (st) => {
        v.srcObject = st;
        void v.play().catch(() => undefined);
      }),
      session.on('info', setInfo),
      session.on('stats', setStats),
      session.on('clipboard', (text) => {
        if (!sync.current) return;
        // Firefox và Safari chỉ cho ghi ngay sau một cú bấm, nên khi bị từ chối thì đưa nút để người dùng tự chép.
        navigator.clipboard.writeText(text).then(() => {
          setIncoming(null);
          say('Đã chép clipboard từ máy kia');
        }, () => setIncoming(text));
      }),
      // Máy chủ bỏ phiên chưa nối xong khi kênh tin đứt và không báo lại cho bên này.
      client.on('link', (l) => l !== 'online' && last === 'waiting' && session.end('link-lost')),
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
      setBarOpen(!on);
      // Chrome và Edge: ở chế độ toàn màn hình thì nhận được cả phím Windows, Alt+Tab, Esc.
      if (on) void keyboard?.lock?.().catch(() => undefined);
      else keyboard?.unlock?.();
      focus();
    };
    window.addEventListener('beforeunload', guard);
    window.addEventListener('pagehide', leave);
    document.addEventListener('fullscreenchange', onFull);
    return () => {
      clearTimeout(waitTimer);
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
  }, [picture, focus]);

  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else root.current?.requestFullscreen().catch(() => say('Trình duyệt không cho mở toàn màn hình'));
  };
  const combo = (codes: string[]) => {
    const keep = session.swapModifiers;
    session.swapModifiers = false; // Danh sách này đã ghi đúng phím của máy kia.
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

  const live = state === 'connected' || state === 'unstable';
  const hostIsMac = info?.platform === 'mac';
  const dpr = window.devicePixelRatio || 1;
  return (
    <div className={`session ${full ? 'full' : ''}`} ref={root}>
      {full && !barOpen && <button className="handle" aria-label="Mở thanh công cụ" onClick={() => setBarOpen(true)}><span aria-hidden="true" /></button>}
      {barOpen && (
        <div className="bar" role="toolbar" aria-label="Phiên điều khiển">
          <strong title={host.name}>{host.name}</strong>
          {live && (
            <>
              {info && info.displays.length > 1 && (
                <select aria-label="Màn hình" value={info.active} onChange={(e) => { session.setDisplay(e.target.value); focus(); }}>
                  {info.displays.map((d) => <option key={d.id} value={d.id}>{d.label} ({d.width}×{d.height})</option>)}
                </select>
              )}
              <select aria-label="Chất lượng hình" value={quality} onChange={(e) => { const m = e.target.value as QualityMode; setQuality(m); session.setQuality(m); focus(); }}>
                <option value="auto">Hình tự động</option>
                <option value="sharp">Ưu tiên nét</option>
                <option value="smooth">Ưu tiên mượt</option>
              </select>
              <button aria-pressed={actualSize} onClick={() => { setActualSize(!actualSize); focus(); }}>{actualSize ? 'Vừa cửa sổ' : 'Cỡ thật'}</button>
              <button aria-expanded={panel === 'keys'} disabled={info?.canInput === false} onClick={() => setPanel(panel === 'keys' ? null : 'keys')}>Phím</button>
              <button aria-expanded={panel === 'text'} onClick={() => setPanel(panel === 'text' ? null : 'text')}>Văn bản</button>
              <button onClick={toggleFull}>{full ? 'Thu nhỏ' : 'Toàn màn hình'}</button>
              <Stats stats={stats} />
            </>
          )}
          {full && <button onClick={() => { setBarOpen(false); setPanel(null); focus(); }}>Ẩn thanh</button>}
          <button className="danger" onClick={() => session.end()}>{live ? 'Ngắt' : 'Huỷ'}</button>
        </div>
      )}

      {barOpen && panel === 'keys' && (
        <div className="panel" role="group" aria-label="Gửi phím">
          <div className="grid">{SHORTCUTS[hostIsMac ? 'mac' : 'windows'].map(([label, ...codes]) => <button key={label} onClick={() => combo(codes)}>{label}</button>)}</div>
          {info && viewerIsMac !== hostIsMac && (
            <label className="check"><input type="checkbox" checked={swap} onChange={(e) => { setSwap(e.target.checked); session.swapModifiers = e.target.checked; }} />Đổi Cmd và Ctrl giữa hai máy</label>
          )}
        </div>
      )}
      {barOpen && panel === 'text' && (
        <TextPanel canType={info?.canInput !== false} canClip={info?.clipboard === true} sync={syncClip} onSync={setSyncClip}
          onType={(t) => { session.text(t); setPanel(null); focus(); }}
          onClip={(t) => { session.sendClipboard(t); say('Đã đưa vào clipboard máy kia'); setPanel(null); focus(); }} />
      )}

      <div className={`stage ${actualSize ? 'actual' : ''}`} ref={stage}>
        <div className="surface" ref={surface} tabIndex={0} role="application" aria-label={`Màn hình của ${host.name}`}
          style={actualSize && size.w ? { width: size.w / dpr, height: size.h / dpr } : undefined}
          onPointerDown={(e) => { setPanel(null); if (e.pointerType === 'touch') say('Bản web chưa điều khiển được bằng cảm ứng. Hãy dùng chuột.'); }}>
          <video ref={video} autoPlay muted playsInline disablePictureInPicture
            onPlaying={() => setPicture(true)} onResize={(e) => setSize({ w: e.currentTarget.videoWidth, h: e.currentTarget.videoHeight })} />
        </div>
        {!(live && picture) && (
          <div className="cover" role="status">
            <p>{state === 'waiting' ? 'Đang chờ máy kia đồng ý…' : live ? 'Đã nối, đang đợi hình…' : 'Đang nối hai máy…'}</p>
            {state === 'waiting' && <p className="quiet">Nếu có hộp thoại trên {host.name}, bấm đồng ý ở đó.</p>}
          </div>
        )}
        {state === 'unstable' && picture && <p className="float warn" role="status">Mạng chập chờn, đang giữ kết nối…</p>}
        {live && info?.canInput === false && <p className="float" role="status">Chỉ xem được. Máy kia chưa cấp quyền điều khiển chuột và bàn phím.</p>}
        {incoming !== null && (
          <div className="float low" role="status">Máy kia vừa sao chép.
            <button onClick={() => { const t = incoming; setIncoming(null); navigator.clipboard.writeText(t).then(() => say('Đã chép về máy này'), () => say('Trình duyệt không cho ghi clipboard')); focus(); }}>Chép về máy này</button>
            <button className="link" onClick={() => { setIncoming(null); focus(); }}>Bỏ qua</button>
          </div>
        )}
        {toast && incoming === null && <p className="float low" role="status">{toast}</p>}
      </div>
    </div>
  );
}

function Stats({ stats }: { stats: LinkStats | null }) {
  if (!stats) return <span className="stats" />;
  const parts = [stats.rttMs !== null && `${stats.rttMs} ms`, stats.fps !== null && `${Math.round(stats.fps)} hình/giây`, stats.route && (stats.route === 'relay' ? 'qua máy chủ' : 'nối thẳng')].filter(Boolean);
  const more = [stats.width && `${stats.width}×${stats.height}`, stats.codec, stats.kbps !== null && `${stats.kbps} kbps`].filter(Boolean);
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
