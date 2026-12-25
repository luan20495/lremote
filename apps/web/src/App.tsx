import { APP_NAME, ApiError, IndexedDbStore, LRemoteClient, type DeviceView, type LinkState, type Me } from '@lremote/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Door, PendingScreen, RecoveryCodes, SignIn, SignInAgain } from './auth.js';
import { Home } from './home.js';
import { errorText, unsupported } from './env.js';
import { SessionScreen } from './session.js';
import { Spinner } from './ui.js';

const client = new LRemoteClient({ store: new IndexedDbStore('lremote-web', 'noidesk-web') });

type Phase = 'loading' | 'failed' | 'out' | 'codes' | 'again' | 'door' | 'in';

export function App() {
  const [phase, setPhase] = useState<Phase>('loading');
  const [me, setMe] = useState<Me | null>(null);
  const [notice, setNotice] = useState('');
  const [codes, setCodes] = useState<string[]>([]);
  const [link, setLink] = useState<LinkState>('offline');
  const leaving = useRef(false);
  const [target, setTarget] = useState<DeviceView | null>(null);

  const enter = useCallback((m: Me) => {
    setMe(m);
    setNotice('');
    setPhase('in');
    client.connect();
  }, []);

  const restore = useCallback(async () => {
    setPhase('loading');
    try {
      const m = await client.restore();
      if (m) enter(m);
      else setPhase('out');
    } catch (e) {
      // If revoked, the signedOut event has already led to the sign-in screen. On a network error, keep the key and offer a retry.
      if (e instanceof ApiError && e.code === 'revoked') return;
      if (e instanceof ApiError && e.code === 'sign_in_again') return setPhase('again');
      if (e instanceof ApiError && e.code === 'access_needed') return setPhase('door');
      setNotice(errorText(e));
      setPhase('failed');
    }
  }, [enter]);

  useEffect(() => {
    const off = [
      client.on('link', setLink),
      // A running session has its own connection and goes on; the question waits until it is over.
      client.on('signInAgain', () => setPhase('again')),
      client.on('accessNeeded', () => setPhase('door')),
      client.on('signedOut', () => {
        setTarget(null);
        setMe(null);
        setPhase('out');
        setNotice(leaving.current ? 'Đã đăng xuất.' : 'Trình duyệt này không còn trong tài khoản. Đăng nhập lại để dùng tiếp.');
        leaving.current = false;
      }),
    ];
    if (!unsupported) void restore();
    return () => off.forEach((f) => f());
  }, [restore]);

  if (unsupported) return <main className="narrow"><Brand /><p className="problem" role="alert">{unsupported}</p></main>;
  if (phase === 'loading') return <main className="narrow"><Brand /><p className="quiet waiting" role="status"><Spinner /><span>Đang nối tới máy chủ…</span></p></main>;
  if (phase === 'failed') {
    return (
      <main className="narrow">
        <Brand />
        <p className="problem" role="alert">{notice}</p>
        <button className="primary big" onClick={() => void restore()}>Thử lại</button>
      </main>
    );
  }
  if (phase === 'codes') return <RecoveryCodes codes={codes} onDone={() => { setCodes([]); enter(client.me!); }} />;
  const signOut = () => {
    leaving.current = true;
    // Neither the server nor the key here could be reached, so this browser is still signed in, and says so.
    return client.signOut().catch((e: unknown) => {
      leaving.current = false;
      alert(errorText(e));
    });
  };
  if (phase === 'again' && !target) return <SignInAgain client={client} onDone={enter} onSignOut={signOut} />;
  if (phase === 'door' && !target) return <Door />;
  if (phase === 'out' || !me) {
    return <SignIn client={client} notice={notice} onDone={(m, recovery) => {
      if (recovery.length) {
        setCodes(recovery);
        setPhase('codes');
      } else enter(m);
    }} />;
  }

  if (me.device.status !== 'approved') return <PendingScreen client={client} me={me} link={link} onApproved={setMe} onSignOut={signOut} />;
  if (target) return <SessionScreen client={client} host={target} onClose={() => setTarget(null)} />;
  return <Home client={client} me={me} link={link} onMe={setMe} onConnect={setTarget} onSignOut={signOut} />;
}

export const Brand = () => <p className="brand"><img src="/icon.svg" alt={APP_NAME} width="64" height="64" /></p>;
