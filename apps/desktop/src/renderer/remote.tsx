import { ApiError, APP_NAME, attachKeyboardMouse, IndexedDbStore, LRemoteClient, mayReconnect, reasonText, REST_CHOICES, restMs, restText, savedRest, saveRest, SHORTCUTS, ViewerSession, type HostInfo, type LinkStats, type QualityMode, type Reach, type ViewerState } from '@lremote/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { desktop } from './desktop-api.js';

const deviceId = new URLSearchParams(location.search).get('device')!;
const client = new LRemoteClient({ store: new IndexedDbStore('lremote', 'noidesk') });
const isMac = /Mac/.test(navigator.platform);

/** Seconds before each try to connect again. It goes on for about ten minutes, then waits for a press. */
const RETRY_S = [1, 2, 4, 8, ...Array<number>(38).fill(15)];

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
  const [state, setState] = useState<{ state: ViewerState; reason?: string; cause?: string }>({ state: 'waiting' });
  const [info, setInfo] = useState<HostInfo | null>(null);
  const [stats, setStats] = useState<LinkStats | null>(null);
  const [quality, setQuality] = useState<QualityMode>('auto');
  const [swap, setSwap] = useState(true);
  const [rest, setRest] = useState(savedRest);
  const lastClip = useRef('');

  /** A session has worked since the person last pressed connect. */
  const worked = useRef(false);
  const [tries, setTries] = useState(0);
  const [serverLost, setServerLost] = useState(false);

  const connect = useCallback(async () => {
    setInfo(null);
    setState({ state: 'waiting' });
    try {
      if (!client.identity) await client.restore();
      client.connect();
      const host = (await client.devices()).find((d) => d.id === deviceId);
      if (!host) return setState({ state: 'ended', reason: 'host_offline' });
      const s = new ViewerSession(client, host, { viewerIsMac: isMac, drawCursor: true });
      s.on('state', setState);
      s.on('info', setInfo);
      s.on('stats', setStats);
      // The pointer here takes the shape of the one over there, so it moves without waiting for the picture.
      s.on('cursor', (c) => {
        const css = c && `image-set(url("${c.url}") ${c.scale}x) ${Math.round(c.x / c.scale)} ${Math.round(c.y / c.scale)}, default`;
        stage.current?.style.setProperty('--pointer', css ?? 'default');
      });
      s.on('stream', (st) => video.current && (video.current.srcObject = st));
      s.on('clipboard', (t) => { lastClip.current = t; void desktop.writeClipboard(t); });
      setSession(s);
      (window as unknown as { session: ViewerSession }).session = s;
      await s.start();
    } catch (e) {
      console.warn('connect:', e);
      setState({ state: 'ended', reason: e instanceof ApiError && e.code === 'network' ? 'offline' : 'disconnected' });
    }
  }, []);

  useEffect(() => { void connect(); }, [connect]);
  // Nobody chose to end it: connect again by itself, sooner when the network comes back.
  const retrying = state.state === 'ended' && worked.current && mayReconnect(state.reason) && tries < RETRY_S.length;
  useEffect(() => {
    if (state.state !== 'connected') return;
    worked.current = true;
    setTries(0);
  }, [state]);
  useEffect(() => {
    if (!retrying) return;
    const again = () => { off(); clearTimeout(timer); setTries((n) => n + 1); void connect(); };
    const off = client.on('network', again);
    const timer = setTimeout(again, RETRY_S[tries]! * 1000);
    return () => { off(); clearTimeout(timer); };
    // Not `tries`: again() changes it, and this must not start a second wait before the new session has begun.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [retrying, connect]);
  useEffect(() => {
    // Short gaps happen all the time and need no word.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      clearTimeout(timer);
      if (client.link === 'online') setServerLost(false);
      else timer = setTimeout(() => setServerLost(true), 4000);
    };
    look();
    const off = client.on('link', look);
    desktop.onResume(() => client.probe());
    return () => { off(); clearTimeout(timer); };
  }, []);
  const watching = state.state !== 'ended' || retrying;
  useEffect(() => { void desktop.watching(watching); }, [watching]);
  useEffect(() => {
    if (!session || !stage.current || !video.current) return;
    const detach = attachKeyboardMouse(stage.current, video.current, session);
    // The window may move to a faster or slower display.
    const rate = () => void desktop.refreshRate().then((hz) => session.setRefreshRate(hz));
    rate();
    const rateTimer = setInterval(rate, 5000);
    const offKeys = desktop.onKey((code, down) => session.key(code, down));
    const bye = () => session.end();
    addEventListener('beforeunload', bye);
    return () => { detach(); offKeys(); clearInterval(rateTimer); removeEventListener('beforeunload', bye); };
  }, [session]);
  useEffect(() => { if (session) session.swapModifiers = swap; }, [session, swap]);
  useEffect(() => { if (session) session.restAfter = restMs(rest); }, [session, rest]);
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

  const gb = (n: number) => (n / 1e9).toLocaleString('vi', { maximumFractionDigits: 2 });
  const numbers = live && stats ? [
    stats.pace !== 'full' && 'Đang nghỉ, chạm vào là chạy lại',
    stats.network && { lan: 'Cùng mạng', internet: 'Internet, nối thẳng', relay: 'Internet, qua máy chủ' }[stats.network],
    stats.fps != null && `${Math.round(stats.fps)} fps`,
    stats.rttMs != null && `mạng ${stats.rttMs} ms`,
    stats.latencyMs != null && `trễ khoảng ${Math.round(stats.latencyMs)} ms`,
    stats.kbps != null && `${(stats.kbps / 1000).toFixed(1)} Mb/s`,
    stats.codec && `${stats.codec}${stats.hardware ? ' phần cứng' : stats.hardware === false ? ' phần mềm' : ''}`,
  ].filter(Boolean).join(' · ') : '';

  const details = stats ? [
    stats.rttMinute && `mạng trong một phút qua: thấp nhất ${Math.round(stats.rttMinute[0])}, thường ${Math.round(stats.rttMinute[1])}, cao nhất ${Math.round(stats.rttMinute[2])} ms`,
    stats.width && `${stats.width}×${stats.height}`,
    stats.kbPerPicture != null && `mỗi hình ${stats.kbPerPicture} KB`,
    stats.keyFrames != null && `${stats.keyFrames} hình khoá`,
    stats.resent != null && `gửi lại ${Math.round(stats.resent * 100)}%`,
    stats.loss != null && `mất gói ${(stats.loss * 100).toFixed(1)}%`,
    stats.encodeMs != null && `mã hoá ${stats.encodeMs} ms`,
    stats.receiveMs != null && `nhận ${stats.receiveMs} ms`,
    stats.limitedBy === 'bandwidth' && 'mạng yếu nên đang giảm nét',
    stats.relayProtocol && `tới trạm chuyển tiếp bằng ${stats.relayProtocol.toUpperCase()}`,
    stats.encoder,
    stats.total && `phiên này ${gb(stats.total.bytes)} GB, cỡ ${gb(stats.total.perHour)} GB mỗi giờ`,
  ].filter(Boolean).join(' · ') : '';

  // One picture of this line has to be enough to see why two machines do not connect directly.
  const reach = (r: Reach) => `${{ open: 'không qua router', steady: 'router giữ cổng', shifting: 'router đổi cổng liên tục', none: 'không ra được bằng UDP' }[r.udp]}, IPv6 ${r.ipv6 ? 'có' : 'không'}`;
  const direct = stats?.network === 'relay' && stats.reach ? `chưa nối thẳng được. Máy này: ${reach(stats.reach.mine)}. Máy kia: ${reach(stats.reach.theirs)}` : '';

  return (
    <>
      <div className={`bar ${full ? 'float' : ''} ${!full || barShown || !live ? '' : 'away'}`} style={full ? { top } : undefined}>
        {info && info.displays.length > 1 && <select aria-label="Màn hình" value={info.active} onChange={(e) => session?.setDisplay(e.target.value)}>{info.displays.map((d) => <option key={d.id} value={d.id}>{d.label} ({d.width}×{d.height})</option>)}</select>}
        <select aria-label="Chất lượng" disabled={!live} value={quality} onChange={(e) => { const q = e.target.value as QualityMode; setQuality(q); session?.setQuality(q); }}><option value="auto">Tự động</option><option value="sharp">Nét chữ</option><option value="smooth">Mượt</option></select>
        <select aria-label="Gửi phím" disabled={!live} value="" onChange={(e) => send(combos[Number(e.target.value)]!.codes)}><option value="" disabled>Gửi phím…</option>{combos.map((c, i) => <option key={c.label} value={i}>{c.label}</option>)}</select>
        {info && hostMac !== isMac && <button aria-pressed={swap} title="Bật: Ctrl+C ở máy này thành ⌘C ở Mac và ngược lại, Alt+Tab thành ⌘Tab. Tắt: gửi đúng phím bạn bấm." onClick={() => setSwap(!swap)}>{swap ? 'Cmd ⇄ Ctrl: bật' : 'Cmd ⇄ Ctrl: tắt'}</button>}
        <select aria-label="Tiết kiệm khi không dùng" title="Không chạm chuột hay phím trong thời gian này thì máy kia chỉ gửi vài hình mỗi giây, và ngừng gửi hình khi cửa sổ này bị thu nhỏ hoặc che hết. Chạm vào là chạy lại ngay. Vĩnh viễn: luôn gửi đủ, hợp khi xem video." value={String(rest)} onChange={(e) => { const v = REST_CHOICES.find((x) => String(x) === e.target.value)!; setRest(v); saveRest(v); stage.current?.focus(); }}>{REST_CHOICES.map((v) => <option key={String(v)} value={String(v)}>{v === null ? 'Giữ đủ hình: Vĩnh viễn' : `Tự nghỉ sau ${restText(v)}`}</option>)}</select>
        <button disabled={!live && !full} title={isMac ? 'Control + Option + Enter' : 'Ctrl + Alt + Enter'} onClick={() => void toggleFull(!full)}>{full ? 'Thoát toàn màn hình' : 'Toàn màn hình'}</button>
        <button className="danger" disabled={state.state === 'ended'} onClick={() => session?.end()}>Kết thúc</button>
        <span className="stats" title={numbers && [numbers, details, direct].filter(Boolean).join('\n')}>{numbers}</span>
      </div>
      {live && serverLost && <div className="note">Đang mất đường tới máy chủ {APP_NAME}. Phiên này vẫn chạy, còn đường tới máy chủ sẽ tự nối lại.</div>}
      {live && info && !info.canInput && <div className="note">Máy kia chưa cấp quyền Trợ năng cho {APP_NAME} nên bạn chỉ xem được.</div>}
      {live && !info?.locked && info?.refused && <div className="note">Trên máy kia có cửa sổ quản trị ở trước, nên Windows chặn chuột và phím từ xa ở mọi cửa sổ. Để dùng được luôn: tại máy kia, mở {APP_NAME}, vào Cài đặt và bật “Điều khiển cả cửa sổ quản trị và màn hình khoá”. Tạm thời thì đóng hoặc thu nhỏ cửa sổ đó tại máy kia.</div>}
      {live && info?.locked && <div className="note">Máy kia đang ở màn hình khoá{info.platform === 'windows' ? `. Muốn mở khoá từ đây: tại máy kia, mở ${APP_NAME}, vào Cài đặt và bật “Điều khiển cả cửa sổ quản trị và màn hình khoá”.` : ', có thể không thấy hoặc không gõ được vào đó.'}</div>}
      {full && live && barShown && <div className="tip" style={{ top: top + 56 }}>Giữ chuột ở mép trên để hiện thanh này. {isMac ? 'Control + Option + Enter' : 'Ctrl + Alt + Enter'} để thoát.</div>}
      <div ref={stage} tabIndex={0} className={`stage ${live ? 'live' : ''}`}>
        <video ref={video} autoPlay muted playsInline />
        {state.state !== 'connected' && <div className="over"><div>
          {state.state === 'waiting' && <Waiting />}
          {state.state === 'connecting' && <p>Đang kết nối…</p>}
          {state.state === 'unstable' && <p>Mạng chập chờn, đang nối lại…</p>}
          {state.state === 'ended' && <><p>{state.reason === 'viewer-ended' ? 'Đã kết thúc.' : reasonText(state.cause ?? state.reason)}</p>{retrying && <p>Đang tự nối lại…</p>}<button className="primary" onClick={() => { setTries(0); void connect(); }}>{retrying ? 'Nối lại ngay' : 'Kết nối lại'}</button></>}
        </div></div>}
      </div>
    </>
  );
}
createRoot(document.getElementById('root')!).render(<Remote />);
