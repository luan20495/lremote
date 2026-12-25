import { APP_NAME, ApiError, deviceCode, PASSWORD_MIN, passwordProblem, type LinkState, type Me, type LRemoteClient } from '@lremote/core';
import { useEffect, useState } from 'react';
import { Brand } from './App.js';
import { defaultDeviceName } from './env.js';
import { Code, Field, Group, LinkNote, PasswordField, Problem, Spinner, submitting, useAction } from './ui.js';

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
      {notice && !error && <p className="quiet" role="status">{notice}</p>}
      <form onSubmit={submitting(() => void submit())}>
        <Group note={creating ? `Mật khẩu ít nhất ${PASSWORD_MIN} ký tự. Để trống mã mời nếu đây là tài khoản đầu tiên của máy chủ.` : undefined}>
          <Field label="Email" short="Email">{(f) => (
            <input {...f} type="email" autoCapitalize="none" autoComplete="username" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
          )}</Field>
          <PasswordField label="Mật khẩu" short="Mật khẩu" value={password} onChange={setPassword} fresh={creating} />
          {creating && <Field label="Mã mời" short="Mã mời">{(f) => <input {...f} autoComplete="off" value={signupCode} onChange={(e) => setSignupCode(e.target.value)} />}</Field>}
        </Group>
        <Group note="Tên này hiện trên các thiết bị khác của bạn.">
          <Field label="Tên trình duyệt này" short="Tên">{(f) => <input {...f} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        </Group>
        <Problem text={error} />
        <button className="primary big" disabled={busy}>{busy ? 'Đang xử lý…' : creating ? 'Tạo tài khoản' : 'Đăng nhập'}</button>
      </form>
      <button className="plain" onClick={() => { setCreating(!creating); setError(''); }}>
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
      <p className="quiet">Khi mất hết thiết bị đã duyệt, bạn cần một trong các mã này để vào lại tài khoản. Chúng chỉ hiện một lần.</p>
      <ul className="codes">{codes.map((c) => <li key={c}><code>{c}</code></li>)}</ul>
      <button className="big" onClick={download}>Tải về dạng tệp</button>
      <label className="check"><input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />Tôi đã lưu các mã này</label>
      <button className="primary big" disabled={!saved} onClick={onDone}>Tiếp tục</button>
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
      <p className="quiet">Mở {APP_NAME} trên một thiết bị đã đăng nhập {me.email}, so mã dưới đây rồi bấm duyệt.</p>
      <Code>{code}</Code>
      <p className="quiet waiting" role="status"><Spinner /><span>{link === 'online' ? `Đang chờ duyệt “${me.device.name}”…` : <LinkNote text="Đang nối lại máy chủ…" />}</span></p>
      {recovering ? (
        <form onSubmit={submitting(() => void run(async () => onApproved(await client.recover(recovery.trim()))))}>
          <Group>
            <Field label="Mã khôi phục" short="Mã">{(f) => (
              <input {...f} required autoFocus autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={60} value={recovery} onChange={(e) => setRecovery(e.target.value)} />
            )}</Field>
          </Group>
          <Problem text={error} />
          <button className="primary big" disabled={busy}>Vào bằng mã này</button>
        </form>
      ) : <button className="plain" onClick={() => setRecovering(true)}>Không còn thiết bị nào để duyệt? Dùng mã khôi phục</button>}
      <button className="plain" onClick={() => void onSignOut()}>Huỷ và đăng nhập lại</button>
    </main>
  );
}
