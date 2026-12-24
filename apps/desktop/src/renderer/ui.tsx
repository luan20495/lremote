import { APP_NAME, ApiError, deviceCode, IndexedDbStore, LRemoteClient, PASSWORD_MIN, passwordProblem, type DeviceView, type HistoryItem, type Me, type RelayUsage } from '@lremote/core';
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { desktop, type LocalServer, type Status } from './desktop-api.js';
import { mailHint } from './mail-hint.js';

declare const DEFAULT_SERVER: string;
const client = new LRemoteClient({ store: new IndexedDbStore('lremote', 'noidesk') });
const PLATFORM_NAME: Record<string, string> = { mac: 'Mac', windows: 'Windows', linux: 'Linux (thử nghiệm)', ios: 'iPhone, iPad', android: 'Android', web: 'Trình duyệt' };
/** Electron prefixes errors from the main process with English text; strip it. */
const PASSWORD_HINT = `Ít nhất ${PASSWORD_MIN} ký tự.`;
const errorText = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']*': (\w*Error|\w*Exception): /, '') : 'Có lỗi xảy ra.');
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

/** Password field with a show button and a warning when a Vietnamese input method slipped accents in. */
function Password({ label, value, onChange, create, hint }: { label: string; value: string; onChange: (v: string) => void; create?: boolean; hint?: string }) {
  const [show, setShow] = useState(false);
  return (
    <label><span>{label}</span>
      <div className="row"><input required type={show ? 'text' : 'password'} autoComplete={create ? 'new-password' : 'current-password'} autoCapitalize="none" spellCheck={false} value={value} onChange={(e) => onChange(e.target.value)} />
        <button type="button" aria-pressed={show} onClick={() => setShow(!show)}>{show ? 'Ẩn' : 'Hiện'}</button></div>
      {hint && <small className="muted">{hint}</small>}
      {/[^\x20-\x7e]/.test(value) && <small className="caution" role="status">Mật khẩu đang có chữ có dấu, thường do bộ gõ tiếng Việt tự thêm. Bấm Hiện để xem lại, hoặc tắt bộ gõ rồi gõ lại.</small>}
    </label>
  );
}

/** Shown only on the machine that runs the server. */
function ResetPassword({ onClose, onDone }: { onClose: () => void; onDone: (email: string) => void }) {
  const [emails, setEmails] = useState<string[]>([]);
  const [email, setEmail] = useState('');
  const [next, setNext] = useState('');
  const [error, setError] = useState('');
  useEffect(() => void desktop.serverEmails().then((l) => { setEmails(l); setEmail(l[0] ?? ''); if (!l.length) setError('Máy chủ này chưa có tài khoản nào.'); }, (e) => setError(errorText(e))), []);
  return (
    <Dialog onClose={onClose}>
      <h1>Đặt lại mật khẩu</h1>
      <p>Làm được ở đây vì máy này đang làm máy chủ. Không cần mật khẩu cũ.</p>
      <form noValidate onSubmit={(e) => {
        e.preventDefault();
        const weak = passwordProblem(next);
        if (weak) return setError(weak);
        desktop.resetPassword(email, next).then((ok) => ok && onDone(email), (x) => setError(errorText(x)));
      }}>
        <label><span>Tài khoản</span><select value={email} onChange={(e) => setEmail(e.target.value)}>{emails.map((m) => <option key={m}>{m}</option>)}</select></label>
        <Password label="Mật khẩu mới" value={next} onChange={(v) => { setNext(v); setError(''); }} create hint={PASSWORD_HINT} />
        {error && <p className="bad" role="alert">{error}</p>}
        <div className="row"><button type="button" onClick={onClose}>Huỷ</button><button className="primary" disabled={!email}>Đặt lại mật khẩu</button></div>
      </form>
    </Dialog>
  );
}

interface Cert {
  origin: string;
  print: { fingerprint: string; code: string };
}

/** Whether a network error comes from a self-signed certificate that is not trusted yet. */
async function untrustedCert(e: unknown, url: string): Promise<Cert | null> {
  if (!(e instanceof ApiError) || e.code !== 'network') return null;
  const origin = LRemoteClient.normalizeUrl(url);
  const print = origin.startsWith('https') ? await desktop.checkCert(origin) : null;
  return print && { origin, print };
}

function CertDialog({ cert, onClose, onTrust }: { cert: Cert; onClose: () => void; onTrust: () => void }) {
  return (
    <Dialog onClose={onClose}>
      <h1>Đây có đúng là máy chủ của bạn?</h1>
      <p>So mã dưới đây với "Mã máy chủ" hiện trên máy đang chạy máy chủ. Chỉ tin nếu giống hệt.</p>
      <p><b className="code">{cert.print.code}</b></p>
      <div className="row"><button onClick={onClose}>Không tin</button>
        <button className="primary" onClick={async () => { await desktop.pinCert(cert.origin, cert.print.fingerprint); onClose(); onTrust(); }}>Giống hệt, tin máy chủ này</button></div>
    </Dialog>
  );
}

/** Changes the server address, or sets a fallback one. */
function ServerAddress({ as, onDone }: { as: 'main' | 'alt'; onDone?: () => void }) {
  const [url, setUrl] = useState((as === 'main' ? client.identity?.serverUrl : client.identity?.altServerUrl) ?? '');
  const [msg, setMsg] = useState('');
  const [cert, setCert] = useState<Cert | null>(null);
  const save = async () => {
    setMsg('Đang kiểm tra…');
    try {
      await client.setServer(url, as);
      await desktop.identityChanged();
      setMsg('Đã lưu.');
      onDone?.();
    } catch (e) {
      const c = await untrustedCert(e, url).catch(() => null);
      setCert(c);
      setMsg(c ? '' : errorText(e));
    }
  };
  return (
    <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <label><span>{as === 'main' ? 'Địa chỉ máy chủ' : 'Địa chỉ dự phòng, dùng khi địa chỉ chính không tới được'}</span>
        <div className="row"><input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://192.168.1.10:8787" /><button>Lưu</button></div></label>
      {msg && <p className="small" role="status">{msg}</p>}
      {cert && <CertDialog cert={cert} onClose={() => setCert(null)} onTrust={() => void save()} />}
    </form>
  );
}

// --- Sign-in ---

/** Explains input mistakes in a clear sentence before anything is sent. */
function problem(f: { serverUrl: string; email: string; password: string; name: string }, mode: 'login' | 'register'): string | null {
  if (!f.serverUrl.trim()) return 'Nhập địa chỉ máy chủ, hoặc bấm "Dùng máy này làm máy chủ".';
  try {
    LRemoteClient.normalizeUrl(f.serverUrl);
  } catch (e) {
    return e instanceof ApiError ? e.message : 'Địa chỉ máy chủ chưa đúng. Ví dụ: https://192.168.1.10:8787';
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email.trim())) return 'Email cần có dạng ten@congty.vn.';
  if (mode === 'register' && passwordProblem(f.password)) return passwordProblem(f.password);
  if (!f.password) return 'Nhập mật khẩu.';
  if (!f.name.trim()) return 'Đặt tên cho máy này.';
  return null;
}

function SignIn({ onDone }: { onDone: (me: Me, codes?: string[]) => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [f, setF] = useState({ serverUrl: localStorage.getItem('server') ?? DEFAULT_SERVER, email: '', password: '', name: '', signupCode: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [cert, setCert] = useState<Cert | null>(null);
  useEffect(() => void desktop.info().then((i) => setF((v) => ({ ...v, name: v.name || i.name }))), []);
  /** An old error next to a corrected field would mislead, so any change clears it. */
  const change = (k: keyof typeof f, value: string) => { setF({ ...f, [k]: value }); setError(''); };
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => change(k, e.target.value);
  const meant = mailHint(f.email);

  const [own, setOwn] = useState<LocalServer | null>(null);
  const [resetting, setResetting] = useState(false);
  const [notice, setNotice] = useState('');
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
    const wrong = problem(f, mode);
    if (wrong) return setError(wrong);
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
      const c = await untrustedCert(x, f.serverUrl);
      if (c) return setCert(c);
      setError(errorText(x) + (x instanceof ApiError && x.code === 'bad_credentials' ? own ? ' Quên thì bấm "Quên mật khẩu?" bên dưới.' : ' Quên thì đặt lại ngay trên máy đang làm máy chủ, trong Cài đặt.' : ''));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="center">
      <img className="logo big" src="logo.svg" alt={APP_NAME} />
      <h1>{mode === 'login' ? `Đăng nhập ${APP_NAME}` : 'Tạo tài khoản'}</h1>
      <p className="muted">Mọi thiết bị dùng chung tài khoản này sẽ thấy nhau.</p>
      {!own && !f.serverUrl && <div className="card"><h2>Chưa có máy chủ?</h2><p className="muted">Để dùng trong cùng một mạng, chọn một máy làm máy chủ. Các máy khác chỉ cần nhập địa chỉ của nó.</p>
        <button disabled={busy} onClick={() => void hostHere()}>Dùng máy này làm máy chủ</button></div>}
      {own && <ServerCard server={own} />}
      <form className="card" noValidate onSubmit={submit}>
        <label><span>Máy chủ</span><input required value={f.serverUrl} onChange={set('serverUrl')} placeholder="https://192.168.1.10:8787" /></label>
        <label><span>Email</span><input required type="email" autoComplete="username" value={f.email} onChange={set('email')} /></label>
        {meant && <p className="muted small" role="status">Có phải bạn muốn gõ <button type="button" className="link" onClick={() => change('email', meant)}>{meant}</button>?</p>}
        <Password label="Mật khẩu" value={f.password} onChange={(v) => change('password', v)} create={mode === 'register'} {...(mode === 'register' ? { hint: PASSWORD_HINT } : {})} />
        <label><span>Tên máy này</span><input required maxLength={80} value={f.name} onChange={set('name')} /></label>
        {mode === 'register' && <label><span>Mã mời (nếu có)</span><input value={f.signupCode} onChange={set('signupCode')} /></label>}
        {error && <p className="bad" role="alert">{error}</p>}
        {notice && !error && <p role="status">{notice}</p>}
        <button className="primary" disabled={busy}>{busy ? 'Đang xử lý…' : mode === 'login' ? 'Đăng nhập' : 'Tạo tài khoản'}</button>
      </form>
      <button className="link" onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setError(''); }}>
        {mode === 'login' ? 'Chưa có tài khoản? Tạo mới' : 'Đã có tài khoản? Đăng nhập'}
      </button>
      {own && mode === 'login' && <button className="link" onClick={() => setResetting(true)}>Quên mật khẩu?</button>}
      {resetting && <ResetPassword onClose={() => setResetting(false)} onDone={(email) => { setResetting(false); setError(''); setNotice('Đã đặt lại. Đăng nhập bằng mật khẩu mới.'); setF((v) => ({ ...v, email, password: '' })); }} />}
      {cert && <CertDialog cert={cert} onClose={() => setCert(null)} onTrust={() => void submit()} />}
    </div>
  );
}

/** What the person needs to bring the second machine in. */
function ServerCard({ server }: { server: LocalServer }) {
  return (
    <div className="card"><h2>Máy này đang làm máy chủ</h2>
      <p className="muted">Trên máy khác trong cùng mạng, mở {APP_NAME} và nhập một địa chỉ dưới đây.</p>
      {server.addresses.map((a) => <p key={a} className="code">{a}</p>)}
      {!server.addresses.length && <p className="bad">Máy này chưa nối mạng nào.</p>}
      <p style={{ margin: 0 }}>Mã máy chủ: <b className="code">{server.code}</b></p></div>
  );
}

const gb = (bytes: number) => `${(bytes / 1e9).toLocaleString('vi-VN', { maximumFractionDigits: bytes < 1e11 ? 1 : 0 })} GB`;
/** Traffic through Cloudflare, which costs money above its monthly allowance. */
function useRelayUsage(): RelayUsage | null {
  const [usage, setUsage] = useState<RelayUsage | null>(null);
  useEffect(() => {
    const look = () => void client.relayUsage().then(setUsage);
    look();
    const t = setInterval(look, 60_000);
    return () => clearInterval(t);
  }, []);
  return usage;
}
function RelayWarning() {
  const u = useRelayUsage();
  if (!u || u.used < u.limit * 0.8) return null;
  return <div className="card warn" role="status">{u.used >= u.limit
    ? <>Đã dùng hết {gb(u.limit)} qua Cloudflare trong {u.days} ngày, nên {APP_NAME} ngừng đường này để không phát sinh tiền. Hai máy cùng mạng hoặc nối thẳng được thì vẫn dùng bình thường.</>
    : <>Đã dùng {gb(u.used)} trên mức {gb(u.limit)} qua Cloudflare trong {u.days} ngày. Tới mức đó {APP_NAME} ngừng đường này để không phát sinh tiền.</>}</div>;
}
function RelayLine({ here }: { here: boolean }) {
  const u = useRelayUsage();
  if (!u) return null;
  return <p className="muted small">Qua Cloudflare trong {u.days} ngày: đã dùng {gb(u.used)}, tự ngừng ở {gb(u.limit)}.{here && ' Đổi mức ở nút Cấu hình qua internet, dòng RELAY_LIMIT_GB.'}</p>;
}

/** The door matters only after strangers have used up the day's password tries from the internet. */
function AddDevice({ waiting }: { waiting: number }) {
  const [until, setUntil] = useState<Date | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!until) return;
    const t = setTimeout(() => setUntil(null), until.getTime() - Date.now());
    return () => clearTimeout(t);
  }, [until]);
  // The door closes behind the one device that came in.
  const seen = useRef(waiting);
  useEffect(() => {
    if (waiting > seen.current) setUntil(null);
    seen.current = waiting;
  }, [waiting]);
  return (
    <div className="card"><h2>Thêm thiết bị</h2>
      <p className="muted">Mở {APP_NAME} hoặc trang web trên thiết bị mới rồi đăng nhập. Sau đó so mã và duyệt ở đây, một lần là dùng mãi.</p>
      <details><summary>Thiết bị mới báo máy chủ tạm không nhận?</summary><p className="muted small">Có người thử sai mật khẩu quá nhiều lần từ internet. Bấm nút dưới đây rồi đăng nhập lại trên thiết bị đó.</p>
      {until ? <p role="status">Một thiết bị mới đăng nhập được tới {until.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}. Bạn vẫn phải so mã rồi duyệt.</p>
        : <button onClick={() => { setError(''); client.allowNewDevice().then(setUntil, (e) => setError(errorText(e))); }}>Cho thiết bị mới vào từ internet, 10 phút</button>}
      {error && <p className="bad" role="alert">{error}</p>}</details></div>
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
  /** Closed at first: next to the device code, people take the field for the place to type that code. */
  const [lost, setLost] = useState(false);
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
      <p>Không cần gõ gì ở đây. Sang một máy đã vào được tài khoản này, ví dụ máy đang làm máy chủ, mở {APP_NAME} rồi vào <b>Thiết bị</b>. Máy đó hiện mã dưới đây: giống hệt thì bấm <b>Mã giống hệt, duyệt</b>.</p>
      <div className="card" style={{ textAlign: 'center' }}><b className="code">{code}</b></div>
      <p className="muted" role="status">Đang chờ. Duyệt xong, máy này tự vào.</p>
      {!lost ? <p><button className="link" onClick={() => setLost(true)}>Không còn thiết bị nào đã đăng nhập?</button></p> : <form className="card" onSubmit={(e) => { e.preventDefault(); client.recover(recovery).then(onApproved, (x) => setError(errorText(x))); }}>
        <label><span>Mã khôi phục bạn đã lưu lúc tạo tài khoản</span><input autoFocus value={recovery} onChange={(e) => { setRecovery(e.target.value); setError(''); }} placeholder="XXXX-XXXX-XXXX-XXXX" /></label>
        <p className="muted small">Đây không phải mã thiết bị ở trên.</p>
        {error && <p className="bad" role="alert">{error}</p>}
        <button disabled={!recovery}>Dùng mã</button>
      </form>}
      <button className="link" onClick={onSignOut}>Huỷ và đăng nhập lại</button>
    </div>
  );
}

// --- Settings for being controlled ---

function Permissions({ s }: { s: Status }) {
  if (!s.permissions.needed) return null;
  const Row = ({ ok, kind, title, why }: { ok: boolean; kind: 'screen' | 'input'; title: string; why: string }) => (
    <div className="device"><span className={`dot ${ok ? 'on' : ''}`} /><div className="grow"><div className="name">{title}</div><div className="muted small">{why}</div></div>
      {ok ? <span className="small">Đã cấp</span> : <button onClick={() => void desktop.requestPermission(kind)}>Mở cài đặt</button>}</div>
  );
  return (
    <div>
      <Row ok={s.permissions.screen} kind="screen" title="Ghi màn hình" why={`Để thiết bị khác thấy màn hình. macOS có thể đòi mở lại ${APP_NAME}.`} />
      <Row ok={s.permissions.input} kind="input" title="Trợ năng" why="Để thiết bị khác dùng được chuột và bàn phím." />
    </div>
  );
}

function Onboarding({ s }: { s: Status }) {
  return (
    <div className="center">
      <h1>Cho phép điều khiển máy này?</h1>
      <p>Các thiết bị bạn đã duyệt trong tài khoản này sẽ vào thẳng, không cần ai bấm Cho phép ở đây. Khi đang bị điều khiển, máy luôn hiện dấu hiệu và nút Ngắt.</p>
      <p className="muted">Trong Cài đặt, bạn đổi được sang hỏi mỗi lần hoặc không cho điều khiển, bất cứ lúc nào.</p>
      {s.permissions.needed && <div className="card"><h2>Quyền trên Mac</h2><Permissions s={s} /></div>}
      <div className="row"><button onClick={() => void desktop.setSettings({ onboarded: true, hosting: false })}>Không, chỉ dùng để điều khiển máy khác</button>
        <button className="primary" onClick={() => void desktop.setSettings({ onboarded: true, hosting: true, access: 'direct' })}>Cho phép</button></div>
    </div>
  );
}

// --- Main screen ---

function PendingCard({ d, act }: { d: DeviceView; act: (p: Promise<unknown>) => void }) {
  const code = useCode(d.publicKey);
  return (
    <div className="card warn">
      <h2>{d.name} xin vào tài khoản</h2>
      <p>{PLATFORM_NAME[d.platform]}, lúc {when(d.createdAt)}. Chỉ duyệt nếu mã này giống hệt mã trên màn hình thiết bị đó:</p>
      <p><b className="code">{code}</b></p>
      <p>Duyệt xong, thiết bị này xem và điều khiển được các máy của bạn mà không phải hỏi lại, trừ máy để chế độ hỏi mỗi lần.</p>
      <div className="row"><button className="danger" onClick={() => act(client.revoke(d.id))}>Từ chối</button><button className="primary" onClick={() => act(client.approve(d))}>Mã giống hệt, duyệt</button></div>
    </div>
  );
}

/** Machines updated from an old version are told once. Until they choose, they keep asking as before. */
function AccessNotice() {
  const pick = (access: 'direct' | 'ask') => void desktop.setSettings({ access }).catch(() => undefined);
  return (
    <div className="card warn">
      <h2>Từ bản này, thiết bị cùng tài khoản vào thẳng được</h2>
      <p>Thiết bị bạn đã duyệt sẽ điều khiển máy này mà không cần ai bấm Cho phép. Máy vẫn hiện dấu hiệu, nút Ngắt và ghi lịch sử. Trước khi bạn chọn, máy này vẫn hỏi như cũ.</p>
      <div className="row"><button onClick={() => pick('ask')}>Vẫn hỏi mỗi lần</button><button className="primary" onClick={() => pick('direct')}>Cho vào thẳng</button></div>
    </div>
  );
}

function DeviceRow({ d, self, trusted, s, act }: { d: DeviceView; self: boolean; trusted: boolean; s: Status; act: (p: Promise<unknown>) => void }) {
  const asks = s.settings.hosting && s.settings.access !== 'direct';
  const direct = asks && s.settings.unattended[d.id] === d.publicKey;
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
            <div className="card warn"><p>Thiết bị này vào bằng mã khôi phục nên máy này chưa xác minh được và không cho nó điều khiển. So mã ở trên với mã trên chính thiết bị đó.</p>
              <button onClick={() => { act(client.trustLocally(d)); setOpen(false); }}>Mã giống hệt, tin thiết bị này</button></div>
          )}
          {!self && trusted && asks && (
            <label className="check"><input type="checkbox" checked={direct} disabled={!direct && !!s.controlledBy} onChange={(e) => act(desktop.setUnattended(d.id, e.target.checked ? d.publicKey : null))} />
              <span>Cho thiết bị này vào thẳng máy này khi không có ai ngồi đây<br /><span className="muted small">Máy vẫn hiện dấu hiệu đang bị điều khiển và ghi vào lịch sử.</span></span></label>
          )}
          {direct && !(s.autostart && s.settings.keepAwake) && <div className="card warn"><p>Để chắc chắn vào được khi vắng mặt, máy này nên tự mở {APP_NAME} và không ngủ.</p>
            <button onClick={() => { void desktop.setAutostart(true); void desktop.setSettings({ keepAwake: true }); }}>Bật cả hai</button></div>}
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
  'account.created': 'Tạo tài khoản', 'login.failed': 'Nhập sai mật khẩu', 'device.requested': 'Thiết bị xin vào', 'device.approved': 'Duyệt thiết bị', 'pairing.opened': 'Mở cho thiết bị mới từ internet',
  'codes.renewed': 'Tạo lại mã khôi phục', 'device.revoked': 'Thu hồi thiết bị', 'device.recovered': 'Vào bằng mã khôi phục', 'password.changed': 'Đổi mật khẩu', 'password.reset': 'Đặt lại mật khẩu trên máy chủ', 'session.opened': 'Bắt đầu điều khiển', 'session.ended': 'Kết thúc điều khiển',
};

function History() {
  const [items, setItems] = useState<HistoryItem[] | null>(null);
  useEffect(() => void client.history().then(setItems, () => setItems([])), []);
  return <div className="card"><h2>Hoạt động gần đây</h2>{items?.map((h, i) => (
    <div className="device" key={i}><div className="grow"><div className="name">{EVENTS[h.kind] ?? h.kind}{h.detail ? `: ${h.detail}` : ''}</div><div className="muted small">{h.deviceName ? `Từ ${h.deviceName} · ` : ''}{when(h.at)}</div></div></div>))}</div>;
}

function RenewCodes() {
  const [password, setPassword] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState('');
  return (
    <form className="card" onSubmit={(e) => { e.preventDefault(); client.renewRecoveryCodes(password).then((c) => { setCodes(c); setPassword(''); setError(''); }, (x) => setError(errorText(x))); }}>
      <h2>Mã khôi phục</h2>
      <p className="muted">Đánh mất hoặc lỡ để lộ mã thì tạo lại. Tất cả mã cũ hết tác dụng ngay.</p>
      {codes ? <><div className="codes">{codes.map((c) => <span key={c}>{c}</span>)}</div>
        <div className="row" style={{ marginTop: 12 }}><button type="button" onClick={() => void desktop.writeClipboard(codes.join('\n'))}>Chép</button><button type="button" onClick={() => setCodes(null)}>Đã lưu</button></div></>
        : <><Password label="Mật khẩu của bạn" value={password} onChange={setPassword} />
          {error && <p className="bad" role="alert">{error}</p>}<button>Tạo lại mã</button></>}
    </form>
  );
}

/** Lets Windows run the server from the moment the PC starts. */
function Service({ s: { service, server } }: { s: Status }) {
  const [error, setError] = useState('');
  const go = (what: 'on' | 'off' | 'update' | 'config') => () => { setError(''); desktop.service(what).catch((e) => setError(errorText(e))); };
  return (
    <div className="service">
      <p><b>Tự chạy khi PC bật</b>: {service.busy ? 'đang đổi, chờ khoảng một phút…' : !service.on ? 'đang tắt' : server ? 'đang bật' : 'đã bật, nhưng máy chủ chưa chạy'}</p>
      <p className="muted small">{service.on ? 'Máy chủ chạy cả khi chưa ai đăng nhập Windows, và PC không tự ngủ. Sửa tệp cấu hình xong thì bấm Áp dụng cấu hình.' : 'Máy chủ chạy ngay khi PC bật, kể cả sau khi mất điện và chưa ai đăng nhập Windows. Điều khiển chính PC này vẫn cần có người đăng nhập trước.'}</p>
      {service.on && service.outdated && <p className="caution">Dịch vụ đang chạy bản {server?.service}, cũ hơn app. Bấm Cập nhật dịch vụ.</p>}
      <div className="row wrap">
        {!service.on ? <button disabled={service.busy} onClick={go('on')}>Bật tự chạy</button> : <>
          {(service.outdated || !server) && <button disabled={service.busy} onClick={go('update')}>{server ? 'Cập nhật dịch vụ' : 'Cài lại dịch vụ'}</button>}
          {server && <button disabled={service.busy} onClick={go('config')}>Áp dụng cấu hình</button>}
          <button disabled={service.busy} onClick={go('off')}>Tắt tự chạy</button></>}
      </div>
      {error && <p className="bad" role="alert">{error}</p>}
    </div>
  );
}

/** Windows drops input for administrator windows unless this is on. The list of devices is fixed until someone at the PC changes it. */
function AdminWindows({ s: { admin, controlledBy }, me }: { s: Status; me: Me }) {
  const [error, setError] = useState('');
  const [known, setMine] = useState<DeviceView[] | null>(null);
  useEffect(() => {
    const load = () => void client.devices().then(async (l) => {
      const ok = await Promise.all(l.map(async (d) => d.status === 'approved' && d.id !== me.device.id && (await client.trusts(d.id, l))));
      setMine(l.filter((_d, i) => ok[i]));
    }, () => undefined);
    load();
    return client.on('devices', load);
  }, []);
  const mine = known ?? [];
  const host = client.identity?.publicKey ?? '';
  const isIn = (d: DeviceView) => admin.devices.includes(d.publicKey);
  const missing = mine.filter((d) => !isIn(d));
  // After the machine signed in anew, the old list names a machine that no longer exists.
  const stale = admin.on && known !== null && (admin.outdated || admin.host !== host || admin.devices.some((k) => !mine.some((d) => d.publicKey === k)));
  const go = (to: Parameters<typeof desktop.adminInput>[0]) => () => { setError(''); desktop.adminInput(to).catch((e) => setError(errorText(e))); };
  const all = { host, devices: mine.map(({ name, publicKey }) => ({ name, publicKey })) };
  return (
    <div className="service">
      <p><b>Điều khiển cả cửa sổ quản trị và màn hình khoá</b>: {admin.busy ? 'đang đổi…' : admin.on ? 'đang bật' : 'đang tắt'}</p>
      <p className="muted small">{admin.on
        ? `Dùng được: ${mine.filter(isIn).map((d) => d.name).join(', ') || 'chưa có thiết bị nào'}. Kể cả với hộp hỏi quyền quản trị của Windows.`
        : 'Khi tắt, Windows chặn chuột và phím từ xa mỗi khi có cửa sổ quản trị ở trước, và thiết bị điều khiển không thấy hộp hỏi quyền hay màn hình khoá.'}</p>
      {admin.on && missing.length > 0 && <p className="caution">Chưa có trong danh sách: {missing.map((d) => d.name).join(', ')}. Bấm Cập nhật để thêm.</p>}
      {stale && !missing.length && <p className="caution">Danh sách hoặc phiên bản đã cũ. Bấm Cập nhật.</p>}
      <div className="row wrap">
        {!admin.on ? <button disabled={admin.busy || !!controlledBy || !mine.length} onClick={go(all)}>{mine.length ? `Bật cho ${mine.length} thiết bị của tôi` : 'Bật'}</button> : <>
          {(stale || missing.length > 0) && <button disabled={admin.busy || !!controlledBy || !mine.length} onClick={go(all)}>Cập nhật</button>}
          <button disabled={admin.busy || !!controlledBy} onClick={go(null)}>Tắt</button></>}
      </div>
      {known && !mine.length && !admin.on && <p className="muted small">Duyệt một thiết bị khác trước.</p>}
      {error && <p className="bad" role="alert">{error}</p>}
    </div>
  );
}

function SettingsPage({ s, me, onSignOut }: { s: Status; me: Me; onSignOut: () => void }) {
  const [pw, setPw] = useState({ current: '', next: '' });
  const [msg, setMsg] = useState('');
  const [resetting, setResetting] = useState(false);
  const [accessError, setAccessError] = useState('');
  const mode = !s.settings.hosting ? 'off' : s.settings.access === 'direct' ? 'direct' : 'ask';
  return (
    <>
      <div className="card"><h2>Máy này</h2>
        <fieldset><legend>Khi thiết bị đã duyệt của tôi muốn điều khiển máy này</legend>
          {([['direct', 'Cho vào thẳng, không hỏi'], ['ask', 'Hỏi mỗi lần, phải có người bấm Cho phép'], ['off', 'Không cho điều khiển']] as const).map(([k, t]) => (
            <label className="check" key={k}><input type="radio" name="access" checked={mode === k} onChange={() => { setAccessError(''); desktop.setSettings(k === 'off' ? { hosting: false } : { hosting: true, access: k }).catch((e) => setAccessError(errorText(e))); }} /><span>{t}</span></label>))}
          {accessError && <p className="bad" role="alert">{accessError}</p>}
          {mode === 'ask' && <p className="muted small">{Object.keys(s.settings.unattended).length ? `${Object.keys(s.settings.unattended).length} thiết bị vẫn được vào thẳng.` : 'Muốn riêng một thiết bị vào thẳng'}{Object.keys(s.settings.unattended).length ? ' Đổi ở nút ⋯ cạnh từng thiết bị.' : ', bấm nút ⋯ cạnh thiết bị đó.'}</p>}
          {mode === 'direct' && !(s.autostart && s.settings.keepAwake) && <p className="muted small">Muốn vào được cả khi vắng mặt, bật thêm hai mục mở {APP_NAME} và không cho máy ngủ bên dưới.</p>}
        </fieldset>
        <label className="check"><input type="checkbox" checked={s.settings.clipboard} onChange={(e) => void desktop.setSettings({ clipboard: e.target.checked })} /><span>Dùng chung clipboard (chữ) khi đang điều khiển</span></label>
        <label className="check"><input type="checkbox" checked={s.autostart} onChange={(e) => void desktop.setAutostart(e.target.checked)} /><span>Mở {APP_NAME} khi đăng nhập vào máy</span></label>
        <label className="check"><input type="checkbox" checked={s.settings.keepAwake} onChange={(e) => void desktop.setSettings({ keepAwake: e.target.checked })} /><span>Không cho máy ngủ, để vào được khi vắng mặt<br /><span className="muted small">Màn hình vẫn tắt như thường. Laptop đóng nắp vẫn có thể ngủ.</span></span></label>
        <Permissions s={s} />
        {s.admin.supported && <AdminWindows s={s} me={me} />}</div>
      <div className="card"><h2>Máy chủ</h2><ServerAddress as="main" /><ServerAddress as="alt" />
        {s.server && <div className="row"><button onClick={() => void desktop.serverConfig()}>Cấu hình qua internet</button>{!s.service.on && <button disabled={s.service.busy} onClick={() => void desktop.stopServer()}>Ngừng làm máy chủ</button>}</div>}
        {s.service.supported && (s.server || s.service.on || s.service.busy) && <Service s={s} />}
        <RelayLine here={!!s.server} />
        {s.server && <p className="muted small">{s.server.tunnel ? <>Địa chỉ cho Cloudflare Tunnel trên máy này: <span className="code">http://127.0.0.1:{s.server.tunnel}</span></> : 'Cổng 8788 đang có chương trình khác dùng, nên chưa đi qua Cloudflare Tunnel được.'}</p>}</div>
      <form className="card" onSubmit={(e) => { e.preventDefault(); const weak = passwordProblem(pw.next); if (weak) return setMsg(weak); client.changePassword(pw.current, pw.next).then(() => { setMsg('Đã đổi mật khẩu.'); setPw({ current: '', next: '' }); }, (x) => setMsg(errorText(x))); }}>
        <h2>Tài khoản {me.email}</h2>
        <Password label="Mật khẩu hiện tại" value={pw.current} onChange={(current) => setPw({ ...pw, current })} />
        <Password label="Mật khẩu mới" value={pw.next} onChange={(next) => setPw({ ...pw, next })} create hint={PASSWORD_HINT} />
        {msg && <p role="status">{msg}</p>}
        <div className="row wrap"><button>Đổi mật khẩu</button>{s.server && <button type="button" onClick={() => setResetting(true)}>Quên mật khẩu hiện tại</button>}<button type="button" className="danger" onClick={onSignOut}>Đăng xuất máy này</button></div>
      </form>
      {resetting && <ResetPassword onClose={() => setResetting(false)} onDone={(email) => { setResetting(false); setMsg(`Đã đặt lại mật khẩu của ${email}.`); }} />}
      <RenewCodes />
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
      <header><img className="logo" src="logo.svg" alt={APP_NAME} /><span className={`dot ${link === 'online' ? 'on' : ''}`} /><span className="muted small">{link === 'online' ? 'Đã nối máy chủ' : 'Đang nối lại máy chủ…'}</span>
        <nav>{([['devices', 'Thiết bị'], ['history', 'Lịch sử'], ['settings', 'Cài đặt']] as const).map(([k, t]) => <button key={k} aria-current={tab === k ? 'page' : undefined} onClick={() => setTab(k)}>{t}</button>)}</nav></header>
      {s.controlledBy && <div className="card warn row"><div className="grow"><b>{s.controlledBy}</b> đang điều khiển máy này.</div><button className="danger" onClick={() => void desktop.stopSession()}>Ngắt</button></div>}
      {error && <p className="bad" role="alert">{error}</p>}
      {s.settings.hosting && !s.settings.access && <AccessNotice />}
      {tab === 'devices' && <>
        {list?.filter((d) => d.status === 'pending').map((d) => <PendingCard key={d.id} d={d} act={act} />)}
        {s.settings.hosting && s.permissions.needed && !(s.permissions.screen && s.permissions.input) && <div className="card warn"><h2>Máy này còn thiếu quyền</h2><Permissions s={s} /></div>}
        <RelayWarning />
        <div className="card"><h2>Máy tính</h2>{list ? rows(live.filter((d) => d.canHost)) : <p className="muted">Đang tải…</p>}
          {list && live.filter((d) => d.canHost).length < 2 && <p className="muted" style={{ marginTop: 12 }}>Cài {APP_NAME} lên máy tính khác rồi đăng nhập cùng tài khoản, máy đó sẽ hiện ở đây.</p>}</div>
        {s.server && <ServerCard server={s.server} />}
        {others.length > 0 && <div className="card"><h2>Điện thoại và trình duyệt</h2>{rows(others)}</div>}
        <AddDevice waiting={list?.filter((d) => d.status === 'pending').length ?? 0} />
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
  if (me === undefined || !s) return <div className="center"><p className="muted">{offline ? 'Chưa nối được máy chủ, đang thử lại…' : 'Đang mở…'}</p>
    {offline && <div className="card"><p>Máy chủ đã đổi địa chỉ? Nhập địa chỉ mới, tài khoản và thiết bị vẫn giữ nguyên.</p><ServerAddress as="main" /></div>}</div>;
  if (codes) return <RecoveryCodes codes={codes} onDone={() => setCodes(null)} />;
  if (!me) return <SignIn onDone={(m, c) => { if (c) setCodes(c); setMe(m); void desktop.identityChanged(); }} />;
  if (me.device.status !== 'approved') return <Pending me={me} onApproved={approved} onSignOut={signOut} />;
  if (!s.settings.onboarded) return <Onboarding s={s} />;
  return <Main me={me} s={s} onSignOut={signOut} />;
}

createRoot(document.getElementById('root')!).render(<App />);
