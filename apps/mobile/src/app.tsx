import { useCallback, useEffect, useState } from 'preact/hooks';
import { IndexedDbStore, NoiDeskClient, type DeviceView, type Me } from '@noidesk/core';
import { goBack } from './lib/native.ts';
import { Button, errorText } from './ui.tsx';
import { Devices } from './screens/Devices.tsx';
import { Login } from './screens/Login.tsx';
import { Pending } from './screens/Pending.tsx';
import { Session } from './screens/Session.tsx';

const client = new NoiDeskClient({ store: new IndexedDbStore('noidesk-mobile') });
// End-to-end tests read state through this; it holds no key or password.
if (import.meta.env.MODE === 'e2e') Object.assign(window, { client, goBack });

export function App() {
  const [me, setMe] = useState<Me | null>(null);
  const [phase, setPhase] = useState<'boot' | 'login' | 'in' | 'stuck'>('boot');
  const [problem, setProblem] = useState('');
  const [target, setTarget] = useState<DeviceView | null>(null);
  const [notice, setNotice] = useState('');

  const boot = useCallback(async () => {
    setPhase('boot');
    if (!globalThis.crypto?.subtle || !globalThis.RTCPeerConnection) {
      setProblem('Máy này thiếu phần mã hoá hoặc WebRTC mà LRemote cần. Hãy cập nhật hệ điều hành; trên Android thì cập nhật thêm Android System WebView.');
      return setPhase('stuck');
    }
    try {
      const m = await client.restore();
      setMe(m);
      setPhase(m ? 'in' : 'login');
      if (m) client.connect();
    } catch (e) {
      // When revoked, the client has already erased the key; anything else means the server is out of reach.
      if (!client.identity) return setPhase('login');
      setProblem(errorText(e));
      setPhase('stuck');
    }
  }, []);

  useEffect(() => {
    void boot();
    const off = client.on('signedOut', () => {
      setMe(null);
      setTarget(null);
      setPhase('login');
    });
    // The OS freezes backgrounded apps, so the old message channel may be dead without saying so.
    const onVisible = () => {
      if (!document.hidden && client.identity) client.probe();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      off();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  const entered = (m: Me) => {
    setMe(m);
    setNotice('');
    setPhase('in');
    client.connect();
  };
  const signOut = async () => {
    await client.signOut();
    setNotice('Đã đăng xuất. Lần sau đăng nhập, thiết bị này cần được duyệt lại.');
  };

  if (phase === 'boot') return <main class="center"><p class="muted" role="status">Đang mở…</p></main>;
  if (phase === 'stuck') {
    return (
      <main class="center">
        <h1>Chưa vào được</h1>
        <p role="alert">{problem}</p>
        <Button onClick={() => void boot()}>Thử lại</Button>
        {client.identity && <Button kind="plain" onClick={() => void signOut()}>Đăng xuất khỏi máy này</Button>}
      </main>
    );
  }
  if (phase === 'login' || !me) return <Login client={client} notice={notice} onDone={entered} />;
  if (me.device.status !== 'approved') return <Pending client={client} me={me} onChange={setMe} onCancel={() => void signOut()} />;
  if (target) return <Session key={target.id} client={client} device={target} onExit={() => setTarget(null)} />;
  return <Devices client={client} me={me} onOpen={setTarget} onSignOut={signOut} />;
}
