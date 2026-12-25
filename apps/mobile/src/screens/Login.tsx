import { useState } from 'preact/hooks';
import { ApiError, type Me, type LRemoteClient } from '@lremote/core';
import { defaultName, platform } from '../lib/native.ts';
import { prefs, setPref } from '../lib/prefs.ts';
import { Button, errorText, Password } from '../ui.tsx';

export function Login({ client, notice, onDone }: { client: LRemoteClient; notice: string; onDone: (m: Me) => void }) {
  const [server, setServer] = useState(prefs.server);
  const [email, setEmail] = useState(prefs.email);
  const [password, setPassword] = useState('');
  /** null: the account has not asked for the second step. */
  const [code, setCode] = useState<string | null>(null);
  const [name, setName] = useState(defaultName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const me = await client.login({ serverUrl: server, email, password, name: name.trim() || defaultName, platform, canHost: false, ...(code ? { code: code.trim() } : {}) });
      setPref('server', client.identity!.serverUrl);
      setPref('email', me.email);
      onDone(me);
    } catch (x) {
      if (x instanceof ApiError && x.code === 'code_needed') {
        setCode('');
        return setBusy(false);
      }
      if (x instanceof ApiError && x.code === 'bad_code') setCode('');
      setError(
        x instanceof ApiError && x.code === 'network' ? 'Không nối được tới máy chủ. Kiểm tra địa chỉ, mạng và chứng chỉ https của máy chủ.'
        : x instanceof TypeError ? 'Địa chỉ máy chủ chưa đúng. Ví dụ: lremote.congty.vn'
        : errorText(x));
      setBusy(false);
    }
  };

  return (
    <main class="login">
      <h1 class="brand"><img src="./logo.svg" width="72" height="72" alt="LRemote" /></h1>
      <p class="lead">Điều khiển máy Mac và Windows của bạn từ đây.</p>
      {notice && <p class="note" role="status">{notice}</p>}
      <form onSubmit={(e) => void submit(e)}>
        <label>Máy chủ
          <input name="server" value={server} onInput={(e) => setServer(e.currentTarget.value)} placeholder="lremote.congty.vn" inputMode="url" autocapitalize="off" autocorrect="off" spellcheck={false} required />
        </label>
        <label>Email
          <input name="email" type="email" value={email} onInput={(e) => { setEmail(e.currentTarget.value); setCode(null); }} autocomplete="username" autocapitalize="off" autocorrect="off" required />
        </label>
        <Password value={password} onChange={setPassword} />
        {code !== null && (
          <label>Mã xác thực
            <input name="code" value={code} onInput={(e) => setCode(e.currentTarget.value)} autocomplete="one-time-code" autocapitalize="characters" spellcheck={false} maxLength={60} placeholder="123456" required />
            <span class="muted small">Mở ứng dụng xác thực trên điện thoại, nhập mã 6 số của LRemote. Mất ứng dụng thì nhập một mã khôi phục.</span>
          </label>
        )}
        <label>Tên thiết bị này
          <input name="device" value={name} onInput={(e) => setName(e.currentTarget.value)} maxLength={60} required />
        </label>
        {error && <p class="error" role="alert">{error}</p>}
        <Button type="submit" busy={busy}>{busy ? 'Đang đăng nhập…' : 'Đăng nhập'}</Button>
      </form>
      <p class="muted small">Chưa có tài khoản thì tạo trên app máy tính hoặc bản web trước.</p>
    </main>
  );
}
