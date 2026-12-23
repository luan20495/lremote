import { useCallback, useEffect, useState } from 'preact/hooks';
import { IndexedDbStore, NoiDeskClient, type DeviceView, type Me } from '@noidesk/core';
import { goBack } from './lib/native.ts';
import { Button, errorText } from './ui.tsx';
import { Devices } from './screens/Devices.tsx';
import { Login } from './screens/Login.tsx';
import { Pending } from './screens/Pending.tsx';
import { Session } from './screens/Session.tsx';

const client = new NoiDeskClient({ store: new IndexedDbStore('noidesk-mobile') });
// Kiểm thử đầu cuối đọc trạng thái qua đây; không chứa khoá hay mật khẩu.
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
      setProblem('Máy này thiếu phần mã hoá hoặc WebRTC mà NoiDesk cần. Hãy cập nhật hệ điều hành; trên Android thì cập nhật thêm Android System WebView.');
      return setPhase('stuck');
    }
    try {
      const m = await client.restore();
      setMe(m);
      setPhase(m ? 'in' : 'login');
      if (m) client.connect();
    } catch (e) {
      // Bị thu hồi thì client đã tự xoá khoá; còn lại là chưa tới được máy chủ.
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
    // Hệ điều hành đóng băng app khi xuống nền, nên kênh tin cũ có thể đã chết mà không báo.
    let hiddenAt = 0;
    const onVisible = () => {
      if (document.hidden) hiddenAt = Date.now();
      else if (hiddenAt && Date.now() - hiddenAt > 10_000 && client.identity && client.link !== 'offline') {
        client.disconnect();
        client.connect();
      }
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
