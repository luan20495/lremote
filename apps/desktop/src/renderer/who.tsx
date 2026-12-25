import type { WhoAnswer } from '@lremote/core';
import { useCallback, useEffect, useState } from 'react';
import { desktop } from './desktop-api.js';
import { errorText, Password } from './ui/common.js';

/** The other machine wants to know who is sitting here. Asks this system first; the account's password always works. */
export function WhoIsThere({ name, answer, prove }: { name: string; answer: (a: WhoAnswer | null) => void; prove: (password: string) => Promise<unknown> }) {
  /** null: the system is asking. */
  const [can, setCan] = useState<'again' | 'password' | null>(null);
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const ask = useCallback(async () => {
    setCan(null);
    const r = await desktop.who(name).catch(() => 'unavailable' as const);
    if (r === 'yes') answer({ by: 'system' });
    else setCan(r === 'no' ? 'again' : 'password');
  // The answer belongs to one question, for which this was opened.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name]);
  useEffect(() => void ask(), [ask]);
  if (!can) return <p role="status">Xác nhận là bạn để vào {name}: quét vân tay, khuôn mặt hoặc nhập mật khẩu của máy này trong hộp vừa hiện.</p>;
  return (
    <form className="who" onSubmit={(e) => {
      e.preventDefault();
      setBusy(true);
      setError('');
      prove(password).then(() => answer({ by: 'password' }), (x) => { setError(errorText(x)); setBusy(false); setPassword(''); });
    }}>
      <p>Xác nhận là bạn để vào {name}.</p>
      <Password label="Mật khẩu tài khoản LRemote" value={password} onChange={setPassword} />
      {error && <p className="bad" role="alert">{error}</p>}
      <div className="row"><button type="button" onClick={() => answer(null)}>Thôi</button>
        {can === 'again' && <button type="button" onClick={() => void ask()}>Quét lại</button>}
        <button className="primary" disabled={busy}>{busy ? 'Đang kiểm tra…' : 'Vào'}</button></div>
    </form>
  );
}
