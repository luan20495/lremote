import {
  attachKeyboardMouse, MAX_LONG_TEXT, REST_CHOICES, restMs, restText, savedRest, saveRest, ViewerSession,
  type DeviceView, type HostInfo, type LRemoteClient, type QualityMode, type ViewerState,
} from '@lremote/core';
import type { Mode } from '@lremote/core/touch';
import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText, isTablet, needsHomeScreen, touchFirst, viewerIsMac } from './env.js';
import { Bolt, Close, Computer, Expand, FileIcon, Finger, Keys, More, Mouse, Shrink, Sliders, Text, Up } from './icons.js';
import { attachPaste } from './paste.js';
import { FilesPanel, takeFile, useFiles } from './session/files.js';
import { useRefreshRate, useSideways, useSlow, useToast, useVisibleHeight, useWakeLock } from './session/hooks.js';
import { HOME_TEXT, KeysPanel, Stats, TextPanel } from './session/panels.js';
import { HINTS, LINK_MS, RETRY, WAIT_MS, why } from './session/reasons.js';
import { WhoIsThere, type Question } from './session/who.js';
import { useTouch } from './touch/layer.js';
import { Arrow, FloatingButtons, Guide } from './touch/parts.js';
import { guideSeen, homeHintSeen, savedMode, savedSwap, saveMode, saveSwap, setGuideSeen, setHomeHintSeen } from './touch/prefs.js';
import { Group, Spinner } from './ui.js';

interface KeyboardLock { lock?(codes?: string[]): Promise<void>; unlock?(): void }
const keyboard = (navigator as { keyboard?: KeyboardLock }).keyboard;

type Panel = 'keys' | 'text' | 'files' | 'more' | 'guide' | null;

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
  const [who, setWho] = useState<Question | null>(null);
  const [session] = useState(() => Object.assign(new ViewerSession(client, host, { viewerIsMac, drawCursor: true, takeFile, whoIsThere: (s, challenge) => new Promise((answer) => setWho({ session: s, challenge, answer: (a) => { setWho(null); answer(a); } })) }), { swapModifiers: savedSwap(), restAfter: restMs(savedRest()) }));
  const [state, setState] = useState<ViewerState>('waiting');
  const [ended, setEnded] = useState('');
  const [info, setInfo] = useState<HostInfo | null>(null);
  const [picture, setPicture] = useState(false);
  const [panel, setPanel] = useState<Panel>(null);
  const [quality, setQuality] = useState<QualityMode>('auto');
  const [actualSize, setActualSize] = useState(false);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [syncClip, setSyncClip] = useState(true);
  const [swap, setSwap] = useState(savedSwap);
  const [rest, setRest] = useState(savedRest);
  const [incoming, setIncoming] = useState<string | null>(null);
  const [toast, say] = useToast();
  const files = useFiles(session);
  const [full, setFull] = useState(false);
  const [barOpen, setBarOpen] = useState(true);
  const [touch, setTouch] = useState(touchFirst);
  const [mode, setMode] = useState<Mode>(() => savedMode(isTablet));
  const [needTap, setNeedTap] = useState(false);
  // Full screen on touch devices: the picture fills the page and the toolbar appears only on request (peek).
  const [wide, setWide] = useState(false);
  const [peek, setPeek] = useState(false);
  const [homeHint, setHomeHint] = useState(() => needsHomeScreen && !homeHintSeen());
  const slow = useSlow(state === 'waiting');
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
  useEffect(() => {
    if (blocked) say('Bấm Ngắt khi muốn rời phiên');
  }, [blocked, say]);

  const running = state === 'connected' || state === 'unstable';
  useVisibleHeight(root, touch);
  useWakeLock(running && touch);
  useRefreshRate(session, running && picture);
  useSideways(touch, useCallback((flat: boolean) => {
    setWide(flat);
    setPeek(false);
  }, []));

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
      // With a mouse, the pointer here takes the shape of the one over there, and moves without waiting for the picture.
      session.on('cursor', (c) => surface.current?.style.setProperty('--pointer', c ? `image-set(url("${c.url}") ${c.scale}x) ${Math.round(c.x / c.scale)} ${Math.round(c.y / c.scale)}, default` : 'default')),
      session.on('clipboard', (text) => {
        if (!sync.current) return;
        // Firefox and Safari allow writing only right after a click, so when refused, offer a button to copy.
        navigator.clipboard.writeText(text).then(() => {
          setIncoming(null);
          say('Đã chép clipboard từ máy kia');
        }, () => setIncoming(text));
      }),
      session.on('clipboardLong', (n) => say(`Đoạn chữ vừa chép ở máy kia dài ${n.toLocaleString('vi')} ký tự, quá mức. Lưu thành file rồi gửi.`)),
      session.on('files', (f) => f.on('sending', (x) => say({ moving: 'Đang chép đoạn chữ dài sang máy kia, đợi xong rồi hãy dán', done: 'Đã chép xong đoạn chữ sang máy kia', failed: 'Chưa chép được đoạn chữ dài' }[x]))),
      client.on('link', (l) => {
        clearTimeout(lostTimer);
        if (l !== 'online') lostTimer = setTimeout(() => last === 'waiting' && session.end('link-lost'), LINK_MS);
      }),
      attachKeyboardMouse(surface.current!, v, session),
      attachPaste(stage.current!, session, () => sync.current && session.info?.clipboard === true),
    ];
    session.start().catch((e: unknown) => {
      if (last === 'ended') return;
      // It never began. Left open, its clean-up would count as an end by the person.
      session.end('disconnected');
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
      <main className="narrow ended">
        <span className="tile"><Computer size={32} /></span>
        <h1>{host.name}</h1>
        <p role="alert">{ended}</p>
        {Object.entries(HINTS).map(([r, t]) => ended === why(r) && <p key={r} className="quiet">{t}</p>)}
        <div className="stacked"><button className="primary" autoFocus onClick={onRetry}>Kết nối lại</button><button onClick={() => { session.end(); onClose(); }}>Về danh sách</button></div>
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
    if (!session.sendClipboard(t)) say(t.length > MAX_LONG_TEXT ? 'Đoạn chữ quá dài. Lưu thành file rồi gửi.' : 'Máy kia cần bản LRemote mới hơn mới nhận được đoạn dài như vậy');
    else if (!session.files?.busy) say('Đã đưa vào clipboard máy kia');
    setPanel(null);
    focus();
  };
  const switchMode = (next: Mode) => {
    setMode(next);
    saveMode(next);
    if (next === 'pointer') api.center();
  };
  const displays = info && info.displays.length > 1 ? info : null;
  const displayPicker = displays && (
    <select aria-label="Màn hình" value={displays.active} onChange={(e) => { session.setDisplay(e.target.value); focus(); }}>
      {displays.displays.map((d) => <option key={d.id} value={d.id}>{d.label} ({d.width}×{d.height})</option>)}
    </select>
  );
  const settings = (
    <>
      <li className="field"><span aria-hidden="true">Chất lượng hình</span>
        <select aria-label="Chất lượng hình" value={quality} onChange={(e) => { const m = e.target.value as QualityMode; setQuality(m); session.setQuality(m); }}>
          <option value="auto">Tự động</option>
          <option value="sharp">Ưu tiên nét</option>
          <option value="smooth">Ưu tiên mượt</option>
        </select>
      </li>
      <li className="field"><span aria-hidden="true">Giữ đủ hình</span>
        <select aria-label="Giữ đủ hình" value={String(rest)} onChange={(e) => {
          const v = REST_CHOICES.find((x) => String(x) === e.target.value)!;
          setRest(v);
          saveRest(v);
          session.restAfter = restMs(v);
        }}>
          {REST_CHOICES.map((v) => <option key={String(v)} value={String(v)}>{restText(v)}</option>)}
        </select>
      </li>
    </>
  );
  const restNote = 'Quá thời gian giữ đủ hình mà không chạm gì, máy kia chỉ gửi vài hình mỗi giây để tiết kiệm mạng. Chạm vào là chạy lại ngay.';
  const toggle = (p: Panel) => () => setPanel(panel === p ? null : p);
  const mute = info?.canInput === false;
  const showBar = touch ? !wide || peek || !live : barOpen;
  const dpr = window.devicePixelRatio || 1;
  return (
    <div className={`session ${full ? 'full' : ''} ${touch ? 'touch' : ''} ${touch && wide ? 'immersive' : ''} ${typing ? 'typing' : ''}`} ref={root}>
      {full && !touch && !barOpen && <button className="handle" aria-label="Mở thanh công cụ" onClick={() => setBarOpen(true)}><span aria-hidden="true" /></button>}
      {showBar && !(touch && typing) && (
        <div className="bar" role="toolbar" aria-label="Phiên điều khiển">
          {!(touch && live) && <span className="name"><strong title={host.name}>{host.name}</strong>{live && <Stats session={session} />}</span>}
          {live && touch && (
            <>
              <button disabled={mute} onClick={() => { setPanel(null); api.openKeyboard(); }}><Keys /><span>Bàn phím</span></button>
              <button aria-expanded={panel === 'keys'} disabled={mute} onClick={toggle('keys')}><Bolt /><span>Phím tắt</span></button>
              <button disabled={mute} onClick={() => {
                const next = mode === 'pointer' ? 'touch' : 'pointer';
                switchMode(next);
                say(next === 'pointer' ? 'Chế độ chuột: vuốt để đưa con trỏ, chạm để bấm' : 'Chế độ cảm ứng: chạm đâu bấm đó, giữ để bấm chuột phải');
              }} aria-label={mode === 'pointer' ? 'Chuột: đang bật, đổi sang cảm ứng' : 'Cảm ứng: đang bật, đổi sang chuột'}>{mode === 'pointer' ? <Mouse /> : <Finger />}<span>{mode === 'pointer' ? 'Chuột' : 'Cảm ứng'}</span></button>
              <button aria-label={wide ? 'Thu nhỏ, thoát toàn màn hình' : 'Phóng to toàn màn hình'} onClick={toggleWide}>{wide ? <Shrink /> : <Expand />}<span>{wide ? 'Thu nhỏ' : 'Phóng to'}</span></button>
              <button aria-expanded={panel === 'more'} onClick={toggle('more')}><More /><span>Thêm</span></button>
            </>
          )}
          {live && !touch && (
            <>
              {displayPicker}
              <button aria-expanded={panel === 'keys'} disabled={mute} onClick={toggle('keys')} title="Phím tắt"><Bolt size={20} /><span>Phím tắt</span></button>
              <button aria-expanded={panel === 'text'} onClick={toggle('text')} title="Văn bản"><Text size={20} /><span>Văn bản</span></button>
              <button aria-expanded={panel === 'files'} onClick={toggle('files')} title="Gửi và nhận file"><FileIcon size={20} /><span>File</span></button>
              <button aria-expanded={panel === 'more'} onClick={toggle('more')} title="Tuỳ chọn"><Sliders size={20} /><span>Tuỳ chọn</span></button>
              {document.fullscreenEnabled && <button onClick={toggleFull} title={full ? 'Thu nhỏ' : 'Toàn màn hình'}>{full ? <Shrink size={20} /> : <Expand size={20} />}<span>{full ? 'Thu nhỏ' : 'Toàn màn hình'}</span></button>}
              {full && <button onClick={() => { setBarOpen(false); setPanel(null); focus(); }} title="Ẩn thanh"><Up size={20} /><span>Ẩn thanh</span></button>}
            </>
          )}
          <button className="end" onClick={() => session.end()}><Close size={touch ? 24 : 20} /><span>{live ? 'Ngắt' : 'Huỷ'}</span></button>
        </div>
      )}

      {panel === 'keys' && (
        <KeysPanel touch={touch} mac={hostIsMac} onTouchKeys={(codes) => { api.tapKeys(codes); setPanel(null); }} onKeys={combo}
          swap={info && viewerIsMac !== hostIsMac ? swap : null} onSwap={(on) => { setSwap(on); saveSwap(on); session.swapModifiers = on; }} />
      )}
      {panel === 'text' && (
        <TextPanel canType={info?.canInput !== false} canClip={info?.clipboard === true} sync={syncClip} onSync={setSyncClip}
          onType={typeText} onClip={sendClip} />
      )}
      {panel === 'files' && <FilesPanel files={files} />}
      {panel === 'more' && (
        <div className="panel" role="group" aria-label={touch ? 'Thêm' : 'Tuỳ chọn'}>
          <Group note={restNote}>
            {touch && displayPicker && <li className="field"><span aria-hidden="true">Màn hình</span>{displayPicker}</li>}
            {settings}
            {!touch && (
              <li className="field"><span aria-hidden="true">Cỡ hình</span>
                <select aria-label="Cỡ hình" value={actualSize ? 'actual' : 'fit'} onChange={(e) => setActualSize(e.target.value === 'actual')}>
                  <option value="fit">Vừa cửa sổ</option>
                  <option value="actual">Cỡ thật</option>
                </select>
              </li>
            )}
          </Group>
          {touch && (
            <Group>
              <li><button className="row" disabled={info?.clipboard === false} onClick={() => {
                navigator.clipboard.readText().then((t) => (t ? sendClip(t) : say('Clipboard của thiết bị này đang trống')), () => say('Chưa được phép đọc clipboard'));
              }}>Gửi clipboard sang máy kia</button></li>
              <li><button className="row" onClick={() => setPanel('files')}>Gửi và nhận file</button></li>
              <li><button className="row" onClick={() => setPanel('text')}>Soạn cả đoạn rồi gửi</button></li>
              <li><button className="row" onClick={() => { api.fit(); setPanel(null); }}>Thu hình về vừa màn hình</button></li>
              <li><button className="row" onClick={() => setPanel('guide')}>Xem cách điều khiển</button></li>
            </Group>
          )}
          {touch && <Stats session={session} />}
          {needsHomeScreen && <p className="note">{HOME_TEXT}</p>}
        </div>
      )}
      {panel === 'guide' && <Guide mode={mode} onMode={switchMode} onClose={() => { setGuideSeen(); setPanel(null); }} />}

      <div className={`stage ${actualSize && !touch ? 'actual' : ''}`} ref={stage}
        onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }}
        onDrop={(e) => {
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
          const items = [...e.dataTransfer.items];
          const isFolder = (i: DataTransferItem) => i.webkitGetAsEntry()?.isDirectory === true;
          setPanel('files');
          if (items.some(isFolder)) say('Chưa gửi được cả thư mục. Nén lại thành một file rồi gửi.');
          if (files.ready) files.send(items.filter((i) => !isFolder(i)).flatMap((i) => i.getAsFile() ?? []));
        }}>
        <div className="surface" ref={surface} tabIndex={0} role="application" aria-label={`Màn hình của ${host.name}`}
          style={actualSize && !touch && size.w ? { width: size.w / dpr, height: size.h / dpr } : undefined}
          onPointerDown={(e) => { setPanel(null); setPeek(false); if (e.pointerType === 'touch') setTouch(true); }}>
          <video ref={video} autoPlay muted playsInline disablePictureInPicture
            onPlaying={() => setPicture(true)} onLoadedMetadata={measure} onResize={measure} />
          {touch && mode === 'pointer' && live && picture && info?.canInput !== false && (
            <div className="arrow" ref={arrow}><Arrow session={session} /></div>
          )}
        </div>
        {who && state === 'waiting' && <div className="cover"><WhoIsThere client={client} name={host.name} question={who} say={say} /></div>}
        {!(live && picture) && !(who && state === 'waiting') && (
          <div className="cover" role="status">
            <Spinner />
            <p>{state === 'waiting' ? 'Đang gọi máy kia…' : live ? 'Đã nối, đang đợi hình…' : 'Đang nối hai máy…'}</p>
            {needTap && live && <button className="primary" onClick={() => void video.current!.play().then(() => setNeedTap(false), () => undefined)}>Chạm để xem hình</button>}
            {state === 'waiting' && slow && <p className="quiet">Nếu {host.name} đang hiện hộp thoại, bấm cho phép ở đó.</p>}
          </div>
        )}
        {state === 'unstable' && picture && <p className="float warn" role="status">Mạng chập chờn, đang giữ kết nối…</p>}
        {live && info?.canInput === false && <p className="float" role="status">Chỉ xem được. Máy kia chưa cấp quyền điều khiển chuột và bàn phím.</p>}
        {live && info?.canInput !== false && !info?.locked && info?.refused && <p className="float" role="status">Trên máy kia có cửa sổ quản trị ở trước, nên Windows chặn chuột và phím từ xa. Để dùng được luôn: tại máy kia, mở LRemote, vào Cài đặt và bật Điều khiển đầy đủ.</p>}
        {live && info?.canInput !== false && info?.locked && <p className="float" role="status">{hostIsMac ? 'Máy kia đang ở màn hình khoá, có thể không thấy hình hoặc không gõ được.' : 'Máy kia đang ở màn hình khoá. Muốn mở khoá từ đây: tại máy kia, mở LRemote, vào Cài đặt và bật Điều khiển đầy đủ.'}</p>}
        {incoming !== null && (
          <div className="float low" role="status">Máy kia vừa sao chép.
            <button onClick={() => { const t = incoming; setIncoming(null); navigator.clipboard.writeText(t).then(() => say('Đã chép về máy này'), () => say('Trình duyệt không cho ghi clipboard')); focus(); }}>Chép về máy này</button>
            <button className="plain" onClick={() => { setIncoming(null); focus(); }}>Bỏ qua</button>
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
