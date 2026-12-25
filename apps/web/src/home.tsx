import { APP_NAME, ApiError, deviceCode, PASSWORD_MIN, passwordProblem, type DeviceView, type HistoryItem, type LinkState, type Me, type LRemoteClient } from '@lremote/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Brand } from './App.js';
import { errorText, platformText, timeText } from './env.js';
import { Code, Dialog, LinkNote, onSubmit, PasswordField, Problem, useAction } from './ui.js';

interface Row extends DeviceView {
  code: string;
  trusted: boolean;
}
type Open = { kind: 'approve' | 'trust' | 'rename' | 'revoke'; device: Row } | { kind: 'add' | 'history' | 'password' | 'signout' } | null;

export function Home({ client, me, link, onConnect, onSignOut }: {
  client: LRemoteClient; me: Me; link: LinkState; onConnect: (d: DeviceView) => void; onSignOut: () => Promise<void>;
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

  const close = () => setOpen(null);
  const done = () => {
    close();
    void reload();
  };
  const pending = rows?.filter((d) => d.status === 'pending') ?? [];
  const approved = rows?.filter((d) => d.status === 'approved') ?? [];
  const computers = approved.filter((d) => d.canHost).sort((a, b) => Number(b.hosting) - Number(a.hosting) || a.name.localeCompare(b.name, 'vi'));
  const others = approved.filter((d) => !d.canHost);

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

  const actions = (d: Row) => (
    <span className="actions">
      <button className="link" onClick={() => setOpen({ kind: 'rename', device: d })} aria-label={`Đổi tên ${d.name}`}>Đổi tên</button>
      {d.id !== me.device.id && <button className="link danger" onClick={() => setOpen({ kind: 'revoke', device: d })} aria-label={`Thu hồi ${d.name}`}>Thu hồi</button>}
    </span>
  );

  return (
    <>
      <header className="top">
        <Brand />
        <span className="who">{me.email}</span>
        <button className="link" onClick={() => setOpen({ kind: 'add' })}>Thêm thiết bị</button>
        <button className="link" onClick={() => setOpen({ kind: 'history' })}>Lịch sử</button>
        <button className="link" onClick={() => setOpen({ kind: 'password' })}>Đổi mật khẩu</button>
        <button className="link" onClick={() => setOpen({ kind: 'signout' })}>Đăng xuất</button>
      </header>
      <main className="wide">
        {link !== 'online' && rows && <p className="notice" role="status"><LinkNote text="Đang nối lại máy chủ… Trạng thái bên dưới có thể đã cũ." /></p>}
        {problem && <div className="problem" role="alert">{problem} <button className="link" onClick={() => void reload()}>Thử lại</button></div>}

        {pending.length > 0 && (
          <section className="pending" aria-labelledby="h-pending">
            <h2 id="h-pending">Chờ bạn duyệt</h2>
            <ul>{pending.map((d) => (
              <li key={d.id}>
                <div><strong>{d.name}</strong><span className="quiet">{platformText(d.platform)}, xin vào lúc {timeText(d.createdAt)}</span></div>
                <button className="primary" onClick={() => setOpen({ kind: 'approve', device: d })}>Xem mã và duyệt</button>
              </li>
            ))}</ul>
          </section>
        )}

        <section aria-labelledby="h-computers">
          <h1 id="h-computers">Máy tính</h1>
          {!rows && !problem && <p className="quiet" role="status">Đang tải danh sách…</p>}
          {rows && !computers.length && <p className="empty">Chưa có máy nào để điều khiển. Cài {APP_NAME} trên Mac hoặc Windows, đăng nhập {me.email}, rồi duyệt máy đó tại đây.</p>}
          <ul>{computers.map((d) => (
            <li key={d.id} className="computer">
              <span className={`dot ${d.hosting ? 'on' : ''}`} aria-hidden="true" />
              <div>
                <strong>{d.name}</strong>
                <span className="quiet">
                  {platformText(d.platform)}, {d.hosting ? 'sẵn sàng' : d.online ? 'đang mở app nhưng chưa bật nhận điều khiển' : d.lastSeenAt ? `ngoại tuyến từ ${timeText(d.lastSeenAt)}` : 'ngoại tuyến'}
                </span>
                {actions(d)}
              </div>
              {d.trusted
                ? <button className="primary" disabled={!d.hosting || link !== 'online'} onClick={() => onConnect(d)} aria-label={`Điều khiển ${d.name}`}>Điều khiển</button>
                : <button onClick={() => setOpen({ kind: 'trust', device: d })} aria-label={`Xác minh ${d.name}`}>Cần xác minh</button>}
            </li>
          ))}</ul>
        </section>

        {others.length > 0 && (
          <section aria-labelledby="h-others">
            <h2 id="h-others">Thiết bị chỉ dùng để điều khiển</h2>
            <ul>{others.map((d) => (
              <li key={d.id}>
                <span className={`dot ${d.online ? 'on' : ''}`} aria-hidden="true" />
                <div>
                  <strong>{d.name}</strong>
                  <span className="quiet">
                    {d.id === me.device.id ? 'Trình duyệt này' : `${platformText(d.platform)}, `}{d.id === me.device.id ? '' : d.online ? 'đang mở' : d.lastSeenAt ? `dùng lần cuối ${timeText(d.lastSeenAt)}` : 'chưa dùng'}
                    {!d.trusted && ', chưa xác minh'}
                  </span>
                  {actions(d)}
                </div>
                {!d.trusted && <button onClick={() => setOpen({ kind: 'trust', device: d })} aria-label={`Xác minh ${d.name}`}>Cần xác minh</button>}
              </li>
            ))}</ul>
          </section>
        )}
      </main>

      {open?.kind === 'approve' && <Approve client={client} device={open.device} onClose={close} onDone={done} />}
      {open?.kind === 'trust' && <Trust client={client} device={open.device} onClose={close} onDone={done} />}
      {open?.kind === 'rename' && <Rename client={client} device={open.device} onClose={close} onDone={done} />}
      {open?.kind === 'revoke' && <Revoke client={client} device={open.device} children={approvedUnder(open.device.id, rows ?? [])} onClose={close} onDone={done} />}
      {open?.kind === 'add' && <AddDevice client={client} until={doorUntil} onOpened={setDoorUntil} onClose={close} />}
      {open?.kind === 'history' && <History client={client} onClose={close} />}
      {open?.kind === 'password' && <Password client={client} onClose={close} />}
      {open?.kind === 'signout' && (
        <Dialog title="Đăng xuất khỏi trình duyệt này?" onClose={close}>
          <p>Khoá của trình duyệt sẽ bị xoá. Lần sau đăng nhập, bạn cần duyệt lại từ một thiết bị khác hoặc dùng mã khôi phục.</p>
          {approved.length === 1 && <p className="problem">Đây là thiết bị duy nhất đã duyệt. Hãy chắc rằng bạn còn giữ mã khôi phục.</p>}
          <div className="buttons"><button onClick={close}>Huỷ</button><button className="danger" onClick={() => void onSignOut()}>Đăng xuất</button></div>
        </Dialog>
      )}
    </>
  );
}

/** Every device admitted by a signature from `id`, directly or indirectly. */
function approvedUnder(id: string, rows: Row[]): Row[] {
  const out: Row[] = [];
  const queue = [id];
  for (let cur = queue.shift(); cur; cur = queue.shift()) {
    for (const d of rows) {
      if (d.approvedBy !== cur || d.id === id || out.includes(d)) continue;
      out.push(d);
      queue.push(d.id);
    }
  }
  return out;
}

interface DeviceDialog { client: LRemoteClient; device: Row; onClose: () => void; onDone: () => void }

function Approve({ client, device, onClose, onDone }: DeviceDialog) {
  const { busy, error, run } = useAction();
  return (
    <Dialog title={`Duyệt “${device.name}”?`} onClose={onClose}>
      <p>Chỉ duyệt khi thiết bị kia đang hiện đúng mã này. Duyệt xong, nó xem và điều khiển được các máy của bạn mà không phải hỏi lại, trừ máy để chế độ hỏi mỗi lần.</p>
      <Code>{device.code}</Code>
      <Problem text={error} />
      <div className="buttons">
        <button onClick={onClose}>Để sau</button>
        <button className="danger" disabled={busy} onClick={() => void run(async () => { await client.revoke(device.id); onDone(); })}>Từ chối</button>
        <button className="primary" disabled={busy} onClick={() => void run(async () => { await client.approve(device); onDone(); })}>Mã khớp, duyệt</button>
      </div>
    </Dialog>
  );
}

function Trust({ client, device, onClose, onDone }: DeviceDialog) {
  const { busy, error, run } = useAction();
  return (
    <Dialog title={`Xác minh “${device.name}”`} onClose={onClose}>
      <p>Thiết bị này không có chữ ký duyệt mà trình duyệt kiểm tra được, thường do nó vào bằng mã khôi phục. Mở {APP_NAME} trên thiết bị đó và so mã của nó với mã này.</p>
      <Code>{device.code}</Code>
      <Problem text={error} />
      <div className="buttons">
        <button onClick={onClose}>Để sau</button>
        <button className="primary" disabled={busy} onClick={() => void run(async () => { await client.trustLocally(device); onDone(); })}>Mã khớp, tin thiết bị</button>
      </div>
    </Dialog>
  );
}

function Rename({ client, device, onClose, onDone }: DeviceDialog) {
  const [name, setName] = useState(device.name);
  const { busy, error, run } = useAction();
  return (
    <Dialog title="Đổi tên thiết bị" onClose={onClose}>
      <form onSubmit={onSubmit(() => void run(async () => { await client.rename(device.id, name.trim()); onDone(); }))}>
        <label>Tên mới<input required autoFocus maxLength={80} pattern=".*\S.*" value={name} onChange={(e) => setName(e.target.value)} /></label>
        <Problem text={error} />
        <div className="buttons"><button type="button" onClick={onClose}>Huỷ</button><button className="primary" disabled={busy}>Lưu tên</button></div>
      </form>
    </Dialog>
  );
}

function Revoke({ client, device, children, onClose, onDone }: DeviceDialog & { children: Row[] }) {
  // Revoking the whole group may include this browser, so it is not preselected.
  const [cascade, setCascade] = useState(false);
  const { busy, error, run } = useAction();
  return (
    <Dialog title={`Thu hồi “${device.name}”?`} onClose={onClose}>
      <p>Thiết bị bị đăng xuất ngay và phiên điều khiển đang chạy sẽ ngắt. Muốn dùng lại thì phải đăng nhập và duyệt từ đầu.</p>
      {children.length > 0 && (
        <label className="check">
          <input type="checkbox" checked={cascade} onChange={(e) => setCascade(e.target.checked)} />
          <span>Thu hồi cả thiết bị do nó duyệt: {children.map((c) => (c.id === client.identity?.deviceId ? `${c.name} (trình duyệt này)` : c.name)).join(', ')}</span>
        </label>
      )}
      {children.length > 0 && <p className="quiet">Nên chọn nếu thiết bị bị mất hoặc bị người khác dùng.</p>}
      <Problem text={error} />
      <div className="buttons">
        <button onClick={onClose}>Huỷ</button>
        <button className="danger" disabled={busy} onClick={() => void run(async () => { await client.revoke(device.id, cascade); onDone(); })}>Thu hồi</button>
      </div>
    </Dialog>
  );
}

/** A server at home refuses unknown devices from the internet until an approved device lets one in. */
function AddDevice({ client, until, onOpened, onClose }: { client: LRemoteClient; until: Date | null; onOpened: (until: Date) => void; onClose: () => void }) {
  const { busy, error, run } = useAction();
  return (
    <Dialog title="Thêm thiết bị" onClose={onClose}>
      <p><strong>Cùng mạng:</strong> mở {APP_NAME} hoặc trang này trên thiết bị mới rồi đăng nhập.</p>
      <p><strong>Từ internet:</strong> bấm nút dưới đây trước, rồi đăng nhập trên thiết bị mới.</p>
      {until
        ? <p className="notice" role="status">Một thiết bị mới đăng nhập được tới {until.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}. Bạn vẫn phải so mã rồi duyệt.</p>
        : <button className="primary" disabled={busy} onClick={() => void run(async () => onOpened(await client.allowNewDevice()))}>Cho thiết bị mới vào từ internet, 10 phút</button>}
      <Problem text={error} />
      <div className="buttons"><button onClick={onClose}>Đóng</button></div>
    </Dialog>
  );
}

const KINDS: Record<string, string> = {
  'account.created': 'Tạo tài khoản', 'login.failed': 'Đăng nhập sai mật khẩu', 'device.requested': 'Xin vào tài khoản', 'device.recovered': 'Vào bằng mã khôi phục',
  'device.approved': 'Duyệt thiết bị', 'pairing.opened': 'Mở cho thiết bị mới từ internet', 'device.revoked': 'Thu hồi thiết bị', 'password.changed': 'Đổi mật khẩu', 'password.reset': 'Đặt lại mật khẩu trên máy chủ',
  'session.opened': 'Bắt đầu điều khiển', 'session.ended': 'Kết thúc điều khiển',
};

function History({ client, onClose }: { client: LRemoteClient; onClose: () => void }) {
  const [items, setItems] = useState<HistoryItem[] | null>(null);
  const { error, run } = useAction();
  // `run` is new on every render and would load the list again each time.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => void run(async () => setItems(await client.history())), [client]);
  return (
    <Dialog title="Lịch sử" onClose={onClose}>
      <Problem text={error} />
      {!items && !error && <p className="quiet">Đang tải…</p>}
      <ul className="history">{items?.map((h, i) => (
        <li key={i}><time dateTime={h.at}>{timeText(h.at)}</time><span>{KINDS[h.kind] ?? h.kind}{h.detail ? `: ${h.detail}` : ''}{h.deviceName && h.deviceName !== h.detail && <span className="quiet"> từ {h.deviceName}</span>}</span></li>
      ))}</ul>
      <div className="buttons"><button autoFocus onClick={onClose}>Đóng</button></div>
    </Dialog>
  );
}

function Password({ client, onClose }: { client: LRemoteClient; onClose: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [ok, setOk] = useState(false);
  const { busy, error, run } = useAction();
  if (ok) return <Dialog title="Đã đổi mật khẩu" onClose={onClose}><p>Các thiết bị đã duyệt vẫn dùng bình thường.</p><div className="buttons"><button className="primary" onClick={onClose}>Đóng</button></div></Dialog>;
  return (
    <Dialog title="Đổi mật khẩu" onClose={onClose}>
      <form onSubmit={onSubmit(() => void run(async () => {
        const weak = passwordProblem(next);
        if (weak) throw new ApiError(0, 'weak_password', weak);
        await client.changePassword(current, next);
        setOk(true);
      }))}>
        <PasswordField label="Mật khẩu hiện tại" value={current} onChange={setCurrent} />
        <PasswordField label="Mật khẩu mới" value={next} onChange={setNext} fresh hint={`Ít nhất ${PASSWORD_MIN} ký tự.`} />
        <Problem text={error} />
        <div className="buttons"><button type="button" onClick={onClose}>Huỷ</button><button className="primary" disabled={busy}>Đổi mật khẩu</button></div>
      </form>
    </Dialog>
  );
}
