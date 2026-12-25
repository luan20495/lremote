/** From opening the app for the first time to being let into the account. */
import { APP_NAME, ApiError, LRemoteClient, passwordProblem, type Me } from '@lremote/core';
import { useEffect, useState, type FormEvent } from 'react';
import { desktop, type LocalServer, type Status } from '../desktop-api.js';
import { mailHint } from '../mail-hint.js';
import { client, CodeField, errorText, Password, PASSWORD_HINT, useCode } from './common.js';
import { type Cert, CertDialog, ResetPassword, ServerCard, untrustedCert } from './server.js';
import { Permissions } from './settings.js';

declare const DEFAULT_SERVER: string;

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

export function SignIn({ onDone }: { onDone: (me: Me, codes?: string[]) => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [f, setF] = useState({ serverUrl: localStorage.getItem('server') ?? DEFAULT_SERVER, email: '', password: '', name: '', signupCode: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [cert, setCert] = useState<Cert | null>(null);
  /** null: the account has not asked for the second step. */
  const [code, setCode] = useState<string | null>(null);
  useEffect(() => void desktop.info().then((i) => setF((v) => ({ ...v, name: v.name || i.name }))), []);
  /** An old error next to a corrected field would mislead, so any change clears it. */
  const change = (k: keyof typeof f, value: string) => { setF({ ...f, [k]: value }); setError(''); if (k === 'email') setCode(null); };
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
    if (mode === 'login' && code === '') return setError('Nhập mã xác thực.');
    setBusy(true);
    setError('');
    const before = client.identity;
    try {
      const { platform } = await desktop.info();
      const p = { ...f, platform, canHost: true };
      localStorage.setItem('server', f.serverUrl);
      if (mode === 'register') {
        const r = await client.register(p);
        if (!r.recoveryCodes.length) alert('Tài khoản đã tạo xong, nhưng chưa lấy được mã khôi phục. Hãy vào Cài đặt để tạo mã mới và lưu lại.');
        onDone(r.me, r.recoveryCodes);
      } else onDone(await client.login({ ...p, ...(code ? { code: code.trim() } : {}) }));
    } catch (x) {
      const c = await untrustedCert(x, f.serverUrl);
      if (c) return setCert(c);
      if (x instanceof ApiError && x.code === 'code_needed') return setCode('');
      if (x instanceof ApiError && x.code === 'access_needed') {
        try {
          client.pass = (await desktop.pass(LRemoteClient.normalizeUrl(f.serverUrl))) ?? '';
        } catch (e) {
          return setError(errorText(e));
        }
        if (client.pass) return void submit();
        return setError('Từ internet cần nhập mã Cloudflare gửi qua email. Bấm Đăng nhập để mở lại cửa sổ đó.');
      }
      if (x instanceof ApiError && x.code === 'bad_code') setCode('');
      if (mode === 'login' && !(x instanceof ApiError) && client.identity && client.identity !== before) {
        // The server accepted this machine, but its key could not be stored: remove it again, or every try leaves one more waiting.
        // Not after a sign-up, because an account without any device cannot be entered.
        await client.signOut().catch(() => undefined);
        return setError('Máy này không lưu được khoá thiết bị. Hãy khởi động lại máy rồi đăng nhập lại.');
      }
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
        {mode === 'login' && code !== null && <CodeField recovery value={code} onChange={(v) => { setCode(v); setError(''); }} />}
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

export function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  return (
    <div className="center">
      <h1>Lưu mã khôi phục</h1>
      <p>Nếu mất hết thiết bị cũ, một mã sẽ giúp bạn vào lại. Mỗi mã dùng một lần và chỉ hiện ở đây.</p>
      <div className="card codes">{codes.map((c) => <span key={c}>{c}</span>)}</div>
      <div className="row"><button onClick={() => void desktop.writeClipboard(codes.join('\n'))}>Chép</button><button className="primary" onClick={onDone}>Đã lưu, tiếp tục</button></div>
    </div>
  );
}

export function Pending({ me, onApproved, onSignOut }: { me: Me; onApproved: () => void; onSignOut: () => void }) {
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

export function Onboarding({ s }: { s: Status }) {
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
