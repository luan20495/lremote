import { ApiError, deviceCode, IndexedDbStore, NoiDeskClient, type DeviceView, type HistoryItem, type Me } from '@noidesk/core';
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { desktop, type LocalServer, type Status } from './desktop-api.js';

declare const DEFAULT_SERVER: string;
const client = new NoiDeskClient({ store: new IndexedDbStore() });
const PLATFORM_NAME: Record<string, string> = { mac: 'Mac', windows: 'Windows', linux: 'Linux (thử nghiệm)', ios: 'iPhone, iPad', android: 'Android', web: 'Trình duyệt' };
const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Có lỗi xảy ra.');
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('vi-VN', { dateStyle: 'short', timeStyle: 'short' }) : 'chưa có');

function useCode(publicKey: string | undefined): string {
  const [code, setCode] = useState('');
  useEffect(() => void (publicKey && deviceCode(publicKey).then(setCode)), [publicKey]);
  return code;
}

function Dialog({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  return <dialog ref={ref} onClose={onClose}>{children}</dialog>;
}

// --- Đăng nhập ---

function SignIn({ onDone }: { onDone: (me: Me, codes?: string[]) => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [f, setF] = useState({ serverUrl: localStorage.getItem('server') ?? DEFAULT_SERVER, email: '', password: '', name: '', signupCode: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [cert, setCert] = useState<{ origin: string; print: { fingerprint: string; code: string } } | null>(null);
  useEffect(() => void desktop.info().then((i) => setF((v) => ({ ...v, name: v.name || i.name }))), []);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  const [own, setOwn] = useState<LocalServer | null>(null);
  useEffect(() => void desktop.status().then((s) => setOwn(s.server)), []);
  const hostHere = async () => {
    setBusy(true);
    setError('');
    try {
      const s = await desktop.startServer();
      setOwn(s);
      setF((v) => ({ ...v, serverUrl: `https://localhost:${s.port}` }));
      setMode('register');
    } catch (x) {
      setError(errorText(x));
    } finally {
      setBusy(false);
    }
  };

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    setBusy(true);
    setError('');
    try {
      const { platform } = await desktop.info();
      const p = { ...f, platform, canHost: true };
      localStorage.setItem('server', f.serverUrl);
      if (mode === 'register') {
        const r = await client.register(p);
        onDone(r.me, r.recoveryCodes);
      } else onDone(await client.login(p));
    } catch (x) {
      if (x instanceof ApiError && x.code === 'network') {
        const origin = NoiDeskClient.normalizeUrl(f.serverUrl);
        const print = origin.startsWith('https') ? await desktop.checkCert(origin) : null;
        if (print) return setCert({ origin, print });
      }
      setError(errorText(x));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="center">
      <h1>{mode === 'login' ? 'Đăng nhập NoiDesk' : 'Tạo tài khoản'}</h1>
      <p className="muted">Mọi thiết bị dùng chung tài khoản này sẽ thấy nhau.</p>
      {!own && !f.serverUrl && <div className="card"><h2>Chưa có máy chủ?</h2><p className="muted">Để dùng trong cùng một mạng, chọn một máy làm máy chủ. Các máy khác chỉ cần nhập địa chỉ của nó.</p>
        <button disabled={busy} onClick={() => void hostHere()}>Dùng máy này làm máy chủ</button></div>}
      {own && <ServerCard server={own} />}
      <form className="card" onSubmit={submit}>
        <label><span>Máy chủ</span><input required value={f.serverUrl} onChange={set('serverUrl')} placeholder="https://192.168.1.10:8787" /></label>
        <label><span>Email</span><input required type="email" autoComplete="username" value={f.email} onChange={set('email')} /></label>
        <label><span>Mật khẩu</span><input required type="password" minLength={mode === 'register' ? 12 : 1} autoComplete={mode === 'register' ? 'new-password' : 'current-password'} value={f.password} onChange={set('password')} />
          {mode === 'register' && <small className="muted">Ít nhất 12 ký tự.</small>}</label>
        <label><span>Tên máy này</span><input required maxLength={80} value={f.name} onChange={set('name')} /></label>
        {mode === 'register' && <label><span>Mã mời (nếu có)</span><input value={f.signupCode} onChange={set('signupCode')} /></label>}
        {error && <p className="bad" role="alert">{error}</p>}
        <button className="primary" disabled={busy}>{busy ? 'Đang xử lý…' : mode === 'login' ? 'Đăng nhập' : 'Tạo tài khoản'}</button>
      </form>
      <button className="link" onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setError(''); }}>
        {mode === 'login' ? 'Chưa có tài khoản? Tạo mới' : 'Đã có tài khoản? Đăng nhập'}
      </button>
      {cert && (
        <Dialog onClose={() => setCert(null)}>
          <h1>Đây có đúng là máy chủ của bạn?</h1>
          <p>So mã dưới đây với "Mã máy chủ" hiện trên máy đang chạy máy chủ. Chỉ tin nếu giống hệt.</p>
          <p><b className="code">{cert.print.code}</b></p>
          <div className="row"><button onClick={() => setCert(null)}>Không tin</button>
            <button className="primary" onClick={async () => { await desktop.pinCert(cert.origin, cert.print.fingerprint); setCert(null); void submit(); }}>Giống hệt, tin máy chủ này</button></div>
        </Dialog>
      )}
    </div>
  );
}

/** Thứ người dùng cần để đưa máy thứ hai vào. */
function ServerCard({ server }: { server: LocalServer }) {
  return (
    <div className="card"><h2>Máy này đang làm máy chủ</h2>
      <p className="muted">Trên máy khác trong cùng mạng, mở NoiDesk và nhập một địa chỉ dưới đây.</p>
      {server.addresses.map((a) => <p key={a} className="code">{a}</p>)}
      {!server.addresses.length && <p className="bad">Máy này chưa nối mạng nào.</p>}
      <p style={{ margin: 0 }}>Mã máy chủ: <b className="code">{server.code}</b></p></div>
  );
}

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  return (
    <div className="center">
      <h1>Lưu mã khôi phục</h1>
      <p>Nếu mất hết thiết bị cũ, một mã sẽ giúp bạn vào lại. Mỗi mã dùng một lần và chỉ hiện ở đây.</p>
      <div className="card codes">{codes.map((c) => <span key={c}>{c}</span>)}</div>
      <div className="row"><button onClick={() => void desktop.writeClipboard(codes.join('\n'))}>Chép</button><button className="primary" onClick={onDone}>Đã lưu, tiếp tục</button></div>
    </div>
  );
}

function Pending({ me, onApproved, onSignOut }: { me: Me; onApproved: () => void; onSignOut: () => void }) {
  const code = useCode(me.device.publicKey);
  const [recovery, setRecovery] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    const check = () => void client.reloadMe().then((m) => m.device.status === 'approved' && onApproved(), () => undefined);
    const off = client.on('devices', check);
    client.connect();
    return off;
  }, [onApproved]);
  return (
    <div className="center">
      <h1>Chờ duyệt thiết bị này</h1>
      <p>Mở NoiDesk trên một thiết bị đã đăng nhập, kiểm tra mã giống hệt rồi bấm Duyệt.</p>
      <div className="card" style={{ textAlign: 'center' }}><b className="code">{code}</b></div>
      <form className="card" onSubmit={(e) => { e.preventDefault(); client.recover(recovery).then(onApproved, (x) => setError(errorText(x))); }}>
        <label><span>Không còn thiết bị nào? Dùng mã khôi phục</span><input value={recovery} onChange={(e) => setRecovery(e.target.value)} placeholder="XXXX-XXXX-XXXX-XXXX" /></label>
        {error && <p className="bad" role="alert">{error}</p>}
        <button disabled={!recovery}>Dùng mã</button>
      </form>
      <button className="link" onClick={onSignOut}>Huỷ và đăng nhập lại</button>
    </div>
  );
}

// --- Thiết lập cho điều khiển máy này ---

function Permissions({ s }: { s: Status }) {
  if (!s.permissions.needed) return null;
  const Row = ({ ok, kind, title, why }: { ok: boolean; kind: 'screen' | 'input'; title: string; why: string }) => (
    <div className="device"><span className={`dot ${ok ? 'on' : ''}`} /><div className="grow"><div className="name">{title}</div><div className="muted small">{why}</div></div>
      {ok ? <span className="small">Đã cấp</span> : <button onClick={() => void desktop.requestPermission(kind)}>Mở cài đặt</button>}</div>
  );
  return (
    <div>
      <Row ok={s.permissions.screen} kind="screen" title="Ghi màn hình" why="Để thiết bị khác thấy màn hình. macOS có thể đòi mở lại NoiDesk." />
      <Row ok={s.permissions.input} kind="input" title="Trợ năng" why="Để thiết bị khác dùng được chuột và bàn phím." />
    </div>
  );
}

function Onboarding({ s }: { s: Status }) {
  return (
    <div className="center">
      <h1>Cho phép điều khiển máy này?</h1>
      <p>Mỗi lần có thiết bị muốn vào, máy này sẽ hỏi và phải có người bấm Cho phép. Khi đang bị điều khiển, máy luôn hiện dấu hiệu và nút Ngắt.</p>
      <p className="muted">Muốn vào khi không có ai ngồi ở máy, bạn bật riêng cho từng thiết bị sau. Đổi lại được bất cứ lúc nào trong Cài đặt.</p>
      {s.permissions.needed && <div className="card"><h2>Quyền trên Mac</h2><Permissions s={s} /></div>}
      <div className="row"><button onClick={() => void desktop.setSettings({ onboarded: true, hosting: false })}>Không, chỉ dùng để điều khiển máy khác</button>
        <button className="primary" onClick={() => void desktop.setSettings({ onboarded: true, hosting: true })}>Cho phép</button></div>
    </div>
  );
}

// --- Màn hình chính ---

function PendingCard({ d, act }: { d: DeviceView; act: (p: Promise<unknown>) => void }) {
  const code = useCode(d.publicKey);
  return (
    <div className="card warn">
      <h2>{d.name} xin vào tài khoản</h2>
      <p>{PLATFORM_NAME[d.platform]}, lúc {when(d.createdAt)}. Chỉ duyệt nếu mã này giống hệt mã trên màn hình thiết bị đó:</p>
      <p><b className="code">{code}</b></p>
      <div className="row"><button className="danger" onClick={() => act(client.revoke(d.id))}>Từ chối</button><button className="primary" onClick={() => act(client.approve(d))}>Mã giống hệt, duyệt</button></div>
    </div>
  );
}

function DeviceRow({ d, self, trusted, s, act }: { d: DeviceView; self: boolean; trusted: boolean; s: Status; act: (p: Promise<unknown>) => void }) {
  const direct = s.settings.unattended[d.id] === d.publicKey;
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(d.name);
  const [cascade, setCascade] = useState(false);
  const code = useCode(d.publicKey);
  const state = self ? 'Máy này' : d.hosting ? 'Sẵn sàng' : d.online ? 'Trực tuyến' : `Ngoại tuyến, lần cuối ${when(d.lastSeenAt)}`;
  return (
    <div className="device">
      <span className={`dot ${d.online ? 'on' : ''}`} />
      <div className="grow"><div className="name">{d.name}</div><div className="muted small">{PLATFORM_NAME[d.platform]} · {state}{!trusted && ' · chưa xác minh'}{direct && ' · được vào thẳng máy này'}</div></div>
      {!self && d.canHost && <button className="primary" disabled={!d.hosting || !trusted} onClick={() => void desktop.connect(d.id, d.name)}>Điều khiển</button>}
      <button aria-label={`Tuỳ chọn cho ${d.name}`} onClick={() => setOpen(true)}>⋯</button>
      {open && (
        <Dialog onClose={() => setOpen(false)}>
          <h1>{d.name}</h1>
          <p className="muted">Mã thiết bị <span className="code">{code}</span></p>
          <label><span>Tên</span><div className="row"><input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /><button onClick={() => act(client.rename(d.id, name))}>Đổi</button></div></label>
          {!trusted && !self && (
            <div className="card warn"><p>Thiết bị này vào bằng mã khôi phục nên máy này chưa xác minh được. So mã ở trên với mã trên chính thiết bị đó.</p>
              <button onClick={() => { act(client.trustLocally(d)); setOpen(false); }}>Mã giống hệt, tin thiết bị này</button></div>
          )}
          {!self && trusted && s.settings.hosting && (
            <label className="check"><input type="checkbox" checked={direct} disabled={!direct && !!s.controlledBy} onChange={(e) => act(desktop.setUnattended(d.id, e.target.checked ? d.publicKey : null))} />
              <span>Cho thiết bị này vào thẳng máy này khi không có ai ngồi đây<br /><span className="muted small">Máy vẫn hiện dấu hiệu đang bị điều khiển và ghi vào lịch sử.</span></span></label>
          )}
          {!self && <>
            <label className="check"><input type="checkbox" checked={cascade} onChange={(e) => setCascade(e.target.checked)} /><span>Thu hồi cả những thiết bị do nó duyệt</span></label>
            <button className="danger" onClick={() => { act(client.revoke(d.id, cascade)); setOpen(false); }}>Thu hồi thiết bị</button></>}
          <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}><button onClick={() => setOpen(false)}>Đóng</button></div>
        </Dialog>
      )}
    </div>
  );
}

const EVENTS: Record<string, string> = {
  'account.created': 'Tạo tài khoản', 'login.failed': 'Nhập sai mật khẩu', 'device.requested': 'Thiết bị xin vào', 'device.approved': 'Duyệt thiết bị',
  'device.revoked': 'Thu hồi thiết bị', 'device.recovered': 'Vào bằng mã khôi phục', 'password.changed': 'Đổi mật khẩu', 'session.opened': 'Bắt đầu điều khiển', 'session.ended': 'Kết thúc điều khiển',
};

function History() {
  const [items, setItems] = useState<HistoryItem[] | null>(null);
  useEffect(() => void client.history().then(setItems, () => setItems([])), []);
  return <div className="card"><h2>Hoạt động gần đây</h2>{items?.map((h, i) => (
    <div className="device" key={i}><div className="grow"><div className="name">{EVENTS[h.kind] ?? h.kind}{h.detail ? `: ${h.detail}` : ''}</div><div className="muted small">{h.deviceName ? `Từ ${h.deviceName} · ` : ''}{when(h.at)}</div></div></div>))}</div>;
}

function SettingsPage({ s, me, onSignOut }: { s: Status; me: Me; onSignOut: () => void }) {
  const [pw, setPw] = useState({ current: '', next: '' });
  const [msg, setMsg] = useState('');
  return (
    <>
      <div className="card"><h2>Máy này</h2>
        <label className="check"><input type="checkbox" checked={s.settings.hosting} onChange={(e) => void desktop.setSettings({ hosting: e.target.checked })} /><span>Cho phép các thiết bị của tôi điều khiển máy này</span></label>
        {s.settings.hosting && <p className="muted small">{Object.keys(s.settings.unattended).length ? `${Object.keys(s.settings.unattended).length} thiết bị được vào thẳng không cần hỏi.` : 'Mọi phiên đều phải có người bấm Cho phép.'} Đổi ở nút ⋯ cạnh từng thiết bị.</p>}
        <label className="check"><input type="checkbox" checked={s.settings.clipboard} onChange={(e) => void desktop.setSettings({ clipboard: e.target.checked })} /><span>Dùng chung clipboard (chữ) khi đang điều khiển</span></label>
        <label className="check"><input type="checkbox" checked={s.autostart} onChange={(e) => void desktop.setAutostart(e.target.checked)} /><span>Mở NoiDesk khi đăng nhập vào máy</span></label>
        {s.server && <button onClick={() => void desktop.stopServer()}>Ngừng làm máy chủ</button>}
        <Permissions s={s} /></div>
      <form className="card" onSubmit={(e) => { e.preventDefault(); client.changePassword(pw.current, pw.next).then(() => { setMsg('Đã đổi mật khẩu.'); setPw({ current: '', next: '' }); }, (x) => setMsg(errorText(x))); }}>
        <h2>Tài khoản {me.email}</h2>
        <label><span>Mật khẩu hiện tại</span><input required type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} /></label>
        <label><span>Mật khẩu mới, ít nhất 12 ký tự</span><input required minLength={12} type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} /></label>
        {msg && <p role="status">{msg}</p>}
        <div className="row"><button>Đổi mật khẩu</button><button type="button" className="danger" onClick={onSignOut}>Đăng xuất máy này</button></div>
      </form>
    </>
  );
}

function Main({ me, s, onSignOut }: { me: Me; s: Status; onSignOut: () => void }) {
  const [tab, setTab] = useState<'devices' | 'history' | 'settings'>('devices');
  const [list, setList] = useState<DeviceView[] | null>(null);
  const [trust, setTrust] = useState<Record<string, boolean>>({});
  const [link, setLink] = useState(client.link);
  const [error, setError] = useState('');
  const refresh = useCallback(async () => {
    try {
      const l = await client.devices();
      const t = Object.fromEntries(await Promise.all(l.map(async (d) => [d.id, await client.trusts(d.id, l)] as const)));
      setTrust(t);
      setList(l);
      setError('');
    } catch (e) {
      if (client.identity) setError(errorText(e));
    }
  }, []);
  useEffect(() => {
    const offs = [client.on('devices', () => void refresh()), client.on('link', setLink)];
    client.connect();
    void refresh();
    return () => offs.forEach((f) => f());
  }, [refresh]);
  const act = (p: Promise<unknown>) => void p.then(refresh, (e) => setError(errorText(e)));
  const live = list?.filter((d) => d.status === 'approved') ?? [];
  const rows = (ds: DeviceView[]) => ds.map((d) => <DeviceRow key={d.id} d={d} self={d.id === me.device.id} trusted={trust[d.id] ?? false} s={s} act={act} />);
  const others = live.filter((d) => !d.canHost);
  return (
    <div className="app">
      <header><b>NoiDesk</b><span className={`dot ${link === 'online' ? 'on' : ''}`} /><span className="muted small">{link === 'online' ? 'Đã nối máy chủ' : 'Đang nối lại máy chủ…'}</span>
        <nav>{([['devices', 'Thiết bị'], ['history', 'Lịch sử'], ['settings', 'Cài đặt']] as const).map(([k, t]) => <button key={k} aria-current={tab === k ? 'page' : undefined} onClick={() => setTab(k)}>{t}</button>)}</nav></header>
      {s.controlledBy && <div className="card warn row"><div className="grow"><b>{s.controlledBy}</b> đang điều khiển máy này.</div><button className="danger" onClick={() => void desktop.stopSession()}>Ngắt</button></div>}
      {error && <p className="bad" role="alert">{error}</p>}
      {tab === 'devices' && <>
        {list?.filter((d) => d.status === 'pending').map((d) => <PendingCard key={d.id} d={d} act={act} />)}
        {s.settings.hosting && s.permissions.needed && !(s.permissions.screen && s.permissions.input) && <div className="card warn"><h2>Máy này còn thiếu quyền</h2><Permissions s={s} /></div>}
        <div className="card"><h2>Máy tính</h2>{list ? rows(live.filter((d) => d.canHost)) : <p className="muted">Đang tải…</p>}
          {list && live.filter((d) => d.canHost).length < 2 && <p className="muted" style={{ marginTop: 12 }}>Cài NoiDesk lên máy tính khác rồi đăng nhập cùng tài khoản, máy đó sẽ hiện ở đây.</p>}</div>
        {s.server && <ServerCard server={s.server} />}
        {others.length > 0 && <div className="card"><h2>Điện thoại và trình duyệt</h2>{rows(others)}</div>}
      </>}
      {tab === 'history' && <History />}
      {tab === 'settings' && <SettingsPage s={s} me={me} onSignOut={onSignOut} />}
    </div>
  );
}

function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [s, setS] = useState<Status | null>(null);
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    desktop.onStatus(setS);
    void desktop.status().then(setS);
    const load = () => client.restore().then((m) => { setMe(m); setOffline(false); }, () => {
      if (!client.identity) return setMe(null);
      setOffline(true);
      setTimeout(load, 4000);
    });
    void load();
    return client.on('signedOut', () => { setMe(null); void desktop.identityChanged(); });
  }, []);
  const approved = useCallback(() => { setMe(client.me); void desktop.identityChanged(); }, []);
  const signOut = () => void client.signOut();
  if (me === undefined || !s) return <div className="center"><p className="muted">{offline ? 'Chưa nối được máy chủ, đang thử lại…' : 'Đang mở…'}</p></div>;
  if (codes) return <RecoveryCodes codes={codes} onDone={() => setCodes(null)} />;
  if (!me) return <SignIn onDone={(m, c) => { if (c) setCodes(c); setMe(m); void desktop.identityChanged(); }} />;
  if (me.device.status !== 'approved') return <Pending me={me} onApproved={approved} onSignOut={signOut} />;
  if (!s.settings.onboarded) return <Onboarding s={s} />;
  return <Main me={me} s={s} onSignOut={signOut} />;
}

createRoot(document.getElementById('root')!).render(<App />);
