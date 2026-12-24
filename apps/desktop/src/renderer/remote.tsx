import { APP_NAME, attachKeyboardMouse, IndexedDbStore, LRemoteClient, reasonText, SHORTCUTS, ViewerSession, type HostInfo, type LinkStats, type QualityMode, type ViewerState } from '@lremote/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { desktop } from './desktop-api.js';

const deviceId = new URLSearchParams(location.search).get('device')!;
const client = new LRemoteClient({ store: new IndexedDbStore('lremote', 'noidesk') });
const isMac = /Mac/.test(navigator.platform);

/** A machine in direct mode answers at once; longer than that means it is asking the person there. */
function Waiting() {
  const [long, setLong] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setLong(true), 2000);
    return () => clearTimeout(t);
  }, []);
  return <p>{long ? 'Đang chờ người ở máy kia bấm Cho phép…' : 'Đang gọi máy kia…'}</p>;
}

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
    // Start from the current content and send only what is copied after connecting.
    void desktop.readClipboard().then((t) => (lastClip.current = t));
    const send = async () => {
      const t = await desktop.readClipboard();
      if (t && t !== lastClip.current) { lastClip.current = t; session.sendClipboard(t); }
    };
    addEventListener('focus', send);
    return () => removeEventListener('focus', send);
  }, [state.state, session, info?.clipboard]);

  const [full, setFull] = useState(false);
  const [top, setTop] = useState(0);
  const [barShown, setBarShown] = useState(false);
  const toggleFull = useCallback(async (on: boolean) => {
    if (isMac) {
      setTop(await desktop.macFullscreen(on));
      setFull(on);
    } else if (!on) await document.exitFullscreen().catch(() => undefined);
    else {
      await document.documentElement.requestFullscreen().catch(() => undefined);
      if (!document.fullscreenElement) return;
      // In full screen, Alt+Tab, the Windows key and so on go to the other machine too.
      await (navigator as unknown as { keyboard?: { lock(): Promise<void> } }).keyboard?.lock().catch(() => undefined);
    }
    stage.current?.focus();
  }, []);
  useEffect(() => {
    const change = () => !isMac && setFull(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', change);
    return () => document.removeEventListener('fullscreenchange', change);
  }, []);
  // The keyboard way out, kept on this machine: Ctrl+Alt+Enter, Control+Option+Enter on a Mac.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!e.ctrlKey || !e.altKey || e.code !== 'Enter') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.type === 'keydown' && !e.repeat) void toggleFull(isMac ? !full : !document.fullscreenElement);
    };
    addEventListener('keydown', key, true);
    addEventListener('keyup', key, true);
    return () => { removeEventListener('keydown', key, true); removeEventListener('keyup', key, true); };
  }, [full, toggleFull]);
  // The toolbar hides and returns when the pointer rests at the top edge. The pause matters: the other machine's menus are up there too.
  useEffect(() => {
    if (!full) return setBarShown(false);
    setBarShown(true);
    let hide: ReturnType<typeof setTimeout> | undefined = setTimeout(() => setBarShown(false), 3000);
    let show: ReturnType<typeof setTimeout> | undefined;
    const move = (e: PointerEvent) => {
      const overBar = !!(e.target as Element).closest?.('.bar');
      if (e.clientY <= 1 && !e.buttons) show ??= setTimeout(() => { setBarShown(true); clearTimeout(hide); hide = undefined; }, 350);
      else {
        clearTimeout(show);
        show = undefined;
      }
      if (overBar) {
        clearTimeout(hide);
        hide = undefined;
      } else if (e.clientY > top + 70) hide ??= setTimeout(() => setBarShown(false), 400);
    };
    addEventListener('pointermove', move, true);
    return () => { removeEventListener('pointermove', move, true); clearTimeout(hide); clearTimeout(show); };
  }, [full, top]);

  const hostMac = info?.platform === 'mac';
  const combos = SHORTCUTS[hostMac ? 'mac' : 'windows'];
  const live = state.state === 'connected' || state.state === 'unstable';
  const send = (codes: string[]) => {
    if (!session) return;
    // Buttons always send the other machine's real keys, without swapping Cmd and Ctrl.
    session.swapModifiers = false;
    session.combo(...codes);
    session.swapModifiers = swap;
    stage.current?.focus();
  };

  return (
    <>
      <div className={`bar ${full ? 'float' : ''} ${!full || barShown || !live ? '' : 'away'}`} style={full ? { top } : undefined}>
        {info && info.displays.length > 1 && <select aria-label="Màn hình" value={info.active} onChange={(e) => session?.setDisplay(e.target.value)}>{info.displays.map((d) => <option key={d.id} value={d.id}>{d.label} ({d.width}×{d.height})</option>)}</select>}
        <select aria-label="Chất lượng" disabled={!live} value={quality} onChange={(e) => { const q = e.target.value as QualityMode; setQuality(q); session?.setQuality(q); }}><option value="auto">Tự động</option><option value="sharp">Nét chữ</option><option value="smooth">Mượt</option></select>
        <select aria-label="Gửi phím" disabled={!live} value="" onChange={(e) => send(combos[Number(e.target.value)]!.codes)}><option value="" disabled>Gửi phím…</option>{combos.map((c, i) => <option key={c.label} value={i}>{c.label}</option>)}</select>
        {info && hostMac !== isMac && <button aria-pressed={swap} title="Bật: Ctrl+C ở máy này thành ⌘C ở Mac và ngược lại, Alt+Tab thành ⌘Tab. Tắt: gửi đúng phím bạn bấm." onClick={() => setSwap(!swap)}>{swap ? 'Cmd ⇄ Ctrl: bật' : 'Cmd ⇄ Ctrl: tắt'}</button>}
        <button disabled={!live && !full} title={isMac ? 'Control + Option + Enter' : 'Ctrl + Alt + Enter'} onClick={() => void toggleFull(!full)}>{full ? 'Thoát toàn màn hình' : 'Toàn màn hình'}</button>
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
      {live && info && !info.canInput && <div className="note">Máy kia chưa cấp quyền Trợ năng cho {APP_NAME} nên bạn chỉ xem được.</div>}
      {live && !info?.locked && info?.refused && <div className="note">Cửa sổ này chạy bằng quyền quản trị, nên Windows không nhận bấm và gõ từ xa. Các cửa sổ khác vẫn dùng bình thường.</div>}
      {live && info?.locked && <div className="note">Máy kia đang ở màn hình khoá. Bản này có thể không thấy hoặc không gõ được vào đó.</div>}
      {full && live && barShown && <div className="tip" style={{ top: top + 56 }}>Giữ chuột ở mép trên để hiện thanh này. {isMac ? 'Control + Option + Enter' : 'Ctrl + Alt + Enter'} để thoát.</div>}
      <div ref={stage} tabIndex={0} className={`stage ${live ? 'live' : ''}`}>
        <video ref={video} autoPlay muted playsInline />
        {state.state !== 'connected' && <div className="over"><div>
          {state.state === 'waiting' && <Waiting />}
          {state.state === 'connecting' && <p>Đang kết nối…</p>}
          {state.state === 'unstable' && <p>Mạng chập chờn, đang nối lại…</p>}
          {state.state === 'ended' && <><p>{state.reason === 'viewer-ended' ? 'Đã kết thúc.' : reasonText(state.reason)}</p><button className="primary" onClick={() => void connect()}>Kết nối lại</button></>}
        </div></div>}
      </div>
    </>
  );
}
createRoot(document.getElementById('root')!).render(<Remote />);
