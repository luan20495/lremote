/** The server's address and certificate, what it shows on the machine that runs it, and its traffic. */
import { APP_NAME, ApiError, LRemoteClient, passwordProblem, type RelayUsage } from '@lremote/core';
import { useEffect, useState } from 'react';
import { desktop, type LocalServer } from '../desktop-api.js';
import { client, Dialog, errorText, Password, PASSWORD_HINT } from './common.js';

/** Shown only on the machine that runs the server. */
export function ResetPassword({ onClose, onDone }: { onClose: () => void; onDone: (email: string) => void }) {
  const [emails, setEmails] = useState<string[]>([]);
  const [email, setEmail] = useState('');
  const [next, setNext] = useState('');
  const [error, setError] = useState('');
  useEffect(() => void desktop.serverEmails().then((l) => { setEmails(l); setEmail(l[0] ?? ''); if (!l.length) setError('Máy chủ này chưa có tài khoản nào.'); }, (e) => setError(errorText(e))), []);
  return (
    <Dialog onClose={onClose}>
      <h1>Đặt lại mật khẩu</h1>
      <p>Làm được ở đây vì máy này đang làm máy chủ. Không cần mật khẩu cũ. Xác thực hai bước, nếu đang bật, sẽ tắt; bật lại trong Cài đặt.</p>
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

export interface Cert {
  origin: string;
  print: { fingerprint: string; code: string };
}

/** Whether a network error comes from a self-signed certificate that is not trusted yet. */
export async function untrustedCert(e: unknown, url: string): Promise<Cert | null> {
  if (!(e instanceof ApiError) || e.code !== 'network') return null;
  const origin = LRemoteClient.normalizeUrl(url);
  const print = origin.startsWith('https') ? await desktop.checkCert(origin) : null;
  return print && { origin, print };
}

export function CertDialog({ cert, onClose, onTrust }: { cert: Cert; onClose: () => void; onTrust: () => void }) {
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
export function ServerAddress({ as, onDone }: { as: 'main' | 'alt'; onDone?: () => void }) {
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

/** What the person needs to bring the second machine in. */
export function ServerCard({ server }: { server: LocalServer }) {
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
export function RelayWarning() {
  const u = useRelayUsage();
  if (!u || u.used < u.limit * 0.8) return null;
  return <div className="card warn" role="status">{u.used >= u.limit
    ? <>Đã dùng hết {gb(u.limit)} qua Cloudflare trong {u.days} ngày, nên {APP_NAME} ngừng đường này để không phát sinh tiền. Hai máy cùng mạng hoặc nối thẳng được thì vẫn dùng bình thường.</>
    : <>Đã dùng {gb(u.used)} trên mức {gb(u.limit)} qua Cloudflare trong {u.days} ngày. Tới mức đó {APP_NAME} ngừng đường này để không phát sinh tiền.</>}</div>;
}
export function RelayLine({ here }: { here: boolean }) {
  const u = useRelayUsage();
  if (!u) return null;
  return <p className="muted small">Qua Cloudflare trong {u.days} ngày: đã dùng {gb(u.used)}, tự ngừng ở {gb(u.limit)}.{here && ' Đổi mức ở nút Cấu hình qua internet, dòng RELAY_LIMIT_GB.'}</p>;
}
