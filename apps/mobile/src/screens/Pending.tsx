import { useEffect, useState } from 'preact/hooks';
import type { Me, NoiDeskClient } from '@noidesk/core';
import { Button, Code, errorText } from '../ui.tsx';

/** A new device shows its own code and waits for an existing device to approve it. */
export function Pending({ client, me, onChange, onCancel }: { client: NoiDeskClient; me: Me; onChange: (m: Me) => void; onCancel: () => void }) {
  const [recover, setRecover] = useState(false);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    const check = () => void client.reloadMe().then((m) => live && m.device.status !== 'pending' && onChange(m)).catch(() => undefined);
    const off = client.on('devices', check);
    const timer = setInterval(check, 8000);
    check();
    return () => {
      live = false;
      off();
      clearInterval(timer);
    };
  }, []);

  const submit = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      onChange(await client.recover(code));
    } catch (x) {
      setError(errorText(x));
      setBusy(false);
    }
  };

  return (
    <main class="center pending">
      <h1>Duyệt thiết bị này</h1>
      <p>Mở NoiDesk trên một thiết bị đã đăng nhập. So mã dưới đây với mã hiện ở đó, giống nhau thì bấm Duyệt.</p>
      <Code publicKey={me.device.publicKey} />
      <p class="muted small">{me.device.name} · {me.email}</p>
      <p class="waiting" role="status">Đang chờ duyệt</p>
      {recover ? (
        <form onSubmit={(e) => void submit(e)}>
          <label>Mã khôi phục
            <input value={code} onInput={(e) => setCode(e.currentTarget.value)} placeholder="XXXX-XXXX-XXXX-XXXX" autocapitalize="characters" autocorrect="off" autocomplete="off" spellcheck={false} required />
          </label>
          {error && <p class="error" role="alert">{error}</p>}
          <Button type="submit" busy={busy}>Dùng mã</Button>
        </form>
      ) : <Button kind="plain" onClick={() => setRecover(true)}>Không còn thiết bị nào khác</Button>}
      <Button kind="plain" onClick={onCancel}>Huỷ đăng nhập</Button>
    </main>
  );
}
