import { useState } from 'preact/hooks';
import { ApiError, type Me, type LRemoteClient } from '@lremote/core';
import { defaultName, platform } from '../lib/native.ts';
import { prefs, setPref } from '../lib/prefs.ts';
import { Button, errorText } from '../ui.tsx';

export function Login({ client, notice, onDone }: { client: LRemoteClient; notice: string; onDone: (m: Me) => void }) {
  const [server, setServer] = useState(prefs.server);
  const [email, setEmail] = useState(prefs.email);
  const [password, setPassword] = useState('');
  const [shown, setShown] = useState(false);
  const [name, setName] = useState(defaultName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const me = await client.login({ serverUrl: server, email, password, name: name.trim() || defaultName, platform, canHost: false });
      setPref('server', client.identity!.serverUrl);
      setPref('email', me.email);
      onDone(me);
    } catch (x) {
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
          <input name="email" type="email" value={email} onInput={(e) => setEmail(e.currentTarget.value)} autocomplete="username" autocapitalize="off" autocorrect="off" required />
        </label>
        <div class="password">
          <label>Mật khẩu
            <input name="password" type={shown ? 'text' : 'password'} value={password} onInput={(e) => setPassword(e.currentTarget.value)}
              autocomplete="current-password" autocapitalize="off" autocorrect="off" spellcheck={false} required />
          </label>
          <button type="button" aria-pressed={shown} aria-label="Hiện mật khẩu" onClick={() => setShown(!shown)}>{shown ? 'Ẩn' : 'Hiện'}</button>
          {/[^\x20-\x7e]/.test(password) && <p class="caution" role="status">Mật khẩu đang có chữ có dấu, thường do bộ gõ tiếng Việt tự thêm. Bấm Hiện để xem lại.</p>}
        </div>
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
