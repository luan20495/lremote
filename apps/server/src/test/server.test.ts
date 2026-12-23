import { ApiError, MemoryStore, NoiDeskClient, approvalMessage, generateDeviceKey, loginMessage, sign, type ServerMessage } from '@noidesk/core';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { lanAddresses, start, type Running } from '../app.js';
import { loadConfig } from '../config.js';

/** TEST_DATABASE_URL: chạy cùng bộ kiểm thử trên PostgreSQL thật. */
const DATABASE_URL = process.env['TEST_DATABASE_URL'] ?? '';
const PASS = 'mat khau rat dai 2026';
const run = randomUUID().slice(0, 8);
const mail = (n: string) => `${n}-${run}@example.test`;
let server: Running;
const clients: NoiDeskClient[] = [];

before(async () => {
  server = await start({
    ...loadConfig({ PORT: '0', DATABASE_URL, SIGNUP_CODE: 'moi-ban', TURN_URLS: 'turn:turn.test:3478', TURN_SECRET: 'x'.repeat(32) }),
    dataDir: ':memory:',
    ipLimitScale: 100,
  });
});
after(async () => {
  for (const c of clients) c.disconnect();
  await server.close();
});

const make = (role: 'ui' | 'host' = 'ui', store = new MemoryStore()) => {
  const c = new NoiDeskClient({ store, role });
  clients.push(c);
  return Object.assign(c, { store });
};
const p = (email: string, extra = {}) => ({
  serverUrl: server.url, email, password: PASS, name: 'Máy A', platform: 'mac' as const, canHost: true, signupCode: 'moi-ban', ...extra,
});
const code = (c: string) => (e: unknown) => e instanceof ApiError && e.code === c;
const until = async <T>(fn: () => T | Promise<T>, what: string): Promise<NonNullable<T>> => {
  for (let i = 0; i < 200; i++) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Chờ quá lâu: ${what}`);
};

async function pair(name: string) {
  const a = make();
  await a.register(p(mail(name)));
  const b = make();
  await b.login(p(mail(name), { name: 'Điện thoại', platform: 'ios' }));
  await a.approve((await a.devices()).find((d) => d.status === 'pending')!);
  await b.reloadMe();
  return { a, b };
}

test('đăng ký, đăng nhập, duyệt, thu hồi', async () => {
  const a = make();
  const { me, recoveryCodes } = await a.register(p(mail('flow')));
  assert.equal(me.device.status, 'approved');
  assert.equal(recoveryCodes.length, 8);

  const b = make();
  assert.equal((await b.login(p(mail('flow'), { name: 'iPad', platform: 'ios' }))).device.status, 'pending');
  await assert.rejects(b.devices(), code('device_pending'));
  await assert.rejects(b.ice(), code('device_pending'));
  await assert.rejects(b.history(), code('device_pending'));
  await assert.rejects(b.revoke(me.device.id), code('device_pending'));

  const list = await a.devices();
  const pending = list.find((d) => d.status === 'pending')!;
  assert.equal(pending.canHost, false, 'iPad không được khai là máy cho điều khiển');
  assert.equal(await a.trusts(pending.id, list), false);
  await a.approve(pending);
  await b.reloadMe();
  const after = await a.devices();
  assert.equal(await a.trusts(pending.id, after), true);
  assert.equal(await b.trusts(me.device.id, await b.devices()), true);

  await a.revoke(pending.id);
  await assert.rejects(b.devices(), code('revoked'));
  assert.equal(b.identity, null, 'khoá trên máy bị thu hồi phải được xoá');
  assert.ok((await a.history()).some((h) => h.kind === 'device.revoked'));
});

test('token mới lấy bằng khoá thiết bị, không cần mật khẩu', async () => {
  const { a } = await pair('restore');
  const again = make('ui', a.store);
  assert.equal((await again.restore())?.email, mail('restore'));
  assert.ok((await again.devices()).length === 2);
});

test('sai mật khẩu, sai mã mời, mật khẩu yếu, email trùng', async () => {
  await make().register(p(mail('neg')));
  await assert.rejects(make().login(p(mail('neg'), { password: 'sai mat khau roi nhe' })), code('bad_credentials'));
  await assert.rejects(make().login(p(mail('khong-co'))), code('bad_credentials'));
  await assert.rejects(make().register(p(mail('neg'))), code('email_taken'));
  await assert.rejects(make().register(p(mail('neg2'), { signupCode: 'sai' })), code('signup_code'));
  for (const password of ['ngan1', '123456', 'aaaaaaaa']) await assert.rejects(make().register(p(mail('neg2'), { password })), code('weak_password'));
  await make().register(p(mail('neg2'), { password: 'meo9ka' }));
});

test('dò mật khẩu bị chặn sau 10 lần', async () => {
  await make().register(p(mail('brute')));
  for (let i = 0; i < 10; i++) await assert.rejects(make().login(p(mail('brute'), { password: `sai mat khau ${i} nhe` })), code('bad_credentials'));
  await assert.rejects(make().login(p(mail('brute'))), code('rate_limited'));
});

test('nonce dùng một lần và phải do đúng khoá ký', async () => {
  const post = async (path: string, body: unknown) => {
    const r = await fetch(`${server.url}/api/v1${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return (await r.json()) as any;
  };
  const [k, other] = [await generateDeviceKey(), await generateDeviceKey()];
  const email = mail('nonce');
  const body = async (nonce: string, key: CryptoKey) => ({
    email, password: PASS, signupCode: 'moi-ban', nonce, signature: await sign(key, loginMessage(nonce, email)),
    device: { name: 'x', platform: 'web', canHost: false, publicKey: k.publicKey },
  });
  const { nonce } = await post('/auth/nonce', {});
  assert.equal((await post('/auth/register', await body(nonce, other.privateKey))).code, 'bad_signature');
  assert.equal((await post('/auth/register', await body(nonce, k.privateKey))).code, 'bad_nonce');
});

test('tài khoản này không chạm được thiết bị của tài khoản khác', async () => {
  const { a } = await pair('iso1');
  const { a: x, b: y } = await pair('iso2');
  const z = make();
  await z.login(p(mail('iso2'), { name: 'chờ', platform: 'web' }));
  const pending = (await x.devices()).find((d) => d.status === 'pending')!;
  await assert.rejects(a.approve(pending), code('not_pending'));
  await assert.rejects(a.revoke(y.identity!.deviceId), code('not_found'));
  await a.rename(y.identity!.deviceId, 'bị đổi tên');
  assert.ok((await x.devices()).every((d) => d.name !== 'bị đổi tên'));
  assert.ok((await a.devices()).every((d) => d.id !== y.identity!.deviceId));
});

test('chữ ký duyệt giả bị máy chủ từ chối', async () => {
  const { a, b } = await pair('sig');
  const c = make();
  await c.login(p(mail('sig'), { name: 'mới', platform: 'web' }));
  const pending = (await a.devices()).find((d) => d.status === 'pending')!;
  const real = a.identity!.privateKey;
  a.identity!.privateKey = b.identity!.privateKey;
  await assert.rejects(a.approve(pending), code('bad_signature'));
  a.identity!.privateKey = real;
  assert.ok(approvalMessage('a', 'b', 'c').includes('b'));
});

test('mã khôi phục cũng bị chặn sau 10 lần thử, kể cả từ thiết bị khác', async () => {
  const a = make();
  const { recoveryCodes } = await a.register(p(mail('recbrute')));
  const [b, c] = [make(), make()];
  await b.login(p(mail('recbrute'), { platform: 'web' }));
  await c.login(p(mail('recbrute'), { platform: 'web' }));
  for (let i = 0; i < 10; i++) await assert.rejects((i % 2 ? b : c).recover(`AAAA-BBBB-CCCC-${1000 + i}`), code('bad_code'));
  await assert.rejects(b.recover(recoveryCodes[0]!), code('rate_limited'));
  await assert.rejects(b.devices(), code('device_pending'));
});

test('mã khôi phục: vào được một lần, nhưng máy cũ chưa tin cho tới khi người dùng xác nhận tại chỗ', async () => {
  const a = make();
  const { recoveryCodes } = await a.register(p(mail('rec')));
  const b = make();
  await b.login(p(mail('rec'), { name: 'máy mới', platform: 'windows' }));
  await assert.rejects(b.recover('AAAA-BBBB-CCCC-DDDD'), code('bad_code'));
  assert.equal((await b.recover(recoveryCodes[0]!.toLowerCase())).device.status, 'approved');
  const list = await a.devices();
  const bView = list.find((d) => d.id === b.identity!.deviceId)!;
  assert.equal(await a.trusts(bView.id, list), false);
  await a.trustLocally(bView);
  assert.equal(await a.trusts(bView.id, list), true);
  const c = make();
  await c.login(p(mail('rec'), { name: 'máy 3', platform: 'web' }));
  await assert.rejects(c.recover(recoveryCodes[0]!), code('bad_code'));
  // Mã bị lộ: tạo lại thì mọi mã cũ hết tác dụng, và phải có mật khẩu.
  await assert.rejects(a.renewRecoveryCodes('sai mat khau nhe'), code('bad_credentials'));
  const fresh = await a.renewRecoveryCodes(PASS);
  assert.equal(fresh.length, 8);
  await assert.rejects(c.recover(recoveryCodes[1]!), code('bad_code'));
  assert.equal((await c.recover(fresh[0]!)).device.status, 'approved');
});

test('thu hồi kéo theo các thiết bị do nó duyệt', async () => {
  const { a, b } = await pair('cas');
  const c = make();
  await c.login(p(mail('cas'), { name: 'do B duyệt', platform: 'web' }));
  await b.approve((await b.devices()).find((d) => d.status === 'pending')!);
  await c.reloadMe();
  assert.equal(await a.trusts(c.identity!.deviceId, await a.devices()), true);
  await a.revoke(b.identity!.deviceId, true);
  const list = await a.devices();
  assert.equal(list.filter((d) => d.status === 'revoked').length, 2);
});

test('đổi mật khẩu', async () => {
  const { a } = await pair('pw');
  await assert.rejects(a.changePassword('sai', 'mat khau moi 12345'), code('bad_credentials'));
  await a.changePassword(PASS, 'mat khau moi 12345');
  await assert.rejects(make().login(p(mail('pw'))), code('bad_credentials'));
});

test('TURN trả mật khẩu tạm', async () => {
  const { a } = await pair('ice');
  const s = (await a.ice()).iceServers.at(-1)!;
  assert.match(s.username!, /^\d{10}:[0-9a-f-]{36}$/);
  assert.ok(s.credential);
});

test('kênh tin: hiện trạng thái, chuyển tin bắt tay, báo kết thúc, ngắt khi thu hồi', async () => {
  const a = make('host');
  await a.register(p(mail('ws')));
  const b = make();
  await b.login(p(mail('ws'), { name: 'web', platform: 'web' }));
  a.connect();
  b.connect();
  await until(() => a.link === 'online' && b.link === 'online', 'online');
  const got: Record<'a' | 'b', ServerMessage[]> = { a: [], b: [] };
  a.on('message', (m) => got.a.push(m));
  b.on('message', (m) => got.b.push(m));
  const hostId = a.identity!.deviceId;

  b.send({ t: 'session.open', sessionId: randomUUID(), hostId });
  await until(() => got.b.some((m) => m.t === 'error' && m.code === 'device_pending'), 'thiết bị chờ duyệt bị từ chối');
  await a.approve((await a.devices()).find((d) => d.status === 'pending')!);
  await b.reloadMe();
  assert.equal((await b.devices()).find((d) => d.id === hostId)!.hosting, true);

  const sessionId = randomUUID();
  b.send({ t: 'session.open', sessionId, hostId });
  b.send({ t: 'signal', sessionId, body: 'xin chào', sig: 's' });
  await until(() => got.a.some((m) => m.t === 'signal' && m.body === 'xin chào' && m.from === b.identity!.deviceId), 'signal');
  assert.ok(got.a.findIndex((m) => m.t === 'session.incoming') < got.a.findIndex((m) => m.t === 'signal'));

  // Tài khoản khác biết mã phiên cũng không chen vào được.
  const { a: x } = await pair('ws-la');
  x.connect();
  await until(() => x.link === 'online', 'x online');
  x.send({ t: 'signal', sessionId, body: 'chen ngang', sig: 's' });
  x.send({ t: 'session.end', sessionId, reason: 'pha' });
  x.send({ t: 'session.open', sessionId: randomUUID(), hostId });
  const xs: ServerMessage[] = [];
  x.on('message', (m) => xs.push(m));
  await until(() => xs.some((m) => m.t === 'error' && m.code === 'host_offline'), 'x bị từ chối');
  assert.ok(!got.a.some((m) => (m.t === 'signal' && m.body === 'chen ngang') || m.t === 'session.ended'));

  await a.revoke(b.identity!.deviceId);
  await until(() => got.a.some((m) => m.t === 'session.ended' && m.reason === 'revoked'), 'phiên ngắt');
  await until(() => b.identity === null, 'b bị đăng xuất');
});

test('máy vừa được duyệt nhận điều khiển được ngay, không phải nối lại', async () => {
  const a = make();
  const { recoveryCodes } = await a.register(p(mail('promote')));
  for (const how of ['approve', 'recover'] as const) {
    const h = make('host');
    await h.login(p(mail('promote'), { name: how, platform: 'windows' }));
    h.connect();
    await until(() => h.link === 'online', 'online');
    const find = async () => (await a.devices()).find((d) => d.id === h.identity!.deviceId)!;
    assert.equal((await find()).hosting, false);
    if (how === 'approve') await a.approve(await find());
    else await h.recover(recoveryCodes[0]!);
    assert.equal((await find()).hosting, true, how);
  }
  // Trình duyệt xin vai trò host thì không bao giờ được.
  const w = make('host');
  await w.login(p(mail('promote'), { name: 'web', platform: 'web' }));
  w.connect();
  await until(() => w.link === 'online', 'online');
  await a.approve((await a.devices()).find((d) => d.id === w.identity!.deviceId)!);
  assert.equal((await a.devices()).find((d) => d.id === w.identity!.deviceId)!.hosting, false);
});

test('rớt kênh tin giữa phiên: nối lại thì nhận lại phiên và các tin đã lỡ, máy khác không cướp được', async () => {
  const a = make('host');
  await a.register(p(mail('resume')));
  const b = make();
  await b.login(p(mail('resume'), { name: 'b', platform: 'web' }));
  await a.approve((await a.devices()).find((d) => d.status === 'pending')!);
  const c = make();
  await c.login(p(mail('resume'), { name: 'c', platform: 'web' }));
  await a.approve((await a.devices()).find((d) => d.status === 'pending')!);
  for (const x of [a, b, c]) x.connect();
  await until(() => [a, b, c].every((x) => x.link === 'online'), 'online');
  const got: ServerMessage[] = [];
  const cs: ServerMessage[] = [];
  b.on('message', (m) => got.push(m));
  c.on('message', (m) => cs.push(m));
  const sessionId = randomUUID();
  let opened = false;
  a.on('message', (m) => (opened ||= m.t === 'session.incoming'));
  b.keep(sessionId, true);
  b.send({ t: 'session.open', sessionId, hostId: a.identity!.deviceId });
  await until(() => opened, 'mở phiên');
  b.disconnect();
  await until(async () => !(await a.devices()).find((d) => d.id === b.identity!.deviceId)!.online, 'b rời');
  a.send({ t: 'signal', sessionId, body: 'lỡ', sig: 's' });
  c.send({ t: 'session.resume', sessionId });
  await until(() => cs.some((m) => m.t === 'session.ended'), 'c bị từ chối');
  assert.ok(!cs.some((m) => m.t === 'signal'));
  b.connect();
  await until(() => got.some((m) => m.t === 'signal' && m.body === 'lỡ'), 'tin đã lỡ');
  assert.ok(!got.some((m) => m.t === 'session.ended'));
});

test('địa chỉ dự phòng: tự chuyển khi địa chỉ chính không tới được, và từ chối máy chủ khác', async () => {
  const { a } = await pair('alt');
  const good = server.url;
  await a.setServer(good.replace('localhost', '127.0.0.1'), 'alt');
  a.identity!.serverUrl = 'http://localhost:1';
  (a as any).token = null;
  await assert.rejects(a.devices(), code('network'));
  assert.equal((await a.devices()).length, 2);
  assert.equal(a.identity!.serverUrl, good.replace('localhost', '127.0.0.1'));
  const other = await start({ ...loadConfig({ PORT: '0' }), dataDir: ':memory:' });
  await assert.rejects(a.setServer(other.url, 'main'), code('revoked'));
  await other.close();
  assert.equal((await a.devices()).length, 2, 'khoá không bị xoá vì một máy chủ lạ');
});

test('TURN của Cloudflare: xin mật khẩu qua API, nhớ lại, và không chặn phiên khi API hỏng', async () => {
  const { createServer } = await import('node:http');
  let calls = 0;
  let broken = false;
  const api = createServer((q, r) => {
    calls++;
    let body = '';
    q.on('data', (d) => (body += d)).on('end', () => {
      const ok = !broken && q.url === '/v1/turn/keys/keykeykey/credentials/generate-ice-servers' && q.headers.authorization === 'Bearer bi-mat' && JSON.parse(body).ttl === 43200;
      r.writeHead(ok ? 201 : 500, { 'content-type': 'application/json' });
      r.end(JSON.stringify(ok ? { iceServers: [{ urls: ['stun:stun.cloudflare.com:3478'] }, { urls: ['turn:turn.cloudflare.com:3478?transport=udp', 'javascript:x'], username: 'u', credential: 'c' }] } : {}));
    });
  }).listen(0);
  const base = { ...loadConfig({ PORT: '0', CF_TURN_KEY_ID: 'keykeykey', CF_TURN_API_TOKEN: 'bi-mat' }), dataDir: ':memory:', cloudflareUrl: `http://127.0.0.1:${(api.address() as any).port}` };
  const s1 = await start(base);
  const a = make();
  await a.register({ ...p(mail('cf')), serverUrl: s1.url });
  const want = [{ urls: ['stun:stun.cloudflare.com:3478'] }, { urls: ['turn:turn.cloudflare.com:3478?transport=udp'], username: 'u', credential: 'c' }];
  assert.deepEqual((await a.ice()).iceServers, want);
  assert.deepEqual((await a.ice()).iceServers, want);
  assert.equal(calls, 1);
  await s1.close();
  broken = true;
  const s2 = await start(base);
  const b = make();
  await b.register({ ...p(mail('cf')), serverUrl: s2.url });
  assert.deepEqual((await b.ice()).iceServers, []);
  await s2.close();
  api.close();
});

/** Như Safari trên iPhone với chứng chỉ tự ký: trang và API chạy, WebSocket thì không. */
class NoWebSocket {
  onclose?: (e: { code: number }) => void;
  readyState = 3;
  constructor() {
    setTimeout(() => this.onclose?.({ code: 1006 }), 5);
  }
  close() {}
}

test('trình duyệt không mở được WebSocket vẫn điều khiển được qua kênh HTTPS', async () => {
  const { a: host } = await pair('httpch');
  host.disconnect();
  const h = new NoiDeskClient({ store: host.store, role: 'host' });
  clients.push(h);
  await h.restore();
  h.connect();
  await until(() => h.link === 'online', 'host lên mạng');

  const web = new NoiDeskClient({ store: new MemoryStore(), WebSocket: NoWebSocket as unknown as typeof WebSocket });
  clients.push(web);
  await web.login(p(mail('httpch'), { name: 'iPhone', platform: 'web', canHost: false }));
  let changed = 0;
  web.on('devices', () => changed++);
  web.connect();
  await until(() => web.link === 'online', 'kênh HTTPS mở');
  const seen = changed;
  await h.approve((await h.devices()).find((d) => d.status === 'pending')!);
  await until(() => changed > seen, 'được báo là đã duyệt');

  const atHost: ServerMessage[] = [];
  const atWeb: ServerMessage[] = [];
  h.on('message', (m) => atHost.push(m));
  web.on('message', (m) => atWeb.push(m));
  const sessionId = randomUUID();
  web.send({ t: 'session.open', sessionId, hostId: h.identity!.deviceId });
  for (let i = 0; i < 60; i++) web.send({ t: 'signal', sessionId, body: `b${i}`, sig: 's' });
  await until(() => atHost.length === 61, 'máy kia nhận đủ tin');
  assert.deepEqual(atHost.slice(1).map((m) => m.t === 'signal' && m.body), Array.from({ length: 60 }, (_, i) => `b${i}`), 'đúng thứ tự');
  h.send({ t: 'signal', sessionId, body: 'x'.repeat(60_000), sig: 's' });
  h.send({ t: 'signal', sessionId, body: 'tiếng Việt', sig: 's' });
  await until(() => atWeb.length === 2, 'tin về tới trình duyệt');
  assert.equal(atWeb[1]!.t === 'signal' && atWeb[1]!.body, 'tiếng Việt');

  let out = false;
  web.on('signedOut', () => (out = true));
  await h.revoke(web.identity!.deviceId);
  await until(() => atHost.some((m) => m.t === 'session.ended'), 'phiên kết thúc khi thu hồi');
  await until(() => out || web.link !== 'online', 'trình duyệt bị ngắt');

  const post = (body: unknown) => fetch(`${server.url}/api/v1/channel`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.status);
  assert.equal(await post({ key: 'doan-bua', messages: [{ t: 'ping' }] }), 404);
  assert.equal(await post({}), 404);
  assert.equal((await fetch(`${server.url}/api/v1/channel`)).status, 401);
});

test('mật khẩu có dấu: gõ bằng hệ nào cũng khớp; đặt lại ngay trên máy chủ', async () => {
  const a = make();
  const pass = 'mật khẩu có dấu';
  await a.register(p(mail('dau'), { password: pass.normalize('NFD') }));
  await make().login(p(mail('dau'), { password: pass.normalize('NFC') }));
  await make().login(p(mail('dau'), { password: pass.normalize('NFD') }));

  for (let i = 0; i < 9; i++) await make().login(p(mail('dau'), { password: 'sai' })).catch(() => undefined);
  await assert.rejects(server.resetPassword(mail('dau'), 'ngan'));
  await assert.rejects(server.resetPassword(mail('khong-co'), 'mat khau hoan toan moi'));
  await server.resetPassword(mail('dau').toUpperCase(), 'mat khau hoan toan moi');
  assert.ok((await server.emails()).includes(mail('dau')));
  await assert.rejects(make().login(p(mail('dau'), { password: pass })), code('bad_credentials'));
  const b = make();
  assert.equal((await b.login(p(mail('dau'), { password: 'mat khau hoan toan moi' }))).device.status, 'pending', 'vẫn phải duyệt');
  assert.ok((await a.history()).some((h) => h.kind === 'password.reset'));
});

test('địa chỉ cho máy khác nhập: bỏ card ảo, mạng thật đứng trước', () => {
  const i = (address: string, internal = false) => [{ address, internal, family: 'IPv4' }] as any;
  assert.deepEqual(lanAddresses({ 'vEthernet (WSL)': i('172.22.0.1'), 'Loopback Pseudo-Interface 1': i('127.0.0.1', true), Ethernet: i('10.0.0.5'), 'Wi-Fi': i('192.168.1.20') }), ['192.168.1.20', '10.0.0.5']);
  assert.deepEqual(lanAddresses({ en0: i('192.168.1.3'), utun3: i('10.8.0.2'), bridge100: i('192.168.64.1') }), ['192.168.1.3']);
  assert.deepEqual(lanAddresses({ docker0: i('172.17.0.1') }), ['172.17.0.1']);
  assert.deepEqual(lanAddresses({ eth0: i('169.254.3.4') }), []);
});

test('không mở HTTP trần ra mạng', () => {
  assert.throws(() => loadConfig({ HOST: '0.0.0.0' }), /HTTP trần/);
  assert.equal(loadConfig({ TLS: 'self' }).host, '0.0.0.0');
  assert.throws(() => NoiDeskClient.normalizeUrl('http://192.168.1.5:8787'), code('insecure'));
});

test('kênh tin từ chối trang web lạ và phiên bản cũ', async () => {
  const ws = await import('ws');
  const s1 = new ws.WebSocket(`${server.url.replace('http', 'ws')}/ws`, { origin: 'https://evil.test' });
  await new Promise<void>((ok, no) => {
    s1.on('error', () => ok());
    s1.on('open', () => no(new Error('đáng ra phải bị chặn')));
  });
  const s2 = new ws.WebSocket(`${server.url.replace('http', 'ws')}/ws`);
  s2.on('open', () => s2.send(JSON.stringify({ t: 'auth', token: 'x', role: 'ui', v: 999 })));
  assert.equal(await new Promise((ok) => s2.on('close', (c) => ok(c))), 4010);
});
