import { answerWithPasskey, canUsePasskey, makePasskey, type LRemoteClient, type Passkey, type ViewerSession, type WhoAnswer } from '@lremote/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText } from '../env.js';
import { Group, PasswordField, Problem, Spinner, submitting, useAction } from '../ui.js';

export interface Question { session: ViewerSession; challenge: string; answer: (a: WhoAnswer | null) => void }

/** The other machine wants to know who is holding this device: Face ID or a fingerprint, or the account's password. */
export function WhoIsThere({ client, name, question, say }: { client: LRemoteClient; name: string; question: Question; say: (text: string) => void }) {
  const { session, challenge, answer } = question;
  const { passkey } = client.me!.device;
  /** null: the browser is asking. */
  const [can, setCan] = useState<'again' | 'password' | null>(passkey ? null : 'password');
  const [password, setPassword] = useState('');
  const [offer, setOffer] = useState(false);
  // One that is there may only have been too slow this once. It can also be gone from the phone, and then only a new one helps.
  const [next, setNext] = useState(!passkey);
  const made = useRef<Omit<Passkey, 'sig'> | null>(null);
  const { busy, error, run } = useAction();
  const scan = useCallback(async () => {
    setCan(null);
    try {
      const a = passkey && (await answerWithPasskey(passkey, challenge));
      if (a) answer(a);
      else setCan('password');
    } catch {
      // Closed by the person, too slow, or Safari wants a tap first.
      setCan('again');
    }
  // One question, one set of props.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [challenge]);
  useEffect(() => { if (passkey) void scan(); }, [passkey, scan]);
  useEffect(() => { if (can) void canUsePasskey().then(setOffer); }, [can]);

  const enter = async () => {
    // First, while the browser still counts this as the person's tap. Without it the password alone is enough.
    if (offer && next) made.current ??= await makePasskey(client.me!.device, client.me!.email).catch(() => null);
    await client.confirmSession(session.id, password);
    answer({ by: 'password' });
    if (made.current) await client.setPasskey(password, made.current).then(() => client.reloadMe()).then(() => say('Lần sau chỉ cần quét khuôn mặt hoặc vân tay'), (e) => say(errorText(e)));
  };
  if (!can) return <><Spinner /><p>Xác nhận là bạn để vào {name}.</p></>;
  return (
    <form className="who" onSubmit={submitting(() => void run(enter))}>
      <h2>Xác nhận là bạn</h2>
      <p className="quiet">{can === 'again' ? `Quét khuôn mặt hoặc vân tay để vào ${name}, hoặc nhập mật khẩu.` : `Nhập mật khẩu để vào ${name}.`}</p>
      {can === 'again' && <button type="button" className="primary big" onClick={() => void scan()}>Quét khuôn mặt, vân tay</button>}
      <Group><PasswordField label="Mật khẩu của tài khoản" short="Mật khẩu" value={password} onChange={setPassword} asked /></Group>
      {offer && <label className="check"><input type="checkbox" checked={next} onChange={(e) => setNext(e.target.checked)} /><span>{passkey ? 'Quét mãi không được? Tạo lại phần quét khuôn mặt, vân tay cho lần sau' : 'Lần sau quét khuôn mặt hoặc vân tay thay cho mật khẩu'}</span></label>}
      <Problem text={error} />
      <button className={can === 'again' ? 'big' : 'primary big'} disabled={busy}>{busy ? 'Đang kiểm tra…' : 'Vào bằng mật khẩu'}</button>
      <button type="button" className="plain" onClick={() => answer(null)}>Thôi</button>
    </form>
  );
}
