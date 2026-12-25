import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { DeviceView, LinkState, Me, LRemoteClient } from '@lremote/core';
import { ago, Button, Code, deviceIcon, errorText, Icon, Password, PLATFORM, Sheet } from '../ui.tsx';

interface Props { client: LRemoteClient; me: Me; onOpen: (d: DeviceView) => void; onSignOut: () => Promise<void> }
type Open = { kind: 'device'; id: string } | { kind: 'account' } | { kind: 'add' } | null;

export function Devices({ client, me, onOpen, onSignOut }: Props) {
  const [list, setList] = useState<DeviceView[] | null>(null);
  const [trusted, setTrusted] = useState<ReadonlySet<string>>(new Set());
  const [link, setLink] = useState<LinkState>(client.link);
  const [open, setOpen] = useState<Open>(null);
  const [error, setError] = useState('');
  const turn = useRef(0);

  const load = useCallback(async () => {
    const mine = ++turn.current;
    try {
      const all = await client.devices();
      const ok = new Set<string>();
      for (const d of all) if (await client.trusts(d.id, all)) ok.add(d.id);
      if (mine !== turn.current) return;
      setList(all);
      setTrusted(ok);
      setError('');
    } catch (e) {
      if (mine === turn.current && client.identity) setError(errorText(e));
    }
  }, []);
  useEffect(() => {
    void load();
    const offs = [client.on('devices', () => void load()), client.on('link', setLink)];
    return () => {
      turn.current++;
      offs.forEach((f) => f());
    };
  }, []);

  const others = (list ?? []).filter((d) => d.id !== me.device.id && d.status !== 'revoked');
  const waiting = others.filter((d) => d.status === 'pending');
  const rank = (d: DeviceView) => (d.hosting ? 0 : d.online ? 1 : 2);
  const hosts = others.filter((d) => d.status === 'approved' && d.canHost).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, 'vi'));
  const rest = others.filter((d) => d.status === 'approved' && !d.canHost);
  const picked = open?.kind === 'device' ? others.find((d) => d.id === open.id) : undefined;
  const show = (id: string) => setOpen({ kind: 'device', id });
  // The device the person was waiting for has arrived: get out of the way of its approval card.
  useEffect(() => {
    if (waiting.length) setOpen((o) => (o?.kind === 'add' ? null : o));
  }, [waiting.length]);

  return (
    <main class="devices">
      <header class="top">
        <h1>Máy của bạn</h1>
        <button type="button" class="round" aria-label="Tài khoản" onClick={() => setOpen({ kind: 'account' })}><Icon name="user" /></button>
      </header>
      {link !== 'online' && list && <p class="note" role="status">Mất kết nối tới máy chủ, đang nối lại…</p>}
      {error && <p class="error" role="alert">{error} <button type="button" class="link" onClick={() => void load()}>Thử lại</button></p>}

      {waiting.map((d) => (
        <section class="ask" key={d.id}>
          <h2>{d.name} xin vào tài khoản</h2>
          <p>Chỉ duyệt khi đây là thiết bị của bạn và mã trên màn hình của nó giống mã này.</p>
          <p>Duyệt xong, thiết bị này xem và điều khiển được các máy của bạn mà không phải hỏi lại, trừ máy để chế độ hỏi mỗi lần.</p>
          <Code publicKey={d.publicKey} />
          <Approve client={client} device={d} onError={setError} />
        </section>
      ))}

      {!list && !error && <p class="muted" role="status">Đang tải…</p>}
      {list && !hosts.length && (
        <section class="empty">
          <h2>Chưa có máy nào để điều khiển</h2>
          <p>Cài LRemote trên máy Mac hoặc Windows rồi đăng nhập bằng {me.email}. Máy đó sẽ tự hiện ở đây.</p>
        </section>
      )}
      <ul class="hosts">
        {hosts.map((d) => {
          const safe = trusted.has(d.id);
          const ready = d.hosting && safe;
          return (
            <li key={d.id} class={ready ? 'ready' : ''}>
              <button type="button" class="host" onClick={() => (ready ? onOpen(d) : show(d.id))}>
                <span class="screen"><Icon name={deviceIcon(d)} size={30} /></span>
                <span class="what">
                  <strong>{d.name}</strong>
                  <span class={`state ${d.hosting ? 'on' : ''}`}>
                    {!safe ? 'Chưa xác minh' : d.hosting ? 'Sẵn sàng' : d.online ? 'Đang mở, chưa bật nhận điều khiển' : `Ngoại tuyến, ${ago(d.lastSeenAt)}`}
                  </span>
                </span>
                {ready && <span class="go">Điều khiển</span>}
              </button>
              <button type="button" class="round" aria-label={`Chi tiết ${d.name}`} onClick={() => show(d.id)}><Icon name="more" /></button>
            </li>
          );
        })}
      </ul>
      {rest.length > 0 && (
        <section class="rest">
          <h2>Thiết bị khác trong tài khoản</h2>
          <ul>{rest.map((d) => (
            <li key={d.id}><button type="button" onClick={() => show(d.id)}><Icon name={deviceIcon(d)} size={20} /><span>{d.name}</span><span class="muted">{d.online ? 'Đang mở' : ago(d.lastSeenAt)}</span></button></li>
          ))}</ul>
        </section>
      )}
      {list && <Button kind="plain" onClick={() => setOpen({ kind: 'add' })}>Thêm thiết bị</Button>}

      {picked && (
        <Sheet title={picked.name} onClose={() => setOpen(null)}>
          <p class="muted">{PLATFORM[picked.platform]} · {picked.online ? 'đang trực tuyến' : `ngoại tuyến, ${ago(picked.lastSeenAt)}`}</p>
          <p>Mã của thiết bị:</p>
          <Code publicKey={picked.publicKey} />
          {picked.canHost && (trusted.has(picked.id)
            ? <Button disabled={!picked.hosting} onClick={() => onOpen(picked)}>{picked.hosting ? 'Điều khiển' : 'Máy chưa sẵn sàng'}</Button>
            : <>
                <p>Chưa xác minh được máy này. Mở LRemote trên máy đó và so mã. Giống nhau thì bấm tin.</p>
                <Button onClick={() => void client.trustLocally(picked).then(load).catch((e: unknown) => setError(errorText(e)))}>Trùng mã, tin máy này</Button>
              </>)}
          {picked.canHost && trusted.has(picked.id) && !picked.hosting && (
            <p class="muted small">{picked.online ? 'Mở LRemote trên máy đó và bật cho phép điều khiển.' : 'Bật máy, mở LRemote và kiểm tra mạng của máy đó.'}</p>
          )}
        </Sheet>
      )}
      {open?.kind === 'account' && <Account client={client} me={me} onClose={() => setOpen(null)} onSignOut={onSignOut} />}
      {open?.kind === 'add' && <AddDevice client={client} onClose={() => setOpen(null)} />}
    </main>
  );
}

function Approve({ client, device, onError }: { client: LRemoteClient; device: DeviceView; onError: (s: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [password, setPassword] = useState('');
  const run = (fn: () => Promise<unknown>) => {
    setBusy(true);
    fn().catch((e: unknown) => onError(errorText(e))).finally(() => setBusy(false));
  };
  return (
    <form onSubmit={(e) => { e.preventDefault(); run(() => client.approve(device, password)); }}>
      <Password value={password} onChange={setPassword} />
      <div class="pair">
        <Button type="submit" busy={busy}>Duyệt</Button>
        <Button kind="plain" busy={busy} onClick={() => run(() => client.reject(device.id))}>Từ chối</Button>
      </div>
    </form>
  );
}

/** A server at home refuses unknown devices from the internet until an approved device opens the door here. */
function AddDevice({ client, onClose }: { client: LRemoteClient; onClose: () => void }) {
  const [until, setUntil] = useState<Date | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [password, setPassword] = useState('');
  useEffect(() => {
    if (!until) return;
    const t = setTimeout(() => setUntil(null), until.getTime() - Date.now());
    return () => clearTimeout(t);
  }, [until]);
  const allow = () => {
    setBusy(true);
    setError('');
    client.allowNewDevice(password).then(setUntil, (e: unknown) => setError(errorText(e))).finally(() => setBusy(false));
  };
  return (
    <Sheet title="Thêm thiết bị" onClose={onClose}>
      <p>Thiết bị mới ở cùng mạng với máy chủ thì chỉ cần mở LRemote hoặc trang web rồi đăng nhập.</p>
      <p>Thiết bị mới ở nơi khác thì bấm nút dưới đây trước, rồi đăng nhập trên thiết bị đó trong 10 phút.</p>
      {until
        ? <p class="note" role="status">Một thiết bị mới đăng nhập được tới {until.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}. Bạn vẫn phải so mã rồi duyệt.</p>
        : <form onSubmit={(e) => { e.preventDefault(); allow(); }}><Password value={password} onChange={setPassword} /><Button type="submit" busy={busy}>Cho thiết bị mới vào từ internet, 10 phút</Button></form>}
      {error && <p class="error" role="alert">{error}</p>}
    </Sheet>
  );
}

function Account({ client, me, onClose, onSignOut }: { client: LRemoteClient; me: Me; onClose: () => void; onSignOut: () => Promise<void> }) {
  const [sure, setSure] = useState(false);
  return (
    <Sheet title="Tài khoản" onClose={onClose}>
      <dl>
        <dt>Email</dt><dd>{me.email}</dd>
        <dt>Máy chủ</dt><dd>{client.identity?.serverUrl.replace(/^https:\/\//, '')}</dd>
        <dt>Thiết bị này</dt><dd>{me.device.name}</dd>
      </dl>
      <p>Mã của thiết bị này:</p>
      <Code publicKey={me.device.publicKey} />
      {sure ? (
        <>
          <p>Đăng xuất sẽ gỡ thiết bị này khỏi tài khoản. Lần sau đăng nhập cần được duyệt lại.</p>
          <div class="pair"><Button kind="danger" onClick={() => void onSignOut()}>Đăng xuất</Button><Button kind="plain" onClick={() => setSure(false)}>Ở lại</Button></div>
        </>
      ) : <Button kind="plain" onClick={() => setSure(true)}>Đăng xuất khỏi máy này</Button>}
    </Sheet>
  );
}
