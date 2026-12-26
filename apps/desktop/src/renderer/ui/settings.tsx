import { APP_NAME, passwordProblem, qrPath, type Me } from '@lremote/core';
import { useEffect, useState } from 'react';
import { desktop, type Status } from '../desktop-api.js';
import { client, CodeField, Confirm, Dialog, errorText, Password, PASSWORD_HINT } from './common.js';
import { DoorSetting } from './door.js';
import { RightsSetting } from './rights.js';
import { AccessLine, RelayLine, ResetPassword, ServerAddress } from './server.js';
import { TunnelSetting } from './tunnel.js';
import { UpdateCard } from './update.js';

export function Permissions({ s }: { s: Status }) {
  const [names, setNames] = useState<Awaited<ReturnType<typeof desktop.info>>['macNames']>();
  useEffect(() => void desktop.info().then((i) => setNames(i.macNames)), []);
  if (!s.permissions.needed) return null;
  const Row = ({ ok, kind, title, why }: { ok: boolean; kind: 'screen' | 'input'; title: string; why: string }) => (
    <div className="device"><span className={`dot ${ok ? 'on' : ''}`} /><div className="grow"><div className="name">{title}</div><div className="muted small">{why}</div></div>
      {ok ? <span className="small">Đã cấp</span> : <button onClick={() => void desktop.requestPermission(kind)}>Mở cài đặt</button>}</div>
  );
  return (
    <div>
      <Row ok={s.permissions.screen} kind="screen" title={names?.screen.title ?? 'Ghi màn hình'} why={`Để thiết bị khác thấy màn hình. macOS có thể đòi mở lại ${APP_NAME}.`} />
      <Row ok={s.permissions.input} kind="input" title={names?.input.title ?? 'Trợ năng'} why={`Để thiết bị khác dùng được chuột và bàn phím.${!s.permissions.input && names?.input.how ? ` ${names.input.how}` : ''}`} />
    </div>
  );
}

function RenewCodes({ second }: { second: boolean }) {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState('');
  return (
    <form className="card" onSubmit={(e) => { e.preventDefault(); client.renewRecoveryCodes(password, code.trim() || undefined).then((c) => { setCodes(c); setPassword(''); setCode(''); setError(''); }, (x) => setError(errorText(x))); }}>
      <h2>Mã khôi phục</h2>
      <p className="muted">Đánh mất hoặc lỡ để lộ mã thì tạo lại. Tất cả mã cũ hết tác dụng ngay.</p>
      {codes ? <><div className="codes">{codes.map((c) => <span key={c}>{c}</span>)}</div>
        <div className="row" style={{ marginTop: 12 }}><button type="button" onClick={() => void desktop.writeClipboard(codes.join('\n'))}>Chép</button><button type="button" onClick={() => setCodes(null)}>Đã lưu</button></div></>
        : <><Password label="Mật khẩu của bạn" value={password} onChange={setPassword} />
          {second && <CodeField value={code} onChange={setCode} />}
          {error && <p className="bad" role="alert">{error}</p>}<button>Tạo lại mã</button></>}
    </form>
  );
}

/** Shows the secret for an authenticator app, then asks for a code to prove that the app has it. */
function SetUpSecondStep({ secret, uri, onClose, onMe }: { secret: string; uri: string; onClose: () => void; onMe: (me: Me) => void }) {
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [qr] = useState(() => qrPath(uri));
  return (
    <Dialog onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); client.turnOnSecondStep(code.trim()).then((me) => { onMe(me); onClose(); }, (x) => { setError(errorText(x)); setCode(''); }); }}>
        <h2>Quét bằng ứng dụng xác thực</h2>
        <p>Mở Google Authenticator, Microsoft Authenticator, 1Password hoặc Mật khẩu của Apple trên điện thoại, chọn thêm tài khoản rồi quét hình này.</p>
        <svg className="qr" viewBox={`0 0 ${qr.size} ${qr.size}`} role="img" aria-label="Mã QR cho ứng dụng xác thực"><rect width={qr.size} height={qr.size} fill="#fff" /><path d={qr.d} fill="#000" /></svg>
        <p className="muted small">Không quét được thì nhập tay: <span className="code">{secret.replace(/(.{4})(?=.)/g, '$1 ')}</span></p>
        <CodeField value={code} onChange={(v) => { setCode(v); setError(''); }} />
        {error && <p className="bad" role="alert">{error}</p>}
        <div className="row"><span className="grow" /><button type="button" onClick={onClose}>Huỷ</button><button className="primary">Bật</button></div>
      </form>
    </Dialog>
  );
}

function SecondStep({ on, onMe }: { on: boolean; onMe: (me: Me) => void }) {
  const [asking, setAsking] = useState(false);
  const [offer, setOffer] = useState<{ secret: string; uri: string } | null>(null);
  return (
    <div className="card">
      <h2>Xác thực hai bước</h2>
      <p>{on ? 'Đang bật. Thiết bị mới phải có mật khẩu và mã trong ứng dụng xác thực. Mất điện thoại thì dùng một mã khôi phục.' : 'Đang tắt. Bật lên thì người biết mật khẩu của bạn vẫn không vào được nếu không có mã trên điện thoại của bạn.'}</p>
      <p className="muted small">Thiết bị đã duyệt không bị hỏi mã khi kết nối.</p>
      <button onClick={() => setAsking(true)}>{on ? 'Tắt xác thực hai bước' : 'Bật xác thực hai bước'}</button>
      {asking && (on
        ? <Confirm title="Tắt xác thực hai bước?" button="Tắt" danger code="recovery" onClose={() => setAsking(false)} run={async (password, code) => onMe(await client.turnOffSecondStep(password, code.trim()))}><p>Từ đó chỉ cần mật khẩu là một thiết bị mới xin vào được.</p></Confirm>
        : <Confirm title="Bật xác thực hai bước" button="Tiếp tục" onClose={() => setAsking(false)} run={async (password) => setOffer(await client.offerSecondStep(password))} />)}
      {offer && <SetUpSecondStep {...offer} onClose={() => setOffer(null)} onMe={onMe} />}
    </div>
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

/** Devices whose app may be from before 0.1.20. */
function NotYetAsked({ answers, me }: { answers: string[]; me: Me }) {
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    const load = () => void client.devices().then((all) => setNames(all.filter((d) => d.status === 'approved' && d.platform !== 'web' && d.id !== me.device.id && !answers.includes(d.publicKey)).map((d) => d.name)), () => undefined);
    load();
    return client.on('devices', load);
  }, [answers, me.device.id]);
  return names.length ? <p className="muted small">Chưa vào đây bằng bản mới, nên còn vào được mà không bị hỏi: <b>{names.join(', ')}</b>. Cập nhật {APP_NAME} trên các thiết bị đó rồi vào một lần là xong.</p> : null;
}

export function SettingsPage({ s, me, onMe, onSignOut }: { s: Status; me: Me; onMe: (me: Me) => void; onSignOut: () => void }) {
  const [pw, setPw] = useState({ current: '', next: '', code: '' });
  const second = me.secondStep === true;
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
        {mode !== 'off' && <label className="check"><input type="checkbox" checked={s.settings.askWho} onChange={(e) => { setAccessError(''); desktop.setSettings({ askWho: e.target.checked }).catch((x) => setAccessError(errorText(x))); }} /><span>Mỗi lần vào phải quét khuôn mặt, vân tay hoặc nhập mật khẩu<br /><span className="muted small">Người đang cầm thiết bị điều khiển tự xác nhận trên thiết bị đó, ở máy này không ai phải bấm gì. Rớt mạng rồi nối lại trong 10 phút thì không hỏi lại.</span></span></label>}
        {mode !== 'off' && s.settings.askWho && <NotYetAsked answers={s.settings.answers} me={me} />}
        <label className="check"><input type="checkbox" checked={s.settings.clipboard} onChange={(e) => void desktop.setSettings({ clipboard: e.target.checked })} /><span>Dùng chung clipboard (chữ) với máy đang nối<br /><span className="muted small">Áp dụng cả khi máy này điều khiển và khi bị điều khiển. Tắt nếu hay chép mật khẩu mà không muốn máy kia nhận được.</span></span></label>
        <label className="check"><input type="checkbox" checked={s.settings.files} onChange={(e) => void desktop.setSettings({ files: e.target.checked })} /><span>Cho gửi và nhận file khi đang điều khiển<br /><span className="muted small">File gửi tới nằm trong thư mục Tải về, không bao giờ ghi đè. Máy này chỉ gửi đi file được chọn trên chính màn hình của nó.</span></span></label>
        <label className="check"><input type="checkbox" checked={s.autostart} onChange={(e) => void desktop.setAutostart(e.target.checked)} /><span>Mở {APP_NAME} khi đăng nhập vào máy</span></label>
        <label className="check"><input type="checkbox" checked={s.settings.keepAwake} onChange={(e) => void desktop.setSettings({ keepAwake: e.target.checked })} /><span>Không cho máy ngủ, để vào được khi vắng mặt<br /><span className="muted small">Màn hình vẫn tắt như thường. Laptop đóng nắp vẫn có thể ngủ.</span></span></label>
        <DoorSetting s={s} />
        <Permissions s={s} />
        {s.admin.supported && <RightsSetting s={s} me={me} />}</div>
      <UpdateCard s={s} />
      <div className="card"><h2>Máy chủ</h2><ServerAddress as="main" /><ServerAddress as="alt" />
        {s.server && <div className="row"><button onClick={() => void desktop.serverConfig()}>Cấu hình qua internet</button>{!s.service.on && <button disabled={s.service.busy} onClick={() => void desktop.stopServer()}>Ngừng làm máy chủ</button>}</div>}
        {s.service.supported && (s.server || s.service.on || s.service.busy) && <Service s={s} />}
        {s.server && <TunnelSetting s={s} />}
        {s.server && <AccessLine server={s.server} />}
        <RelayLine here={!!s.server} />
        {s.server && <p className="muted small">{s.server.tunnel ? <>Địa chỉ cho Cloudflare Tunnel trên máy này: <span className="code">http://127.0.0.1:{s.server.tunnel}</span></> : 'Cổng 8788 đang có chương trình khác dùng, nên chưa đi qua Cloudflare Tunnel được.'}</p>}</div>
      <form className="card" onSubmit={(e) => { e.preventDefault(); const weak = passwordProblem(pw.next); if (weak) return setMsg(weak); client.changePassword(pw.current, pw.next, pw.code.trim() || undefined).then(() => { void client.reloadMe().then(onMe, () => undefined); setMsg('Đã đổi mật khẩu.'); setPw({ current: '', next: '', code: '' }); }, (x) => setMsg(errorText(x))); }}>
        <h2>Tài khoản {me.email}</h2>
        <Password label="Mật khẩu hiện tại" value={pw.current} onChange={(current) => setPw({ ...pw, current })} />
        <Password label="Mật khẩu mới" value={pw.next} onChange={(next) => setPw({ ...pw, next })} create hint={PASSWORD_HINT} />
        {second && <CodeField value={pw.code} onChange={(code) => setPw({ ...pw, code })} />}
        {msg && <p role="status">{msg}</p>}
        <div className="row wrap"><button>Đổi mật khẩu</button>{s.server && <button type="button" onClick={() => setResetting(true)}>Quên mật khẩu hiện tại</button>}<button type="button" className="danger" onClick={onSignOut}>Đăng xuất máy này</button></div>
      </form>
      {resetting && <ResetPassword onClose={() => setResetting(false)} onDone={(email) => { setResetting(false); setMsg(`Đã đặt lại mật khẩu của ${email}.`); }} />}
      <SecondStep on={second} onMe={onMe} />
      <RenewCodes second={second} />
    </>
  );
}
