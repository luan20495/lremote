import { APP_NAME, ApiError, historyDetail, historyTitle, PASSWORD_MIN, passwordProblem, qrPath, type DeviceView, type HistoryItem, type LRemoteClient, type Me } from '@lremote/core';
import { useEffect, useState } from 'react';
import { clockText, dayText, platformText, timeText } from '../env.js';
import { Browser, Check, Chevron, Computer, Phone, Tablet } from '../icons.js';
import { Ask, Code, CodeField, Fact, Field, Group, PasswordField, Problem, Sheet, Spinner, submitting, useAction } from '../ui.js';

export interface Row extends DeviceView {
  code: string;
  trusted: boolean;
}
interface DeviceSheet { client: LRemoteClient; device: Row; onClose: () => void; onDone: () => void }

/** Browsers name themselves after their device, for example "Safari trên iPhone". */
export function DeviceIcon({ device, size }: { device: DeviceView; size?: number }) {
  const Icon = device.canHost ? Computer : /iPad/.test(device.name) ? Tablet : device.platform !== 'web' || /iPhone|Android/.test(device.name) ? Phone : Browser;
  return <Icon {...(size ? { size } : {})} />;
}

/** What changes who is in the account needs the password again, so that a stolen browser or a running script is not enough. */
const Again = ({ value, onChange }: { value: string; onChange: (v: string) => void }) => <Group><PasswordField label="Mật khẩu của tài khoản" short="Mật khẩu" value={value} onChange={onChange} /></Group>;

export function Approve({ client, device, onClose, onDone }: DeviceSheet) {
  const [password, setPassword] = useState('');
  const { busy, error, run } = useAction();
  return (
    <Ask title={`Duyệt “${device.name}”?`} cancel="Để sau" onClose={onClose} onSubmit={() => void run(async () => { await client.approve(device, password); onDone(); })} buttons={(
      <>
        <button className="primary" disabled={busy}>Mã khớp, duyệt</button>
        <button type="button" className="danger" disabled={busy} onClick={() => void run(async () => { await client.reject(device.id); onDone(); })}>Từ chối</button>
      </>
    )}>
      <Code>{device.code}</Code>
      <p>Chỉ duyệt khi thiết bị kia đang hiện đúng mã này. Duyệt xong, nó xem và điều khiển được các máy của bạn mà không phải hỏi lại, trừ máy để chế độ hỏi mỗi lần.</p>
      <Again value={password} onChange={setPassword} />
      <Problem text={error} />
    </Ask>
  );
}

export function Trust({ client, device, onClose, onDone }: DeviceSheet) {
  const { busy, error, run } = useAction();
  return (
    <Ask title={`Xác minh “${device.name}”`} cancel="Để sau" onClose={onClose}
      buttons={<button className="primary" disabled={busy} onClick={() => void run(async () => { await client.trustLocally(device); onDone(); })}>Mã khớp, tin thiết bị</button>}>
      <Code>{device.code}</Code>
      <p>Thiết bị này không có chữ ký duyệt mà trình duyệt kiểm tra được, thường do nó vào bằng mã khôi phục. Mở {APP_NAME} trên thiết bị đó và so mã của nó với mã này.</p>
      <Problem text={error} />
    </Ask>
  );
}

/** One device: rename it here, or take it out of the account. */
export function Details({ client, device, own, state, onClose, onDone, onTrust, onRevoke }: DeviceSheet & { own: boolean; state: string; onTrust: () => void; onRevoke: () => void }) {
  const [name, setName] = useState(device.name);
  const { busy, error, run } = useAction();
  const next = name.trim();
  return (
    <Sheet title="Chi tiết" onClose={onClose} action={{ label: 'Lưu', disabled: busy || !next || next === device.name }} onSubmit={() => void run(async () => { await client.rename(device.id, next); onDone(); })}>
      <div className="hero"><span className="tile"><DeviceIcon device={device} size={32} /></span></div>
      <Group><Field label="Tên thiết bị" short="Tên">{(f) => <input {...f} required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />}</Field></Group>
      <Problem text={error} />
      <Group note="Mã này phải giống mã hiện trên chính thiết bị đó.">
        <Fact name="Loại">{platformText(device.platform)}{own && ', trình duyệt này'}</Fact>
        <Fact name="Trạng thái">{state}</Fact>
        <Fact name="Thêm vào">{timeText(device.createdAt)}</Fact>
        <Fact name="Mã"><code>{device.code}</code></Fact>
      </Group>
      {!device.trusted && <Group><li><button type="button" className="row accent" onClick={onTrust}>Xác minh thiết bị</button></li></Group>}
      {!own && <Group><li><button type="button" className="row danger" onClick={onRevoke}>Thu hồi thiết bị</button></li></Group>}
    </Sheet>
  );
}

export function Revoke({ client, device, admitted, onClose, onDone }: DeviceSheet & { admitted: Row[] }) {
  // Preselected: what a stolen device has let in must not stay behind. Not when this browser is among them.
  const [cascade, setCascade] = useState(!admitted.some((d) => d.id === client.identity?.deviceId));
  const [password, setPassword] = useState('');
  const { busy, error, run } = useAction();
  return (
    <Ask title={`Thu hồi “${device.name}”?`} onClose={onClose} onSubmit={() => void run(async () => { await client.revoke(device.id, password, cascade ? 'too' : admitted.map((d) => d.id)); onDone(); })}
      buttons={<button className="danger" disabled={busy}>Thu hồi</button>}>
      <p>Thiết bị bị đăng xuất ngay và phiên điều khiển đang chạy sẽ ngắt. Muốn dùng lại thì phải đăng nhập và duyệt từ đầu.</p>
      {admitted.length > 0 && (
        <>
          <label className="check">
            <input type="checkbox" checked={cascade} onChange={(e) => setCascade(e.target.checked)} />
            <span>Thu hồi cả thiết bị do nó duyệt: {admitted.map((c) => (c.id === client.identity?.deviceId ? `${c.name} (trình duyệt này)` : c.name)).join(', ')}</span>
          </label>
          <p>Bỏ chọn chỉ khi bạn chắc chắn những thiết bị này là của mình.</p>
        </>
      )}
      <Again value={password} onChange={setPassword} />
      <Problem text={error} />
    </Ask>
  );
}

/**
 * A new device signs in by itself and then waits for approval, so there is nothing to press here.
 * Only when strangers have used up the password tries does the server turn new devices away; the button lets one in.
 * The server's message names that button, so keep its words the same.
 */
export function AddDevice({ client, until, onOpened, onClose }: { client: LRemoteClient; until: Date | null; onOpened: (until: Date) => void; onClose: () => void }) {
  const [password, setPassword] = useState('');
  const { busy, error, run } = useAction();
  return (
    <Sheet title="Thêm thiết bị" onClose={onClose}>
      <Group><li className="prose">Mở {APP_NAME} hoặc trang này trên thiết bị mới rồi đăng nhập. Sau đó so mã và duyệt ở đây, một lần là dùng mãi.</li></Group>
      <details open={until !== null}>
        <summary>Thiết bị mới báo máy chủ tạm không nhận?<Chevron size={16} /></summary>
        <p className="quiet">Có người thử sai mật khẩu quá nhiều lần từ internet. Bấm nút dưới đây rồi đăng nhập lại trên thiết bị đó.</p>
        {until
          ? <p className="opened" role="status"><Check /><span>Một thiết bị mới đăng nhập được tới {clockText(until)}. Bạn vẫn phải so mã rồi duyệt.</span></p>
          : <form onSubmit={submitting(() => void run(async () => onOpened(await client.allowNewDevice(password))))}><Again value={password} onChange={setPassword} /><button className="big" disabled={busy}>Cho thiết bị mới vào từ internet, 10 phút</button></form>}
        <Problem text={error} />
      </details>
    </Sheet>
  );
}

export function History({ client, onClose }: { client: LRemoteClient; onClose: () => void }) {
  const [items, setItems] = useState<HistoryItem[] | null>(null);
  const { error, run } = useAction();
  // `run` is new on every render and would load the list again each time.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => void run(async () => setItems(await client.history())), [client]);
  const days = new Map<string, HistoryItem[]>();
  for (const h of items ?? []) {
    const day = dayText(h.at);
    days.set(day, [...(days.get(day) ?? []), h]);
  }
  return (
    <Sheet title="Lịch sử" onClose={onClose}>
      <Problem text={error} />
      {!items && !error && <p className="quiet waiting" role="status"><Spinner /><span>Đang tải…</span></p>}
      {[...days].map(([day, list]) => (
        <Group key={day} title={day}>{list.map((h, i) => {
          const about = historyDetail(h);
          return (
            <li key={i}>
              <span className="text"><span>{historyTitle(h)}</span>{about && <span className="quiet">{about}</span>}</span>
              <time className="value" dateTime={h.at}>{clockText(new Date(h.at))}</time>
            </li>
          );
        })}</Group>
      ))}
    </Sheet>
  );
}

export function Password({ client, second, onMe, onClose }: { client: LRemoteClient; second: boolean; onMe: (me: Me) => void; onClose: () => void }) {
  const [code, setCode] = useState('');
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [ok, setOk] = useState(false);
  const { busy, error, run } = useAction();
  if (ok) return <Sheet title="Đổi mật khẩu" onClose={onClose}><p className="opened" role="status"><Check /><span>Đã đổi mật khẩu. Các thiết bị đã duyệt vẫn dùng bình thường.</span></p></Sheet>;
  return (
    <Sheet title="Đổi mật khẩu" onClose={onClose} action={{ label: 'Lưu', disabled: busy || !current || !next }} onSubmit={() => void run(async () => {
      const weak = passwordProblem(next);
      if (weak) throw new ApiError(0, 'weak_password', weak);
      await client.changePassword(current, next, code.trim() || undefined);
      setOk(true);
      void client.reloadMe().then(onMe, () => undefined);
    })}>
      <Group note={`Mật khẩu mới có ít nhất ${PASSWORD_MIN} ký tự.`}>
        <PasswordField label="Mật khẩu hiện tại" short="Hiện tại" value={current} onChange={setCurrent} />
        <PasswordField label="Mật khẩu mới" short="Mới" value={next} onChange={setNext} fresh />
        {second && <CodeField value={code} onChange={setCode} />}
      </Group>
      <Problem text={error} />
    </Sheet>
  );
}

/** Turns the second step for new devices on or off: password, then the code of an authenticator app. */
export function SecondStep({ client, on, onMe, onClose }: { client: LRemoteClient; on: boolean; onMe: (me: Me) => void; onClose: () => void }) {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [offer, setOffer] = useState<{ secret: string; qr: ReturnType<typeof qrPath> } | null>(null);
  const [done, setDone] = useState('');
  const { busy, error, run } = useAction();
  const title = 'Xác thực hai bước';
  if (done) return <Sheet title={title} onClose={onClose}><p className="opened" role="status"><Check /><span>{done}</span></p></Sheet>;
  if (offer) {
    return (
      <Sheet title={title} onClose={onClose} action={{ label: 'Bật', disabled: busy || !code.trim() }} onSubmit={() => void run(async () => { onMe(await client.turnOnSecondStep(code.trim())); setDone('Đã bật. Từ giờ thiết bị mới cần cả mật khẩu và mã xác thực.'); })}>
        <p>Trong ứng dụng xác thực trên điện thoại (Google Authenticator, 1Password, Mật khẩu của Apple…), thêm tài khoản mới rồi quét hình này. Nếu đang mở trang trên chính điện thoại đó, chép khoá bên dưới vào ứng dụng.</p>
        <svg className="qr" viewBox={`0 0 ${offer.qr.size} ${offer.qr.size}`} role="img" aria-label="Mã QR cho ứng dụng xác thực"><rect width={offer.qr.size} height={offer.qr.size} fill="#fff" /><path d={offer.qr.d} fill="#000" /></svg>
        <p className="secret"><code>{offer.secret}</code></p>
        <Group note="Nhập mã 6 số mà ứng dụng đang hiện."><CodeField value={code} onChange={setCode} /></Group>
        <Problem text={error} />
      </Sheet>
    );
  }
  return (
    <Sheet title={title} onClose={onClose} action={{ label: on ? 'Tắt' : 'Tiếp', disabled: busy || !password || (on && !code.trim()) }} onSubmit={() => void run(async () => {
      if (on) {
        onMe(await client.turnOffSecondStep(password, code.trim()));
        return setDone('Đã tắt. Thiết bị mới giờ chỉ cần mật khẩu.');
      }
      const o = await client.offerSecondStep(password);
      setOffer({ secret: o.secret, qr: qrPath(o.uri) });
    })}>
      <p>{on ? 'Đang bật. Thiết bị mới phải có mật khẩu và mã trong ứng dụng xác thực. Mất điện thoại thì dùng một mã khôi phục.' : 'Bật lên thì người biết mật khẩu của bạn vẫn không vào được nếu không có mã trên điện thoại của bạn.'}</p>
      <Group>
        <PasswordField label="Mật khẩu của tài khoản" short="Mật khẩu" value={password} onChange={setPassword} />
        {on && <CodeField value={code} onChange={setCode} />}
      </Group>
      <Problem text={error} />
    </Sheet>
  );
}
