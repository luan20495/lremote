import { APP_NAME, passwordProblem, type DeviceView, type Me } from '@lremote/core';
import { useEffect, useState } from 'react';
import { desktop, type Status } from '../desktop-api.js';
import { client, errorText, Password, PASSWORD_HINT } from './common.js';
import { RelayLine, ResetPassword, ServerAddress } from './server.js';

export function Permissions({ s }: { s: Status }) {
  if (!s.permissions.needed) return null;
  const Row = ({ ok, kind, title, why }: { ok: boolean; kind: 'screen' | 'input'; title: string; why: string }) => (
    <div className="device"><span className={`dot ${ok ? 'on' : ''}`} /><div className="grow"><div className="name">{title}</div><div className="muted small">{why}</div></div>
      {ok ? <span className="small">Đã cấp</span> : <button onClick={() => void desktop.requestPermission(kind)}>Mở cài đặt</button>}</div>
  );
  return (
    <div>
      <Row ok={s.permissions.screen} kind="screen" title="Ghi màn hình" why={`Để thiết bị khác thấy màn hình. macOS có thể đòi mở lại ${APP_NAME}.`} />
      <Row ok={s.permissions.input} kind="input" title="Trợ năng" why="Để thiết bị khác dùng được chuột và bàn phím." />
    </div>
  );
}

function RenewCodes() {
  const [password, setPassword] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState('');
  return (
    <form className="card" onSubmit={(e) => { e.preventDefault(); client.renewRecoveryCodes(password).then((c) => { setCodes(c); setPassword(''); setError(''); }, (x) => setError(errorText(x))); }}>
      <h2>Mã khôi phục</h2>
      <p className="muted">Đánh mất hoặc lỡ để lộ mã thì tạo lại. Tất cả mã cũ hết tác dụng ngay.</p>
      {codes ? <><div className="codes">{codes.map((c) => <span key={c}>{c}</span>)}</div>
        <div className="row" style={{ marginTop: 12 }}><button type="button" onClick={() => void desktop.writeClipboard(codes.join('\n'))}>Chép</button><button type="button" onClick={() => setCodes(null)}>Đã lưu</button></div></>
        : <><Password label="Mật khẩu của bạn" value={password} onChange={setPassword} />
          {error && <p className="bad" role="alert">{error}</p>}<button>Tạo lại mã</button></>}
    </form>
  );
}

/** Lets Windows run the server from the moment the PC starts. */
function Service({ s: { service, server } }: { s: Status }) {
  const [error, setError] = useState('');
  const go = (what: 'on' | 'off' | 'update' | 'config') => () => { setError(''); desktop.service(what).catch((e) => setError(errorText(e))); };
  return (
    <div className="service">
      <p><b>Tự chạy khi PC bật</b>: {service.busy ? 'đang đổi, chờ khoảng một phút…' : !service.on ? 'đang tắt' : server ? 'đang bật' : 'đã bật, nhưng máy chủ chưa chạy'}</p>
      <p className="muted small">{service.on ? 'Máy chủ chạy cả khi chưa ai đăng nhập Windows, và PC không tự ngủ. Sửa tệp cấu hình xong thì bấm Áp dụng cấu hình.' : 'Máy chủ chạy ngay khi PC bật, kể cả sau khi mất điện và chưa ai đăng nhập Windows. Điều khiển chính PC này vẫn cần có người đăng nhập trước.'}</p>
      {service.on && service.outdated && <p className="caution">Dịch vụ đang chạy bản {server?.service}, cũ hơn app. Bấm Cập nhật dịch vụ.</p>}
      <div className="row wrap">
        {!service.on ? <button disabled={service.busy} onClick={go('on')}>Bật tự chạy</button> : <>
          {(service.outdated || !server) && <button disabled={service.busy} onClick={go('update')}>{server ? 'Cập nhật dịch vụ' : 'Cài lại dịch vụ'}</button>}
          {server && <button disabled={service.busy} onClick={go('config')}>Áp dụng cấu hình</button>}
          <button disabled={service.busy} onClick={go('off')}>Tắt tự chạy</button></>}
      </div>
      {error && <p className="bad" role="alert">{error}</p>}
    </div>
  );
}

/** Windows drops input for administrator windows unless this is on. The list of devices is fixed until someone at the PC changes it. */
function AdminWindows({ s: { admin, controlledBy }, me }: { s: Status; me: Me }) {
  const [error, setError] = useState('');
  const [known, setMine] = useState<DeviceView[] | null>(null);
  useEffect(() => {
    const load = () => void client.devices().then(async (l) => {
      const ok = await Promise.all(l.map(async (d) => d.status === 'approved' && d.id !== me.device.id && (await client.trusts(d.id, l))));
      setMine(l.filter((_d, i) => ok[i]));
    }, () => undefined);
    load();
    return client.on('devices', load);
  }, [me.device.id]);
  const mine = known ?? [];
  const host = client.identity?.publicKey ?? '';
  const isIn = (d: DeviceView) => admin.devices.includes(d.publicKey);
  const missing = mine.filter((d) => !isIn(d));
  // After the machine signed in anew, the old list names a machine that no longer exists.
  const stale = admin.on && known !== null && (admin.outdated || admin.host !== host || admin.devices.some((k) => !mine.some((d) => d.publicKey === k)));
  const go = (to: Parameters<typeof desktop.adminInput>[0]) => () => { setError(''); desktop.adminInput(to).catch((e) => setError(errorText(e))); };
  const all = { host, devices: mine.map(({ name, publicKey }) => ({ name, publicKey })) };
  return (
    <div className="service">
      <p><b>Điều khiển cả cửa sổ quản trị và màn hình khoá</b>: {admin.busy ? 'đang đổi…' : admin.on ? 'đang bật' : 'đang tắt'}</p>
      <p className="muted small">{admin.on
        ? `Dùng được: ${mine.filter(isIn).map((d) => d.name).join(', ') || 'chưa có thiết bị nào'}. Kể cả với hộp hỏi quyền quản trị của Windows.`
        : 'Khi tắt, Windows chặn chuột và phím từ xa mỗi khi có cửa sổ quản trị ở trước, và thiết bị điều khiển không thấy hộp hỏi quyền hay màn hình khoá.'}</p>
      {admin.on && missing.length > 0 && <p className="caution">Chưa có trong danh sách: {missing.map((d) => d.name).join(', ')}. Bấm Cập nhật để thêm.</p>}
      {stale && !missing.length && <p className="caution">Danh sách hoặc phiên bản đã cũ. Bấm Cập nhật.</p>}
      <div className="row wrap">
        {!admin.on ? <button disabled={admin.busy || !!controlledBy || !mine.length} onClick={go(all)}>{mine.length ? `Bật cho ${mine.length} thiết bị của tôi` : 'Bật'}</button> : <>
          {(stale || missing.length > 0) && <button disabled={admin.busy || !!controlledBy || !mine.length} onClick={go(all)}>Cập nhật</button>}
          <button disabled={admin.busy || !!controlledBy} onClick={go(null)}>Tắt</button></>}
      </div>
      {known && !mine.length && !admin.on && <p className="muted small">Duyệt một thiết bị khác trước.</p>}
      {error && <p className="bad" role="alert">{error}</p>}
    </div>
  );
}

export function SettingsPage({ s, me, onSignOut }: { s: Status; me: Me; onSignOut: () => void }) {
  const [pw, setPw] = useState({ current: '', next: '' });
  const [msg, setMsg] = useState('');
  const [resetting, setResetting] = useState(false);
  const [accessError, setAccessError] = useState('');
  const mode = !s.settings.hosting ? 'off' : s.settings.access === 'direct' ? 'direct' : 'ask';
  return (
    <>
      <div className="card"><h2>Máy này</h2>
        <fieldset><legend>Khi thiết bị đã duyệt của tôi muốn điều khiển máy này</legend>
          {([['direct', 'Cho vào thẳng, không hỏi'], ['ask', 'Hỏi mỗi lần, phải có người bấm Cho phép'], ['off', 'Không cho điều khiển']] as const).map(([k, t]) => (
            <label className="check" key={k}><input type="radio" name="access" checked={mode === k} onChange={() => { setAccessError(''); desktop.setSettings(k === 'off' ? { hosting: false } : { hosting: true, access: k }).catch((e) => setAccessError(errorText(e))); }} /><span>{t}</span></label>))}
          {accessError && <p className="bad" role="alert">{accessError}</p>}
          {mode === 'ask' && <p className="muted small">{Object.keys(s.settings.unattended).length ? `${Object.keys(s.settings.unattended).length} thiết bị vẫn được vào thẳng.` : 'Muốn riêng một thiết bị vào thẳng'}{Object.keys(s.settings.unattended).length ? ' Đổi ở nút ⋯ cạnh từng thiết bị.' : ', bấm nút ⋯ cạnh thiết bị đó.'}</p>}
          {mode === 'direct' && !(s.autostart && s.settings.keepAwake) && <p className="muted small">Muốn vào được cả khi vắng mặt, bật thêm hai mục mở {APP_NAME} và không cho máy ngủ bên dưới.</p>}
        </fieldset>
        <label className="check"><input type="checkbox" checked={s.settings.clipboard} onChange={(e) => void desktop.setSettings({ clipboard: e.target.checked })} /><span>Dùng chung clipboard (chữ) khi đang điều khiển</span></label>
        <label className="check"><input type="checkbox" checked={s.autostart} onChange={(e) => void desktop.setAutostart(e.target.checked)} /><span>Mở {APP_NAME} khi đăng nhập vào máy</span></label>
        <label className="check"><input type="checkbox" checked={s.settings.keepAwake} onChange={(e) => void desktop.setSettings({ keepAwake: e.target.checked })} /><span>Không cho máy ngủ, để vào được khi vắng mặt<br /><span className="muted small">Màn hình vẫn tắt như thường. Laptop đóng nắp vẫn có thể ngủ.</span></span></label>
        <Permissions s={s} />
        {s.admin.supported && <AdminWindows s={s} me={me} />}</div>
      <div className="card"><h2>Máy chủ</h2><ServerAddress as="main" /><ServerAddress as="alt" />
        {s.server && <div className="row"><button onClick={() => void desktop.serverConfig()}>Cấu hình qua internet</button>{!s.service.on && <button disabled={s.service.busy} onClick={() => void desktop.stopServer()}>Ngừng làm máy chủ</button>}</div>}
        {s.service.supported && (s.server || s.service.on || s.service.busy) && <Service s={s} />}
        <RelayLine here={!!s.server} />
        {s.server && <p className="muted small">{s.server.tunnel ? <>Địa chỉ cho Cloudflare Tunnel trên máy này: <span className="code">http://127.0.0.1:{s.server.tunnel}</span></> : 'Cổng 8788 đang có chương trình khác dùng, nên chưa đi qua Cloudflare Tunnel được.'}</p>}</div>
      <form className="card" onSubmit={(e) => { e.preventDefault(); const weak = passwordProblem(pw.next); if (weak) return setMsg(weak); client.changePassword(pw.current, pw.next).then(() => { setMsg('Đã đổi mật khẩu.'); setPw({ current: '', next: '' }); }, (x) => setMsg(errorText(x))); }}>
        <h2>Tài khoản {me.email}</h2>
        <Password label="Mật khẩu hiện tại" value={pw.current} onChange={(current) => setPw({ ...pw, current })} />
        <Password label="Mật khẩu mới" value={pw.next} onChange={(next) => setPw({ ...pw, next })} create hint={PASSWORD_HINT} />
        {msg && <p role="status">{msg}</p>}
        <div className="row wrap"><button>Đổi mật khẩu</button>{s.server && <button type="button" onClick={() => setResetting(true)}>Quên mật khẩu hiện tại</button>}<button type="button" className="danger" onClick={onSignOut}>Đăng xuất máy này</button></div>
      </form>
      {resetting && <ResetPassword onClose={() => setResetting(false)} onDone={(email) => { setResetting(false); setMsg(`Đã đặt lại mật khẩu của ${email}.`); }} />}
      <RenewCodes />
    </>
  );
}
