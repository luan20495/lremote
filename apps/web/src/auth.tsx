import { APP_NAME, ApiError, deviceCode, PASSWORD_MIN, passwordProblem, type LinkState, type Me, type LRemoteClient } from '@lremote/core';
import { useEffect, useState } from 'react';
import { Brand } from './App.js';
import { defaultDeviceName } from './env.js';
import { Code, CodeField, Field, Group, LinkNote, PasswordField, Problem, Spinner, submitting, useAction } from './ui.js';

export function SignIn({ client, notice, onDone }: { client: LRemoteClient; notice: string; onDone: (me: Me, recoveryCodes: string[]) => void }) {
  const [creating, setCreating] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState(defaultDeviceName);
  const [signupCode, setSignupCode] = useState('');
  /** null: the account has not asked for the second step. */
  const [code, setCode] = useState<string | null>(null);
  const { busy, error, setError, run } = useAction();

  const submit = () => run(async () => {
    const weak = creating && passwordProblem(password);
    if (weak) throw new ApiError(0, 'weak_password', weak);
    const p = { serverUrl: location.origin, email, password, name: name.trim() || defaultDeviceName, platform: 'web' as const, canHost: false };
    try {
      if (creating) {
        const r = await client.register({ ...p, signupCode: signupCode.trim() });
        if (!r.recoveryCodes.length) alert('Tài khoản đã tạo xong, nhưng chưa lấy được mã khôi phục. Hãy tạo mã mới trong Cài đặt của app LRemote trên máy tính và lưu lại.');
        onDone(r.me, r.recoveryCodes);
      } else onDone(await client.login({ ...p, ...(code ? { code: code.trim() } : {}) }), []);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'code_needed') return setCode('');
      if (e instanceof ApiError && e.code === 'bad_code') setCode('');
      if (e instanceof ApiError || !client.identity) throw e;
      // The server accepted the device but the browser could not store its key: remove that device again.
      await client.signOut().catch(() => undefined);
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
            <input {...f} type="email" autoCapitalize="none" autoComplete="username" required autoFocus value={email} onChange={(e) => { setEmail(e.target.value); setCode(null); }} />
          )}</Field>
          <PasswordField label="Mật khẩu" short="Mật khẩu" value={password} onChange={setPassword} fresh={creating} />
          {creating && <Field label="Mã mời" short="Mã mời">{(f) => <input {...f} autoComplete="off" value={signupCode} onChange={(e) => setSignupCode(e.target.value)} />}</Field>}
        </Group>
        {!creating && code !== null && <Group note={CODE_NOTE}><CodeField value={code} onChange={setCode} /></Group>}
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

const CODE_NOTE = 'Mở ứng dụng xác thực trên điện thoại, nhập mã 6 số của LRemote. Mất điện thoại thì nhập một mã khôi phục.';

/** The web asks for the password once a day. This browser stays approved, and what it may do is unchanged. */
/** Cloudflare asks for a code by email before it shows this page, but only when the page is loaded. */
export const Door = () => (
  <main className="narrow">
    <Brand />
    <h1>Xác nhận qua email</h1>
    <p className="quiet">Mỗi ngày một lần, Cloudflare gửi mã vào email của bạn trước khi mở trang này. Trình duyệt này vẫn được duyệt.</p>
    <button className="primary big" onClick={() => location.reload()}>Nhận mã</button>
  </main>
);

export function SignInAgain({ client, onDone, onSignOut }: { client: LRemoteClient; onDone: (me: Me) => void; onSignOut: () => Promise<void> }) {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const email = client.identity?.email ?? '';
  return (
    <main className="narrow">
      <Brand />
      <h1>Đăng nhập lại</h1>
      <p className="quiet">Trang web hỏi lại mật khẩu mỗi ngày một lần. Trình duyệt này vẫn được duyệt, không phải so mã lại.</p>
      <form onSubmit={submitting(() => void run(async () => {
        try {
          onDone(await client.signInAgain(password, code?.trim() || undefined));
        } catch (e) {
          if (e instanceof ApiError && e.code === 'code_needed') return setCode('');
          if (e instanceof ApiError && e.code === 'bad_code') setCode('');
          throw e;
        }
      }))}>
        <Group>
          <Field label="Email" short="Email">{(f) => <input {...f} type="email" autoComplete="username" readOnly value={email} />}</Field>
          <PasswordField label="Mật khẩu" short="Mật khẩu" value={password} onChange={setPassword} />
        </Group>
        {code !== null && <Group note={CODE_NOTE}><CodeField value={code} onChange={setCode} /></Group>}
        <Problem text={error} />
        <button className="primary big" disabled={busy}>{busy ? 'Đang xử lý…' : 'Đăng nhập'}</button>
      </form>
      <button className="plain" onClick={() => void onSignOut()}>Dùng tài khoản khác</button>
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
