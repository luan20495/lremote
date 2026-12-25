import { APP_NAME, historyDetail, historyTitle, letInBy, type DeviceView, type HistoryItem } from '@lremote/core';
import { useEffect, useRef, useState } from 'react';
import { desktop, type Status } from '../desktop-api.js';
import { client, Confirm, Dialog, PLATFORM_NAME, useCode, when } from './common.js';
import { approvedHere } from './rights.js';

/** The door matters only after strangers have used up the day's password tries from the internet. */
export function AddDevice({ waiting }: { waiting: number }) {
  const [until, setUntil] = useState<Date | null>(null);
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (!until) return;
    const t = setTimeout(() => setUntil(null), until.getTime() - Date.now());
    return () => clearTimeout(t);
  }, [until]);
  // The door closes behind the one device that came in.
  const seen = useRef(waiting);
  useEffect(() => {
    if (waiting > seen.current) setUntil(null);
    seen.current = waiting;
  }, [waiting]);
  return (
    <div className="card"><h2>Thêm thiết bị</h2>
      <p className="muted">Mở {APP_NAME} hoặc trang web trên thiết bị mới rồi đăng nhập. Sau đó so mã và duyệt ở đây, một lần là dùng mãi.</p>
      <details><summary>Thiết bị mới báo máy chủ tạm không nhận?</summary><p className="muted small">Có người thử sai mật khẩu quá nhiều lần từ internet. Bấm nút dưới đây rồi đăng nhập lại trên thiết bị đó.</p>
      {until ? <p role="status">Một thiết bị mới đăng nhập được tới {until.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}. Bạn vẫn phải so mã rồi duyệt.</p>
        : <button onClick={() => setAsking(true)}>Cho thiết bị mới vào từ internet, 10 phút</button>}
      {asking && <Confirm title="Cho một thiết bị mới vào" button="Mở 10 phút" onClose={() => setAsking(false)} run={async (password) => setUntil(await client.allowNewDevice(password))} />}</details></div>
  );
}

export function PendingCard({ d, act, windowsAsks }: { d: DeviceView; act: (p: Promise<unknown>) => void; /** Approving here goes on to full control, see rights.tsx. */ windowsAsks: boolean }) {
  const code = useCode(d.publicKey);
  const [asking, setAsking] = useState(false);
  return (
    <div className="card warn">
      <h2>{d.name} xin vào tài khoản</h2>
      <p>{PLATFORM_NAME[d.platform]}, lúc {when(d.createdAt)}. Chỉ duyệt nếu mã này giống hệt mã trên màn hình thiết bị đó:</p>
      <p><b className="code">{code}</b></p>
      <p>Duyệt xong, thiết bị này xem và điều khiển được các máy của bạn mà không phải hỏi lại, trừ máy để chế độ hỏi mỗi lần.{windowsAsks && ' Sau đó Windows hỏi một lần để thiết bị này dùng được cả cửa sổ quản trị và màn hình khoá của máy này: bấm Có.'}</p>
      <div className="row"><button className="danger" onClick={() => act(client.reject(d.id))}>Từ chối</button><button className="primary" onClick={() => setAsking(true)}>Mã giống hệt, duyệt</button></div>
      {asking && <Confirm title={`Duyệt ${d.name}`} button="Duyệt" onClose={() => setAsking(false)} run={async (password) => {
        await client.approve(d, password);
        if (windowsAsks) approvedHere();
        act(Promise.resolve());
      }}><p>Mã của thiết bị: <b className="code">{code}</b></p></Confirm>}
    </div>
  );
}

/** Machines updated from an old version are told once. Until they choose, they keep asking as before. */
export function AccessNotice() {
  const pick = (access: 'direct' | 'ask') => void desktop.setSettings({ access }).catch(() => undefined);
  return (
    <div className="card warn">
      <h2>Từ bản này, thiết bị cùng tài khoản vào thẳng được</h2>
      <p>Thiết bị bạn đã duyệt sẽ điều khiển máy này mà không cần ai bấm Cho phép. Máy vẫn hiện dấu hiệu, nút Ngắt và ghi lịch sử. Trước khi bạn chọn, máy này vẫn hỏi như cũ.</p>
      <div className="row"><button onClick={() => pick('ask')}>Vẫn hỏi mỗi lần</button><button className="primary" onClick={() => pick('direct')}>Cho vào thẳng</button></div>
    </div>
  );
}

export function DeviceRow({ d, all, self, trusted, s, act }: { d: DeviceView; all: DeviceView[]; self: boolean; trusted: boolean; s: Status; act: (p: Promise<unknown>) => void }) {
  const asks = s.settings.hosting && s.settings.access !== 'direct';
  const direct = asks && s.settings.unattended[d.id] === d.publicKey;
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(d.name);
  /** Preselected: what a stolen device has let in must not stay behind. */
  const [cascade, setCascade] = useState(true);
  const [removing, setRemoving] = useState(false);
  const admitted = letInBy(d.id, all);
  const code = useCode(d.publicKey);
  const state = self ? 'Máy này' : d.hosting ? 'Sẵn sàng' : d.online ? 'Trực tuyến' : `Ngoại tuyến, lần cuối ${when(d.lastSeenAt)}`;
  return (
    <div className="device">
      <span className={`dot ${d.online ? 'on' : ''}`} />
      <div className="grow"><div className="name">{d.name}</div><div className="muted small">{PLATFORM_NAME[d.platform]} · {state}{!trusted && ' · chưa xác minh'}{direct && ' · được vào thẳng máy này'}</div></div>
      {!self && d.canHost && <button className="primary" disabled={!d.hosting || !trusted} onClick={() => void desktop.connect(d.id, d.name)}>Điều khiển</button>}
      <button aria-label={`Tuỳ chọn cho ${d.name}`} onClick={() => setOpen(true)}>⋯</button>
      {open && (
        <Dialog onClose={() => setOpen(false)}>
          <h1>{d.name}</h1>
          <p className="muted">Mã thiết bị <span className="code">{code}</span></p>
          <label><span>Tên</span><div className="row"><input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /><button onClick={() => act(client.rename(d.id, name))}>Đổi</button></div></label>
          {!trusted && !self && (
            <div className="card warn"><p>Thiết bị này vào bằng mã khôi phục nên máy này chưa xác minh được và không cho nó điều khiển. So mã ở trên với mã trên chính thiết bị đó.</p>
              <button onClick={() => { act(client.trustLocally(d)); setOpen(false); }}>Mã giống hệt, tin thiết bị này</button></div>
          )}
          {!self && trusted && asks && (
            <label className="check"><input type="checkbox" checked={direct} disabled={!direct && !!s.controlledBy} onChange={(e) => act(desktop.setUnattended(d.id, e.target.checked ? d.publicKey : null))} />
              <span>Cho thiết bị này vào thẳng máy này khi không có ai ngồi đây<br /><span className="muted small">Máy vẫn hiện dấu hiệu đang bị điều khiển và ghi vào lịch sử.</span></span></label>
          )}
          {direct && !(s.autostart && s.settings.keepAwake) && <div className="card warn"><p>Để chắc chắn vào được khi vắng mặt, máy này nên tự mở {APP_NAME} và không ngủ.</p>
            <button onClick={() => { void desktop.setAutostart(true); void desktop.setSettings({ keepAwake: true }); }}>Bật cả hai</button></div>}
          {!self && <button className="danger" onClick={() => { setOpen(false); setRemoving(true); }}>Thu hồi thiết bị…</button>}
          <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}><button onClick={() => setOpen(false)}>Đóng</button></div>
        </Dialog>
      )}
      {removing && (
        <Confirm title={`Thu hồi ${d.name}?`} button="Thu hồi" danger onClose={() => setRemoving(false)} run={async (password) => {
          await client.revoke(d.id, password, cascade ? 'too' : admitted.map((x) => x.id));
          act(Promise.resolve());
        }}>
          <p>Thiết bị này bị đăng xuất ngay, phiên đang chạy sẽ ngắt.</p>
          {admitted.length > 0 && <label className="check"><input type="checkbox" checked={cascade} onChange={(e) => setCascade(e.target.checked)} /><span>Thu hồi cả thiết bị do nó duyệt: <b>{admitted.map((x) => x.name).join(', ')}</b><br /><span className="muted small">Bỏ chọn chỉ khi bạn chắc chắn những thiết bị này là của mình.</span></span></label>}
        </Confirm>
      )}
    </div>
  );
}

export function History() {
  const [items, setItems] = useState<HistoryItem[] | null>(null);
  useEffect(() => void client.history().then(setItems, () => setItems([])), []);
  return <div className="card"><h2>Hoạt động gần đây</h2>{items?.map((h, i) => (
    <div className="device" key={i}><div className="grow"><div className="name">{historyTitle(h)}</div><div className="muted small">{[historyDetail(h), when(h.at)].filter(Boolean).join(' · ')}</div></div></div>))}</div>;
}
