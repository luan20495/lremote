import { attachKeyboardMouse, IndexedDbStore, NoiDeskClient, reasonText, ViewerSession, type HostInfo, type LinkStats, type QualityMode, type ViewerState } from '@noidesk/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { desktop } from './desktop-api.js';

const deviceId = new URLSearchParams(location.search).get('device')!;
const client = new NoiDeskClient({ store: new IndexedDbStore() });
const isMac = /Mac/.test(navigator.platform);

/** Các tổ hợp mà hệ điều hành ở máy này hay giữ lại, không gửi sang được bằng bàn phím. */
const COMBOS: Record<'mac' | 'other', [string, string[]][]> = {
  mac: [['Spotlight', ['MetaLeft', 'Space']], ['Đổi ứng dụng', ['MetaLeft', 'Tab']], ['Mission Control', ['ControlLeft', 'ArrowUp']], ['Buộc thoát', ['MetaLeft', 'AltLeft', 'Escape']], ['Khoá máy', ['ControlLeft', 'MetaLeft', 'KeyQ']]],
  other: [['Phím Windows', ['MetaLeft']], ['Alt + Tab', ['AltLeft', 'Tab']], ['Quản lý tác vụ', ['ControlLeft', 'ShiftLeft', 'Escape']], ['Hiện màn hình nền', ['MetaLeft', 'KeyD']], ['Alt + F4', ['AltLeft', 'F4']]],
};

function Remote() {
  const stage = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [session, setSession] = useState<ViewerSession | null>(null);
  const [state, setState] = useState<{ state: ViewerState; reason?: string }>({ state: 'waiting' });
  const [info, setInfo] = useState<HostInfo | null>(null);
  const [stats, setStats] = useState<LinkStats | null>(null);
  const [quality, setQuality] = useState<QualityMode>('auto');
  const [swap, setSwap] = useState(true);
  const lastClip = useRef('');

  const connect = useCallback(async () => {
    setInfo(null);
    setState({ state: 'waiting' });
    try {
      if (!client.identity) await client.restore();
      client.connect();
      const host = (await client.devices()).find((d) => d.id === deviceId);
      if (!host) return setState({ state: 'ended', reason: 'host_offline' });
      const s = new ViewerSession(client, host, { viewerIsMac: isMac });
      s.on('state', setState);
      s.on('info', setInfo);
      s.on('stats', setStats);
      s.on('stream', (st) => video.current && (video.current.srcObject = st));
      s.on('clipboard', (t) => { lastClip.current = t; void desktop.writeClipboard(t); });
      setSession(s);
      (window as unknown as { session: ViewerSession }).session = s;
      await s.start();
    } catch {
      setState({ state: 'ended', reason: 'disconnected' });
    }
  }, []);

  useEffect(() => { void connect(); }, [connect]);
  useEffect(() => {
    if (!session || !stage.current || !video.current) return;
    const detach = attachKeyboardMouse(stage.current, video.current, session);
    const bye = () => session.end();
    addEventListener('beforeunload', bye);
    return () => { detach(); removeEventListener('beforeunload', bye); };
  }, [session]);
  useEffect(() => { if (session) session.swapModifiers = swap; }, [session, swap]);
  useEffect(() => {
    if (state.state !== 'connected' || !session || !info?.clipboard) return;
    stage.current?.focus();
    // Bắt đầu từ nội dung hiện có, chỉ gửi thứ được chép sau khi đã nối.
    void desktop.readClipboard().then((t) => (lastClip.current = t));
    const send = async () => {
      const t = await desktop.readClipboard();
      if (t && t !== lastClip.current) { lastClip.current = t; session.sendClipboard(t); }
    };
    addEventListener('focus', send);
    return () => removeEventListener('focus', send);
  }, [state.state, session, info?.clipboard]);

  const full = async () => {
    if (document.fullscreenElement) return document.exitFullscreen();
    await document.documentElement.requestFullscreen();
    // Toàn màn hình thì Alt+Tab, phím Windows... cũng đi sang máy kia.
    await (navigator as unknown as { keyboard?: { lock(): Promise<void> } }).keyboard?.lock().catch(() => undefined);
    stage.current?.focus();
  };
  const hostMac = info?.platform === 'mac';
  const combos = COMBOS[hostMac ? 'mac' : 'other'];
  const live = state.state === 'connected' || state.state === 'unstable';
  const send = (codes: string[]) => {
    if (!session) return;
    // Nút bấm luôn gửi đúng phím của máy kia, không qua bước đổi Cmd và Ctrl.
    session.swapModifiers = false;
    session.combo(...codes);
    session.swapModifiers = swap;
    stage.current?.focus();
  };

  return (
    <>
      <div className="bar">
        {info && info.displays.length > 1 && <select aria-label="Màn hình" value={info.active} onChange={(e) => session?.setDisplay(e.target.value)}>{info.displays.map((d) => <option key={d.id} value={d.id}>{d.label} ({d.width}×{d.height})</option>)}</select>}
        <select aria-label="Chất lượng" disabled={!live} value={quality} onChange={(e) => { const q = e.target.value as QualityMode; setQuality(q); session?.setQuality(q); }}><option value="auto">Tự động</option><option value="sharp">Nét chữ</option><option value="smooth">Mượt</option></select>
        <select aria-label="Gửi phím" disabled={!live} value="" onChange={(e) => send(combos[Number(e.target.value)]![1])}><option value="" disabled>Gửi phím…</option>{combos.map(([t], i) => <option key={t} value={i}>{t}</option>)}</select>
        {info && hostMac !== isMac && <button aria-pressed={swap} onClick={() => setSwap(!swap)}>{swap ? 'Cmd ⇄ Ctrl: bật' : 'Cmd ⇄ Ctrl: tắt'}</button>}
        <button disabled={!live} onClick={() => void full()}>Toàn màn hình</button>
        <button className="danger" disabled={state.state === 'ended'} onClick={() => session?.end()}>Kết thúc</button>
        <span className="stats">{live && stats && [
          stats.network && { lan: 'Cùng mạng', internet: 'Internet, nối thẳng', relay: 'Internet, qua máy chủ' }[stats.network],
          stats.fps != null && `${Math.round(stats.fps)} fps`,
          stats.rttMs != null && `mạng ${stats.rttMs} ms`,
          stats.latencyMs != null && `trễ khoảng ${Math.round(stats.latencyMs)} ms`,
          stats.kbps != null && `${(stats.kbps / 1000).toFixed(1)} Mb/s`,
          stats.codec && `${stats.codec}${stats.hardware ? ' phần cứng' : stats.hardware === false ? ' phần mềm' : ''}`,
        ].filter(Boolean).join(' · ')}</span>
      </div>
      {live && info && !info.canInput && <div className="note">Máy kia chưa cấp quyền Trợ năng cho NoiDesk nên bạn chỉ xem được.</div>}
      {live && info?.locked && <div className="note">Máy kia đang ở màn hình khoá. Bản này có thể không thấy hoặc không gõ được vào đó.</div>}
      <div ref={stage} tabIndex={0} className={`stage ${live ? 'live' : ''}`}>
        <video ref={video} autoPlay muted playsInline />
        {state.state !== 'connected' && <div className="over"><div>
          {state.state === 'waiting' && <p>Đang chờ máy kia đồng ý…</p>}
          {state.state === 'connecting' && <p>Đang kết nối…</p>}
          {state.state === 'unstable' && <p>Mạng chập chờn, đang nối lại…</p>}
          {state.state === 'ended' && <><p>{state.reason === 'viewer-ended' ? 'Đã kết thúc.' : reasonText(state.reason)}</p><button className="primary" onClick={() => void connect()}>Kết nối lại</button></>}
        </div></div>}
      </div>
    </>
  );
}
createRoot(document.getElementById('root')!).render(<Remote />);
