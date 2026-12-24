import { APP_NAME, ApiError, deviceCode, PASSWORD_MIN, passwordProblem, type LinkState, type Me, type LRemoteClient } from '@lremote/core';
import { useEffect, useState } from 'react';
import { Brand } from './App.js';
import { defaultDeviceName } from './env.js';
import { Code, LinkNote, onSubmit, PasswordField, Problem, useAction } from './ui.js';

export function SignIn({ client, notice, onDone }: { client: LRemoteClient; notice: string; onDone: (me: Me, recoveryCodes: string[]) => void }) {
  const [creating, setCreating] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState(defaultDeviceName);
  const [signupCode, setSignupCode] = useState('');
  const { busy, error, setError, run } = useAction();

  const submit = () => run(async () => {
    const weak = creating && passwordProblem(password);
    if (weak) throw new ApiError(0, 'weak_password', weak);
    const p = { serverUrl: location.origin, email, password, name: name.trim() || defaultDeviceName, platform: 'web' as const, canHost: false };
    try {
      if (creating) {
        const r = await client.register({ ...p, signupCode: signupCode.trim() });
        onDone(r.me, r.recoveryCodes);
      } else onDone(await client.login(p), []);
    } catch (e) {
      if (e instanceof ApiError || !client.identity) throw e;
      // The server accepted the device but the browser could not store its key: remove that device again.
      await client.signOut();
      throw new ApiError(0, 'storage', 'Trình duyệt không lưu được khoá thiết bị. Thử tắt chế độ ẩn danh rồi đăng nhập lại.');
    }
  });

  return (
    <main className="narrow">
      <Brand />
      <h1>{creating ? 'Tạo tài khoản' : 'Đăng nhập'}</h1>
      {notice && !error && <p className="notice" role="status">{notice}</p>}
      <form onSubmit={onSubmit(() => void submit())}>
        <label>Email
          <input type="email" autoCapitalize="none" autoComplete="username" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <PasswordField label="Mật khẩu" value={password} onChange={setPassword} fresh={creating} {...(creating ? { hint: `Ít nhất ${PASSWORD_MIN} ký tự.` } : {})} />
        {creating && (
          <label>Mã mời
            <input autoComplete="off" value={signupCode} onChange={(e) => setSignupCode(e.target.value)} />
            <small>Để trống nếu đây là tài khoản đầu tiên của máy chủ.</small>
          </label>
        )}
        <label>Tên trình duyệt này
          <input maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          <small>Hiện trên các thiết bị khác của bạn.</small>
        </label>
        <Problem text={error} />
        <button className="primary" disabled={busy}>{busy ? 'Đang xử lý…' : creating ? 'Tạo tài khoản' : 'Đăng nhập'}</button>
      </form>
      <button className="link" onClick={() => { setCreating(!creating); setError(''); }}>
        {creating ? 'Đã có tài khoản? Đăng nhập' : 'Chưa có tài khoản? Tạo mới'}
      </button>
    </main>
  );
}

export function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [saved, setSaved] = useState(false);
  const download = () => {
    const url = URL.createObjectURL(new Blob([`Mã khôi phục ${APP_NAME}. Mỗi mã dùng một lần.\n\n${codes.join('\n')}\n`], { type: 'text/plain' }));
    Object.assign(document.createElement('a'), { href: url, download: 'lremote-ma-khoi-phuc.txt' }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <main className="narrow">
      <Brand />
      <h1>Lưu mã khôi phục</h1>
      <p>Khi mất hết thiết bị đã duyệt, bạn cần một trong các mã này để vào lại tài khoản. Chúng chỉ hiện một lần.</p>
      <ul className="codes">{codes.map((c) => <li key={c}><code>{c}</code></li>)}</ul>
      <button onClick={download}>Tải về dạng tệp</button>
      <label className="check"><input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />Tôi đã lưu các mã này</label>
      <button className="primary" disabled={!saved} onClick={onDone}>Tiếp tục</button>
    </main>
  );
}

export function PendingScreen({ client, me, link, onApproved, onSignOut }: {
  client: LRemoteClient; me: Me; link: LinkState; onApproved: (me: Me) => void; onSignOut: () => Promise<void>;
}) {
  const [code, setCode] = useState('');
  const [recovering, setRecovering] = useState(false);
  const [recovery, setRecovery] = useState('');
  const { busy, error, run } = useAction();

  useEffect(() => {
    void deviceCode(client.identity!.publicKey).then(setCode);
    const check = () => client.reloadMe().then((m) => m.device.status === 'approved' && onApproved(m)).catch(() => undefined);
    const off = client.on('devices', () => void check());
    // Fallback for when the message channel is blocked, for example by a corporate proxy.
    const timer = setInterval(() => void check(), 10_000);
    return () => {
      off();
      clearInterval(timer);
    };
  }, [client, onApproved]);

  return (
    <main className="narrow">
      <Brand />
      <h1>Chờ duyệt trình duyệt này</h1>
      <p>Mở {APP_NAME} trên một thiết bị đã đăng nhập {me.email}, so mã dưới đây rồi bấm duyệt.</p>
      <Code>{code}</Code>
      <p className="quiet" role="status">{link === 'online' ? `Đang chờ duyệt “${me.device.name}”…` : <LinkNote text="Đang nối lại máy chủ…" />}</p>
      {recovering ? (
        <form onSubmit={onSubmit(() => void run(async () => onApproved(await client.recover(recovery.trim()))))}>
          <label>Mã khôi phục
            <input required autoFocus autoComplete="off" spellCheck={false} maxLength={60} value={recovery} onChange={(e) => setRecovery(e.target.value)} />
          </label>
          <Problem text={error} />
          <button className="primary" disabled={busy}>Vào bằng mã này</button>
        </form>
      ) : <button className="link" onClick={() => setRecovering(true)}>Không còn thiết bị nào để duyệt? Dùng mã khôi phục</button>}
      <button className="link" onClick={() => void onSignOut()}>Huỷ và đăng nhập lại</button>
    </main>
  );
}
