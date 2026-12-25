/**
 * Full control of this PC: administrator windows, Windows' administrator prompts and the lock screen. LRemote asks for it
 * by itself once, and again only when Windows leaves no other way: a new version of the helper, a new version of the
 * server's service, or a device that was approved on this very PC. See docs/WINDOWS-SERVICE.md.
 */
import { APP_NAME, vouchFor, type DeviceView, type Me } from '@lremote/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { desktop, type Status } from '../desktop-api.js';
import { client, Dialog, errorText } from './common.js';

type Reason = 'new' | 'version' | 'devices';
export interface Rights {
  /** Other devices of this account that this PC trusts; null: not known yet. */
  mine: DeviceView[] | null;
  /** Those with full control now. */
  able: DeviceView[];
  missing: DeviceView[];
  /** On the list, but no device of this account any more. */
  gone: boolean;
  /** Why Windows has to be asked. */
  reason: Reason | null;
  /** Throws when the person or Windows says no. */
  grant(): Promise<void>;
}

export function useRights({ admin, service }: Status, me: Me): Rights {
  const [all, setAll] = useState<{ mine: DeviceView[]; list: DeviceView[] } | null>(null);
  useEffect(() => {
    const load = () => void client.devices().then(async (list) => {
      const ok = await Promise.all(list.map(async (d) => d.status === 'approved' && d.id !== me.device.id && (await client.trusts(d.id, list))));
      setAll({ list, mine: list.filter((_d, i) => ok[i]) });
    }, () => undefined);
    load();
    return client.on('devices', load);
  }, [me.device.id]);
  const host = client.identity?.publicKey ?? '';
  const mine = all?.mine ?? null;
  const isAble = (d: DeviceView) => admin.host === host && (admin.devices.includes(d.publicKey) || vouchFor(client.identity?.accountId ?? '', d.id, all!.list, admin.devices, host) !== null);
  const able = admin.on ? (mine ?? []).filter(isAble) : [];
  const missing = (mine ?? []).filter((d) => !able.includes(d));
  const reason: Reason | null = !mine?.length ? null : !admin.on ? 'new' : admin.outdated || (service.on && service.outdated) ? 'version' : missing.length ? 'devices' : null;
  return {
    mine, able, missing, reason,
    gone: admin.on && !!mine && admin.devices.some((k) => !mine.some((d) => d.publicKey === k)),
    grant: () => desktop.adminInput({ host, devices: (mine ?? []).map((d) => d.publicKey) }),
  };
}

/** What the person said no to, so that it is not asked again until something new comes up. */
const LATER = 'lremote-rights-later';
const sign = (r: Rights, version: string) => (r.reason === 'new' ? 'new' : r.reason === 'version' ? `version ${version}` : `devices ${r.missing.map((d) => d.id).sort().join()}`);
/** Turned off on purpose is a no to the first question. */
export const doNotAsk = () => localStorage.setItem(LATER, 'new');

/** Pressing approve here is the yes; go on to Windows' own question without asking twice. */
let approvedAt = -Infinity;
export const approvedHere = () => { approvedAt = performance.now(); };

function What() {
  return (
    <ul>
      <li>dùng chuột và bàn phím trên cả cửa sổ chạy quyền quản trị, như PowerShell hay Task Manager</li>
      <li>trả lời hộp hỏi quyền quản trị của Windows</li>
      <li>thấy màn hình khoá, và mở được nếu gõ đúng mật khẩu Windows</li>
    </ul>
  );
}
const names = (l: DeviceView[]) => l.map((d) => d.name).join(', ');

export function RightsDialog({ rights: r, s, onClose, asked }: { rights: Rights; s: Status; onClose: () => void; /** Windows is asking already. */ asked?: boolean }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // What was asked stays on the screen while it is being done.
  const [first] = useState({ reason: r.reason, missing: r.missing, server: s.service.on && s.service.outdated });
  const go = useCallback(() => {
    setError('');
    setBusy(true);
    r.grant().then(onClose, (e) => { setError(errorText(e)); setBusy(false); });
  }, [r, onClose]);
  const started = useRef(false);
  useEffect(() => {
    if (!asked || started.current) return;
    started.current = true;
    go();
  }, [asked, go]);
  return (
    <Dialog onClose={onClose}>
      <h2>{first.reason === 'version' ? 'Cập nhật quyền điều khiển đầy đủ' : first.reason === 'devices' ? `Cho ${names(first.missing)} điều khiển đầy đủ` : 'Cho điều khiển đầy đủ máy này'}</h2>
      <p>{first.reason === 'version' ? `${APP_NAME} vừa lên bản mới, nên Windows cần bạn bấm Có một lần để phần chạy quyền quản trị lên theo.` : 'Bấm Tiếp tục, rồi bấm Có khi Windows hỏi. Chỉ cần một lần.'}</p>
      {first.reason !== 'version' && <><p>Từ đó, thiết bị đã duyệt của bạn ({names(r.mine ?? [])}) điều khiển máy này được như ngồi tại máy:</p><What /></>}
      {first.server && <p>Máy chủ trên máy này cũng lên bản mới, ngừng khoảng một phút.</p>}
      <p className="muted small">Tắt được bất cứ lúc nào trong Cài đặt. Thiết bị mới vẫn phải được duyệt như trước.</p>
      {busy && <p role="status">Đang đợi: bấm Có trong cửa sổ hỏi quyền của Windows. Không thấy thì tìm biểu tượng chiếc khiên nhấp nháy trên thanh tác vụ.</p>}
      {error && <p className="bad" role="alert">{error}</p>}
      <div className="row"><span className="grow" /><button disabled={busy} onClick={onClose}>Để sau</button><button className="primary" autoFocus disabled={busy} onClick={go}>{error ? 'Thử lại' : 'Tiếp tục'}</button></div>
    </Dialog>
  );
}

/** Asks by itself when there is something to ask. */
export function AskForRights({ s, me }: { s: Status; me: Me }) {
  const rights = useRights(s, me);
  const [open, setOpen] = useState<{ sign: string; asked: boolean } | null>(null);
  const [version, setVersion] = useState('');
  useEffect(() => void desktop.info().then((i) => setVersion(i.version)), []);
  const { reason } = rights;
  const now = reason && version ? sign(rights, version) : '';
  const mayAsk = !!now && s.settings.hosting && !!s.settings.access && !s.admin.busy && !s.service.busy && (!s.controlledBy || s.admin.on);
  useEffect(() => {
    if (!mayAsk || open || localStorage.getItem(LATER) === now) return;
    setOpen({ sign: now, asked: performance.now() - approvedAt < 15_000 });
    approvedAt = -Infinity;
  }, [mayAsk, now, open]);
  const close = useCallback(() => {
    // Closed after a yes too: then there is nothing left to ask, and this does no harm.
    if (open) localStorage.setItem(LATER, open.sign);
    setOpen(null);
  }, [open]);
  return open && <RightsDialog rights={rights} s={s} asked={open.asked} onClose={close} />;
}

/** The switch in Settings. */
export function RightsSetting({ s, me }: { s: Status; me: Me }) {
  const { admin, controlledBy } = s;
  const r = useRights(s, me);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState('');
  const off = () => { setError(''); doNotAsk(); desktop.adminInput(null).catch((e) => setError(errorText(e))); };
  const blocked = admin.busy || s.service.busy || (!!controlledBy && !admin.on);
  return (
    <div className="service">
      <p><b>Điều khiển đầy đủ</b>: {admin.busy ? 'đang đổi…' : admin.on ? 'đang bật' : 'đang tắt'}</p>
      <p className="muted small">{admin.on
        ? `Dùng được cả cửa sổ quản trị, hộp hỏi quyền của Windows và màn hình khoá: ${names(r.able) || 'chưa có thiết bị nào'}. Thiết bị do một trong các thiết bị này duyệt cũng tự dùng được.`
        : 'Khi tắt, Windows chặn chuột và phím từ xa mỗi khi có cửa sổ quản trị ở trước, và thiết bị điều khiển không thấy hộp hỏi quyền hay màn hình khoá.'}</p>
      {admin.on && r.missing.length > 0 && <p className="caution">Chưa dùng được: {names(r.missing)}. Bấm Cập nhật để thêm.</p>}
      {admin.on && !r.missing.length && (admin.outdated ? <p className="caution">Phần này đang ở bản cũ. Bấm Cập nhật.</p>
        : r.gone && <p className="muted small">Danh sách còn thiết bị đã bỏ. Máy này không cho chúng vào nữa; bấm Cập nhật để xoá hẳn khỏi danh sách.</p>)}
      <div className="row wrap">
        {!admin.on ? <button disabled={blocked || !r.mine?.length} onClick={() => setAsking(true)}>Bật</button> : <>
          {(admin.outdated || r.missing.length > 0 || r.gone) && <button disabled={blocked || !r.mine?.length} onClick={() => { setError(''); r.grant().catch((e) => setError(errorText(e))); }}>Cập nhật</button>}
          <button disabled={blocked} onClick={off}>Tắt</button></>}
      </div>
      {r.mine && !r.mine.length && !admin.on && <p className="muted small">Duyệt một thiết bị khác trước.</p>}
      {error && <p className="bad" role="alert">{error}</p>}
      {asking && <RightsDialog rights={r} s={s} onClose={() => setAsking(false)} />}
    </div>
  );
}
