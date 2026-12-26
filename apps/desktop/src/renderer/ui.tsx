import { APP_NAME, ApiError, type DeviceView, type Me } from '@lremote/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { desktop, type Status } from './desktop-api.js';
import { client, errorText } from './ui/common.js';
import { RelayWarning, ServerAddress, ServerCard } from './ui/server.js';
import { Onboarding, Pending, RecoveryCodes, SignIn } from './ui/sign-in.js';
import { AccessNotice, AddDevice, DeviceRow, History, PendingCard } from './ui/devices.js';
import { AskForRights } from './ui/rights.js';
import { Permissions, SettingsPage } from './ui/settings.js';
import { UpdateNews } from './ui/update.js';

/** The two sides of this app have a link of their own each, so this window can be online while nobody can control the machine. */
function NotWithinReach({ away }: { away: boolean }) {
  const [long, setLong] = useState(false);
  useEffect(() => {
    setLong(false);
    if (!away) return;
    const t = setTimeout(() => setLong(true), 12_000);
    return () => clearTimeout(t);
  }, [away]);
  return long ? <div className="card warn"><h2>Chưa điều khiển được máy này từ xa</h2>
    <p>Phần nhận điều khiển đang nối lại với máy chủ. Thường chỉ mất vài giây.</p>
    <div className="row"><button onClick={() => void desktop.reachAgain()}>Nối lại ngay</button></div></div> : null;
}

function Main({ me, s, onMe, onSignOut }: { me: Me; s: Status; onMe: (me: Me) => void; onSignOut: () => void }) {
  const [tab, setTab] = useState<'devices' | 'history' | 'settings'>('devices');
  const [list, setList] = useState<DeviceView[] | null>(null);
  const [trust, setTrust] = useState<Record<string, boolean>>({});
  const [link, setLink] = useState(client.link);
  const [error, setError] = useState('');
  const refresh = useCallback(async () => {
    try {
      const l = await client.devices();
      const t = Object.fromEntries(await Promise.all(l.map(async (d) => [d.id, await client.trusts(d.id, l)] as const)));
      setTrust(t);
      setList(l);
      setError('');
    } catch (e) {
      if (client.identity) setError(errorText(e));
    }
  }, []);
  useEffect(() => {
    const offs = [client.on('devices', () => void refresh()), client.on('link', setLink)];
    client.connect();
    void refresh();
    return () => offs.forEach((f) => f());
  }, [refresh]);
  const act = (p: Promise<unknown>) => void p.then(refresh, (e) => setError(errorText(e)));
  const live = list?.filter((d) => d.status === 'approved') ?? [];
  const rows = (ds: DeviceView[]) => ds.map((d) => <DeviceRow key={d.id} d={d} all={live} self={d.id === me.device.id} trusted={trust[d.id] ?? false} s={s} act={act} />);
  const others = live.filter((d) => !d.canHost);
  const review = client.toReview(live);
  const [later, setLater] = useState(false);
  return (
    <div className="app">
      <header><img className="logo" src="logo.svg" alt={APP_NAME} /><span className={`dot ${link === 'online' ? 'on' : ''}`} /><span className="muted small">{link === 'online' ? 'Đã nối máy chủ' : 'Đang nối lại máy chủ…'}</span>
        <nav>{([['devices', 'Thiết bị'], ['history', 'Lịch sử'], ['settings', 'Cài đặt']] as const).map(([k, t]) => <button key={k} aria-current={tab === k ? 'page' : undefined} onClick={() => setTab(k)}>{t}</button>)}</nav></header>
      {s.controlledBy && <div className="card warn row"><div className="grow"><b>{s.controlledBy}</b> đang điều khiển máy này.</div><button className="danger" onClick={() => void desktop.stopSession()}>Ngắt</button></div>}
      {error && <p className="bad" role="alert">{error}</p>}
      {s.settings.hosting && !s.settings.access && <AccessNotice />}
      {s.admin.supported && <AskForRights s={s} me={me} />}
      {tab === 'devices' && <>
        <UpdateNews s={s} />
        {review.length > 0 && <div className="card warn"><h2>Những thiết bị này có phải của bạn không?</h2>
          <p><b>{review.map((d) => d.name).join(', ')}</b> do một thiết bị đã bị thu hồi duyệt vào từ trước. Không nhận ra máy nào thì bấm nút ⋯ cạnh máy đó rồi thu hồi.</p>
          <div className="row"><button onClick={() => act(client.reviewed())}>Đều là của tôi</button></div></div>}
        {list?.filter((d) => d.status === 'pending').map((d) => <PendingCard key={d.id} d={d} act={act} windowsAsks={s.admin.supported && s.settings.hosting && (s.admin.on || localStorage.getItem('lremote-rights-later') !== 'new')} />)}
        {s.settings.hosting && s.permissions.needed && !(s.permissions.screen && s.permissions.input) && <div className="card warn"><h2>Máy này còn thiếu quyền</h2><Permissions s={s} /></div>}
        <NotWithinReach away={s.settings.hosting && !s.controlledBy && link === 'online' && s.agent.link !== 'online'} />
        <RelayWarning />
        {me.oldPassword && !later && <div className="card warn"><h2>Nên đổi mật khẩu một lần</h2>
          <p>Mật khẩu hiện tại đặt từ bản cũ, khi nó còn được gửi qua mạng lúc đăng nhập. Từ bản này mật khẩu không rời thiết bị nữa. Cập nhật {APP_NAME} trên mọi máy trước, rồi đặt mật khẩu mới.</p>
          <div className="row"><button onClick={() => setLater(true)}>Để sau</button><button className="primary" onClick={() => setTab('settings')}>Đổi mật khẩu</button></div></div>}
        <div className="card"><h2>Máy tính</h2>{list ? rows(live.filter((d) => d.canHost)) : <p className="muted">Đang tải…</p>}
          {list && live.filter((d) => d.canHost).length < 2 && <p className="muted" style={{ marginTop: 12 }}>Cài {APP_NAME} lên máy tính khác rồi đăng nhập cùng tài khoản, máy đó sẽ hiện ở đây.</p>}</div>
        {s.server && <ServerCard server={s.server} />}
        {others.length > 0 && <div className="card"><h2>Điện thoại và trình duyệt</h2>{rows(others)}</div>}
        <AddDevice waiting={list?.filter((d) => d.status === 'pending').length ?? 0} />
      </>}
      {tab === 'history' && <History />}
      {tab === 'settings' && <SettingsPage s={s} me={me} onMe={onMe} onSignOut={onSignOut} />}
    </div>
  );
}

function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [s, setS] = useState<Status | null>(null);
  const [offline, setOffline] = useState(false);
  /** How often in a row the key of this machine could not be read. */
  const [unread, setUnread] = useState(0);
  const again = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    desktop.onStatus(setS);
    desktop.onResume(() => client.probe());
    void desktop.status().then(setS);
    const load = () => client.restore().then((m) => { setMe(m); setOffline(false); setUnread(0); }, (e) => {
      if (!client.identity && e instanceof ApiError) return setMe(null);
      // Without a key and without the server's word the store could not be read, for example while an older version is being closed.
      if (client.identity) setUnread(0);
      else setUnread((n) => n + 1);
      setOffline(!!client.identity);
      again.current = setTimeout(load, 4000);
    });
    void load();
    return client.on('signedOut', () => { setMe(null); void desktop.identityChanged(); });
  }, []);
  const approved = useCallback(() => { setMe(client.me); void desktop.identityChanged(); }, []);
  const signOut = () => void client.signOut().catch(() => alert('Chưa đăng xuất được: máy chủ chưa trả lời, và máy này không xoá được khoá của nó. Hãy khởi động lại máy rồi thử lại.'));
  if (me === undefined && unread) return <div className="center"><p className="muted">Chưa đọc được khoá của máy này, đang thử lại…</p>
    {unread > 15 && <div className="card warn"><h2>Vẫn chưa đọc được khoá</h2>
      <p>Hãy khởi động lại máy trước. Nếu vẫn vậy thì đăng nhập lại: máy này sẽ là thiết bị mới và cần được duyệt lại.</p>
      <div className="row"><button onClick={() => { clearTimeout(again.current); setMe(null); }}>Đăng nhập lại</button></div></div>}</div>;
  if (me === undefined || !s) return <div className="center"><p className="muted">{offline ? 'Chưa nối được máy chủ, đang thử lại…' : 'Đang mở…'}</p>
    {offline && <div className="card"><p>Máy chủ đã đổi địa chỉ? Nhập địa chỉ mới, tài khoản và thiết bị vẫn giữ nguyên.</p><ServerAddress as="main" /></div>}</div>;
  if (codes) return <RecoveryCodes codes={codes} onDone={() => setCodes(null)} />;
  if (!me) return <SignIn onDone={(m, c) => { if (c?.length) setCodes(c); setMe(m); void desktop.identityChanged(); }} />;
  if (me.device.status !== 'approved') return <Pending me={me} onApproved={approved} onSignOut={signOut} />;
  if (!s.settings.onboarded) return <Onboarding s={s} />;
  return <Main me={me} s={s} onMe={setMe} onSignOut={signOut} />;
}

createRoot(document.getElementById('root')!).render(<App />);
