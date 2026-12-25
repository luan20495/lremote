import { alertText, APP_NAME, deviceCode, letInBy, type DeviceView, type LinkState, type Me, type LRemoteClient } from '@lremote/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Brand } from './App.js';
import { errorText, platformText, timeText } from './env.js';
import { AddDevice, Approve, Details, DeviceIcon, History, Password, Revoke, SecondStep, Trust, type Row } from './home/sheets.js';
import { Chevron, Clock, Devices, Info, Lock, Person, Plus } from './icons.js';
import { lastHost, saveLastHost } from './touch/prefs.js';
import { Ask, Group, LinkNote, Sheet, Spinner } from './ui.js';

/** `inList`: opened from the sheet with the other devices, so closing it leads back there. */
type Open = { kind: 'approve' | 'trust' | 'details' | 'revoke'; device: Row; inList?: boolean } | { kind: 'devices' | 'add' | 'history' | 'account' | 'password' | 'second' | 'signout' } | null;

/** How a computer is doing, in a few words. */
const hostState = (d: Row) => (d.hosting ? 'Sẵn sàng' : d.online ? 'Đang mở, chưa nhận điều khiển' : d.lastSeenAt ? `Ngoại tuyến từ ${timeText(d.lastSeenAt)}` : 'Ngoại tuyến');

export function Home({ client, me, link, onMe, onConnect, onSignOut }: {
  client: LRemoteClient; me: Me; link: LinkState; onMe: (me: Me) => void; onConnect: (d: DeviceView) => void; onSignOut: () => Promise<void>;
}) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [problem, setProblem] = useState('');
  const [open, setOpen] = useState<Open>(null);
  /** Until when a new device may sign in from the internet. Kept here so that closing the dialog does not forget it. */
  const [doorUntil, setDoorUntil] = useState<Date | null>(null);

  const reload = useCallback(async () => {
    try {
      const list = await client.devices();
      const next = await Promise.all(list.filter((d) => d.status !== 'revoked').map(async (d) => ({
        ...d, code: await deviceCode(d.publicKey), trusted: await client.trusts(d.id, list),
      })));
      setRows(next);
      setProblem('');
    } catch (e) {
      if (client.identity) setProblem(errorText(e));
    }
  }, [client]);

  useEffect(() => {
    void reload();
    return client.on('devices', () => void reload());
  }, [client, reload]);

  /** Something the owner should hear about; stays until it is put away. */
  const [alert, setAlert] = useState<{ title: string; body: string } | null>(null);
  // A device that asks to join shows by itself below.
  useEffect(() => client.on('alert', (a) => a.kind !== 'device.requested' && setAlert(alertText(a))), [client]);

  const [later, setLater] = useState(false);

  const close = () => setOpen((o) => (o && 'inList' in o && o.inList ? { kind: 'devices' } : null));
  const done = () => {
    close();
    void reload();
  };
  const pending = rows?.filter((d) => d.status === 'pending') ?? [];
  const approved = rows?.filter((d) => d.status === 'approved') ?? [];
  // Machines that can be controlled now come first, and among them the one used last.
  const last = lastHost();
  const rank = (d: Row) => Number(d.hosting) * 2 + Number(d.id === last);
  const computers = approved.filter((d) => d.canHost).sort((a, b) => rank(b) - rank(a) || a.name.localeCompare(b.name, 'vi'));
  const own = (d: Row) => Number(d.id === me.device.id);
  const others = approved.filter((d) => !d.canHost).sort((a, b) => own(b) - own(a) || Number(b.online) - Number(a.online) || (b.lastSeenAt ?? '').localeCompare(a.lastSeenAt ?? ''));
  const review = client.toReview(approved);
  const unverified = others.filter((d) => !d.trusted).length;

  useEffect(() => {
    if (!doorUntil) return;
    const t = setTimeout(() => setDoorUntil(null), doorUntil.getTime() - Date.now());
    return () => clearTimeout(t);
  }, [doorUntil]);

  // A new request uses up the opening. Leave the dialog so the request is in view.
  const seen = useRef(new Set<string>());
  useEffect(() => {
    const fresh = (rows ?? []).filter((d) => d.status === 'pending' && !seen.current.has(d.id));
    if (!fresh.length) return;
    for (const d of fresh) seen.current.add(d.id);
    setDoorUntil(null);
    setOpen((o) => (o?.kind === 'add' ? null : o));
  }, [rows]);

  const connect = (d: Row) => {
    saveLastHost(d.id);
    onConnect(d);
  };

  return (
    <>
      <header className="top">
        <Brand />
        <button className="round" onClick={() => setOpen({ kind: 'add' })} aria-label="Thêm thiết bị" title="Thêm thiết bị"><Plus /></button>
        <button className="round" onClick={() => setOpen({ kind: 'account' })} aria-label="Tài khoản" title={me.email}><Person /></button>
      </header>
      <main className="wide">
        <h1>Máy tính</h1>
        {link !== 'online' && rows && <p className="quiet waiting" role="status"><Spinner /><span><LinkNote text="Đang nối lại máy chủ… Trạng thái bên dưới có thể đã cũ." /></span></p>}
        {problem && <div className="problem" role="alert">{problem} <button className="plain" onClick={() => void reload()}>Thử lại</button></div>}

        {alert && <div className="problem notice" role="alert"><strong>{alert.title}</strong><span>{alert.body}</span><button className="plain" onClick={() => setAlert(null)}>Đã hiểu</button></div>}

        {me.oldPassword && !later && <div className="problem notice" role="alert"><strong>Nên đổi mật khẩu một lần</strong><span>Mật khẩu hiện tại đặt từ bản cũ, khi nó còn được gửi qua mạng lúc đăng nhập. Cập nhật {APP_NAME} trên mọi máy trước, rồi đặt mật khẩu mới.</span><span className="row-of"><button className="plain" onClick={() => setOpen({ kind: 'password' })}>Đổi mật khẩu</button><button className="plain" onClick={() => setLater(true)}>Để sau</button></span></div>}

        {review.length > 0 && <div className="problem notice" role="alert"><strong>Những thiết bị này có phải của bạn không?</strong><span>{review.map((d) => d.name).join(', ')} do một thiết bị đã bị thu hồi duyệt vào từ trước. Không nhận ra máy nào thì mở chi tiết của nó rồi thu hồi.</span><button className="plain" onClick={() => void client.reviewed().then(reload)}>Đều là của tôi</button></div>}

        {pending.length > 0 && (
          <div className="pending">
            <Group title="Chờ bạn duyệt">{pending.map((d) => (
              <li key={d.id}>
                <span className="tile"><DeviceIcon device={d} /></span>
                <span className="text"><strong>{d.name}</strong><span className="quiet">{platformText(d.platform)} · {timeText(d.createdAt)}</span></span>
                <button className="primary pill" onClick={() => setOpen({ kind: 'approve', device: d })} aria-label={`Xem mã và duyệt ${d.name}`}>Xem mã</button>
              </li>
            ))}</Group>
          </div>
        )}

        {!rows && !problem && <p className="quiet waiting" role="status"><Spinner /><span>Đang tải danh sách…</span></p>}
        {rows && !computers.length && (
          <div className="empty">
            <h2>Chưa có máy nào để điều khiển.</h2>
            <p className="quiet">Cài {APP_NAME} trên Mac hoặc Windows, đăng nhập {me.email}, rồi duyệt máy đó tại đây.</p>
          </div>
        )}
        {computers.length > 0 && (
          <div className="computers"><Group note={computers.some((d) => d.hosting) && 'Chạm vào máy để điều khiển.'}>{computers.map((d) => (
            <li key={d.id}>
              <button className={`row ${d.hosting ? 'ready' : ''}`} disabled={d.trusted && (!d.hosting || link !== 'online')}
                onClick={() => (d.trusted ? connect(d) : setOpen({ kind: 'trust', device: d }))}
                aria-label={d.trusted ? `Điều khiển ${d.name}` : `Xác minh ${d.name}`} aria-describedby={`state-${d.id}`}>
                <span className="tile"><DeviceIcon device={d} /></span>
                <span className="text">
                  <strong>{d.name}</strong>
                  <span id={`state-${d.id}`} className="quiet">{platformText(d.platform)} · {d.trusted ? <span className="state">{hostState(d)}</span> : <span className="warn-text">Cần xác minh</span>}</span>
                </span>
                <span className="pill go" aria-hidden="true">{d.trusted ? 'Điều khiển' : 'Xác minh'}</span>
              </button>
              <button className="round" onClick={() => setOpen({ kind: 'details', device: d })} aria-label={`Chi tiết ${d.name}`}><Info /></button>
            </li>
          ))}</Group></div>
        )}

        {rows && (
          <Group>
            {others.length > 0 && (
              <li><button className="row" onClick={() => setOpen({ kind: 'devices' })}>
                <Devices /><span className="text">Thiết bị khác</span>
                <span className="value">{unverified ? <span className="warn-text">{unverified} cần xác minh</span> : others.length}</span><Chevron size={16} />
              </button></li>
            )}
            <li><button className="row" onClick={() => setOpen({ kind: 'history' })}><Clock /><span className="text">Lịch sử</span><Chevron size={16} /></button></li>
          </Group>
        )}
      </main>

      {open?.kind === 'devices' && (
        <Sheet title="Thiết bị khác" onClose={() => setOpen(null)}>
          <Group note="Các thiết bị này chỉ dùng để điều khiển. Thu hồi những thiết bị bạn không còn dùng.">{others.map((d) => (
            <li key={d.id}>
              <button className="row" onClick={() => setOpen({ kind: 'details', device: d, inList: true })} aria-label={`Chi tiết ${d.name}`} aria-describedby={`state-${d.id}`}>
                <span className="tile"><DeviceIcon device={d} /></span>
                <span className="text">
                  <strong>{d.name}</strong>
                  <span id={`state-${d.id}`} className="quiet">
                    {own(d) ? 'Trình duyệt này' : d.online ? 'Đang mở' : d.lastSeenAt ? `Dùng lần cuối ${timeText(d.lastSeenAt)}` : 'Chưa dùng'}
                    {!d.trusted && <> · <span className="warn-text">Cần xác minh</span></>}
                  </span>
                </span>
                <Chevron size={16} />
              </button>
            </li>
          ))}</Group>
        </Sheet>
      )}
      {open?.kind === 'details' && (
        <Details client={client} device={open.device} own={open.device.id === me.device.id} state={open.device.canHost ? hostState(open.device) : open.device.online ? 'Đang mở' : 'Ngoại tuyến'}
          onClose={close} onDone={done} onTrust={() => setOpen({ ...open, kind: 'trust' })} onRevoke={() => setOpen({ ...open, kind: 'revoke' })} />
      )}
      {open?.kind === 'approve' && <Approve client={client} device={open.device} onClose={close} onDone={done} />}
      {open?.kind === 'trust' && <Trust client={client} device={open.device} onClose={close} onDone={done} />}
      {open?.kind === 'revoke' && <Revoke client={client} device={open.device} admitted={letInBy(open.device.id, rows ?? [])} onClose={close} onDone={done} />}
      {open?.kind === 'add' && <AddDevice client={client} until={doorUntil} onOpened={setDoorUntil} onClose={close} />}
      {open?.kind === 'history' && <History client={client} onClose={close} />}
      {open?.kind === 'account' && (
        <Sheet title="Tài khoản" onClose={close}>
          <div className="hero"><span className="tile"><Person size={32} /></span><strong>{me.email}</strong></div>
          <Group><li><button className="row" onClick={() => setOpen({ kind: 'password' })}><Lock /><span className="text">Đổi mật khẩu</span><Chevron size={16} /></button></li>
            <li><button className="row" onClick={() => setOpen({ kind: 'second' })}><Lock /><span className="text">Xác thực hai bước</span><span className="value">{me.secondStep ? 'Đang bật' : 'Đang tắt'}</span><Chevron size={16} /></button></li></Group>
          <Group><li><button className="row danger" onClick={() => setOpen({ kind: 'signout' })}>Đăng xuất</button></li></Group>
        </Sheet>
      )}
      {open?.kind === 'password' && <Password client={client} second={me.secondStep === true} onMe={onMe} onClose={close} />}
      {open?.kind === 'second' && <SecondStep client={client} on={me.secondStep === true} onMe={onMe} onClose={close} />}
      {open?.kind === 'signout' && (
        <Ask title="Đăng xuất khỏi trình duyệt này?" onClose={close} buttons={<button className="danger" onClick={() => void onSignOut()}>Đăng xuất</button>}>
          <p>Khoá của trình duyệt sẽ bị xoá. Lần sau đăng nhập, bạn cần duyệt lại từ một thiết bị khác hoặc dùng mã khôi phục.</p>
          {approved.length === 1 && <p className="problem">Đây là thiết bị duy nhất đã duyệt. Hãy chắc rằng bạn còn giữ mã khôi phục.</p>}
        </Ask>
      )}
    </>
  );
}
