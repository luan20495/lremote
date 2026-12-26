/** The button for a newer version, in Settings and above the devices. docs/UPDATES.md says how an update is checked. */
import { APP_NAME } from '@lremote/core';
import { useEffect, useState } from 'react';
import { desktop, type Status } from '../desktop-api.js';
import { errorText } from './common.js';

const MAC = /Mac/.test(navigator.platform);
const LATER = 'lremote-update-later';

function Offer({ s }: { s: Status }) {
  const u = s.update;
  const [error, setError] = useState('');
  if (u.is === 'fetching') return <p role="status">Đang tải bản {u.version}: {u.part}%</p>;
  if (u.is === 'installing') return <p role="status">Đang cài. {APP_NAME} sẽ tự đóng rồi mở lại.</p>;
  if (u.is === 'saved') return (
    <>
      <p role="status">Đã tải và kiểm tra xong: <span className="code">{u.name}</span> trong thư mục Tải về.</p>
      <ol><li>Thoát {APP_NAME}.</li><li>Mở tệp đó, kéo {APP_NAME} vào Applications và chọn thay bản cũ.</li><li>Mở lại {APP_NAME}. macOS có thể hỏi lại quyền ghi màn hình và điều khiển.</li></ol>
      <p className="muted small">Tài khoản và thiết bị giữ nguyên.</p>
      <button onClick={() => { setError(''); desktop.update().catch((e) => setError(errorText(e))); }}>Tải lại</button>
      {error && <p className="bad" role="alert">{error}</p>}
    </>
  );
  if (u.is !== 'ready' && u.is !== 'by-hand') return null;
  return (
    <>
      <p className="notes">{u.notes}</p>
      {u.is === 'by-hand' ? <>
        <p className="caution">Bản này chưa có gói tự tải cho máy này, nên cần tải về và cài tay.</p>
        <button className="primary" onClick={() => void desktop.releases()}>Mở trang tải về</button>
      </> : <>
        {MAC ? <p className="muted small">{APP_NAME} tải về và kiểm tra chữ ký, rồi chỉ bạn cách thay bản cũ.</p> : <p className="muted small">{APP_NAME} tải về, kiểm tra chữ ký, tự đóng rồi mở lại. Tài khoản và thiết bị giữ nguyên.{s.controlledBy && ' Phiên đang điều khiển máy này sẽ ngắt khoảng một phút.'}{s.server && !s.service.on && ' Máy này đang làm máy chủ, nên các máy khác cũng mất đường tới máy chủ trong lúc đó.'}</p>}
        <button className="primary" onClick={() => { setError(''); desktop.update().catch((e) => setError(errorText(e))); }}>{MAC ? 'Tải bản mới' : 'Cập nhật ngay'}</button>
      </>}
      {(error || u.error) && <p className="bad" role="alert">{error || u.error}</p>}
    </>
  );
}

export function UpdateCard({ s }: { s: Status }) {
  const [version, setVersion] = useState('');
  useEffect(() => void desktop.info().then((i) => setVersion(i.version)), []);
  const u = s.update;
  return (
    <div className="card"><h2>Phiên bản</h2>
      <p>Đang dùng bản {version}{u.is === 'ready' || u.is === 'by-hand' || u.is === 'saved' ? <>. Đã có bản <b>{u.version}</b>.</> : '.'}</p>
      {u.is === 'off' ? <p className="muted small">Bản này chưa có khoá để kiểm tra bản cập nhật, nên chưa tự cập nhật được.</p> : <>
        <Offer s={s} />
        {u.is === 'unknown' && <p className="bad" role="alert">{u.error}</p>}
        {['none', 'looking', 'unknown'].includes(u.is) && <div className="row"><button disabled={u.is === 'looking'} onClick={() => void desktop.lookForUpdate()}>{u.is === 'looking' ? 'Đang xem…' : 'Xem có bản mới không'}</button></div>}
        <label className="check"><input type="checkbox" checked={s.settings.lookForUpdates} disabled={!!s.controlledBy && s.settings.lookForUpdates} onChange={(e) => void desktop.setSettings({ lookForUpdates: e.target.checked })} /><span>Báo khi có bản mới<br /><span className="muted small">App hỏi trang phát hành trên GitHub vài lần một ngày. Chỉ tải và cài khi bạn bấm.</span></span></label>
      </>}
    </div>
  );
}

/** Above the devices, until the person says later. The next version speaks up again. */
export function UpdateNews({ s }: { s: Status }) {
  const u = s.update;
  const [later, setLater] = useState(() => localStorage.getItem(LATER));
  if (!['ready', 'by-hand', 'fetching', 'installing', 'saved'].includes(u.is)) return null;
  const version = 'version' in u ? u.version : '';
  if (u.is === 'ready' && u.error === undefined && later === version) return null;
  if ((u.is === 'by-hand' || u.is === 'saved') && later === version) return null;
  return (
    <div className="card warn"><h2>Đã có {APP_NAME} {version}</h2>
      <Offer s={s} />
      {(u.is === 'ready' || u.is === 'by-hand' || u.is === 'saved') && <button onClick={() => { localStorage.setItem(LATER, version); setLater(version); }}>Để sau</button>}
    </div>
  );
}
