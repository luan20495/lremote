import { ApiError, MemoryStore, LRemoteClient, approvalMessage, generateDeviceKey, loginMessage, sign, tokenMessage, type ServerMessage } from '@lremote/core';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { lanAddresses, start, type Running } from '../app.js';
import { loadConfig } from '../config.js';
import { isOutside, isPrivate, limitKey, upgradeAddress } from '../origin.js';

/** TEST_DATABASE_URL: run the same tests against a real PostgreSQL. */
const DATABASE_URL = process.env['TEST_DATABASE_URL'] ?? '';
const PASS = 'a rather long password 2026';
const run = randomUUID().slice(0, 8);
const mail = (n: string) => `${n}-${run}@example.test`;
let server: Running;
const clients: LRemoteClient[] = [];

before(async () => {
  server = await start({
    ...loadConfig({ PORT: '0', DATABASE_URL, SIGNUP_CODE: 'invite-me', TURN_URLS: 'turn:turn.test:3478', TURN_SECRET: 'x'.repeat(32) }),
    dataDir: ':memory:',
    ipLimitScale: 100,
  });
});
after(async () => {
  for (const c of clients) c.disconnect();
  await server.close();
});

const make = (role: 'ui' | 'host' = 'ui', store = new MemoryStore()) => {
  const c = new LRemoteClient({ store, role });
  clients.push(c);
  return Object.assign(c, { store });
};
const p = (email: string, extra = {}) => ({
  serverUrl: server.url, email, password: PASS, name: 'Machine A', platform: 'mac' as const, canHost: true, signupCode: 'invite-me', ...extra,
});
const code = (c: string) => (e: unknown) => e instanceof ApiError && e.code === c;
const until = async <T>(fn: () => T | Promise<T>, what: string): Promise<NonNullable<T>> => {
  for (let i = 0; i < 200; i++) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out: ${what}`);
};

async function pair(name: string) {
  const a = make();
  await a.register(p(mail(name)));
  const b = make();
  await b.login(p(mail(name), { name: 'Phone', platform: 'ios' }));
  await a.approve((await a.devices()).find((d) => d.status === 'pending')!);
  await b.reloadMe();
  return { a, b };
}

test('sign up, sign in, approve, revoke', async () => {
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
  assert.equal(pending.canHost, false, 'an iPad cannot claim to be controllable');
  assert.equal(await a.trusts(pending.id, list), false);
  await a.approve(pending);
  await b.reloadMe();
  const after = await a.devices();
  assert.equal(await a.trusts(pending.id, after), true);
  assert.equal(await b.trusts(me.device.id, await b.devices()), true);

  await a.revoke(pending.id);
  await assert.rejects(b.devices(), code('revoked'));
  assert.equal(b.identity, null, 'the key on a revoked machine must be erased');
  assert.ok((await a.history()).some((h) => h.kind === 'device.revoked'));
});

test('new tokens come from the device key, without a password', async () => {
  const { a } = await pair('restore');
  const again = make('ui', a.store);
  assert.equal((await again.restore())?.email, mail('restore'));
  assert.ok((await again.devices()).length === 2);
});

test('wrong password, wrong invite code, weak password, duplicate email', async () => {
  await make().register(p(mail('neg')));
  await assert.rejects(make().login(p(mail('neg'), { password: 'not the right password' })), code('bad_credentials'));
  await assert.rejects(make().login(p(mail('missing'))), code('bad_credentials'));
  await assert.rejects(make().register(p(mail('neg'))), code('email_taken'));
  await assert.rejects(make().register(p(mail('neg2'), { signupCode: 'wrong' })), code('signup_code'));
  for (const password of ['sho1t', '123456', 'aaaaaaaa']) await assert.rejects(make().register(p(mail('neg2'), { password })), code('weak_password'));
  await make().register(p(mail('neg2'), { password: 'cat9ka' }));
});

test('password guessing is blocked after 10 tries', async () => {
  await make().register(p(mail('brute')));
  for (let i = 0; i < 10; i++) await assert.rejects(make().login(p(mail('brute'), { password: `wrong password ${i}` })), code('bad_credentials'));
  await assert.rejects(make().login(p(mail('brute'))), code('rate_limited'));
});

test('a nonce works once and must be signed by the right key', async () => {
  const post = async (path: string, body: unknown) => {
    const r = await fetch(`${server.url}/api/v1${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return (await r.json()) as any;
  };
  const [k, other] = [await generateDeviceKey(), await generateDeviceKey()];
  const email = mail('nonce');
  const body = async (nonce: string, key: CryptoKey) => ({
    email, password: PASS, signupCode: 'invite-me', nonce, signature: await sign(key, loginMessage(nonce, email)),
    device: { name: 'x', platform: 'web', canHost: false, publicKey: k.publicKey },
  });
  const { nonce } = await post('/auth/nonce', {});
  assert.equal((await post('/auth/register', await body(nonce, other.privateKey))).code, 'bad_signature');
  assert.equal((await post('/auth/register', await body(nonce, k.privateKey))).code, 'bad_nonce');
});

test("one account cannot touch another account's devices", async () => {
  const { a } = await pair('iso1');
  const { a: x, b: y } = await pair('iso2');
  const z = make();
  await z.login(p(mail('iso2'), { name: 'pending one', platform: 'web' }));
  const pending = (await x.devices()).find((d) => d.status === 'pending')!;
  await assert.rejects(a.approve(pending), code('not_pending'));
  await assert.rejects(a.revoke(y.identity!.deviceId), code('not_found'));
  await a.rename(y.identity!.deviceId, 'renamed');
  assert.ok((await x.devices()).every((d) => d.name !== 'renamed'));
  assert.ok((await a.devices()).every((d) => d.id !== y.identity!.deviceId));
});

test('the server rejects a forged approval signature', async () => {
  const { a, b } = await pair('sig');
  const c = make();
  await c.login(p(mail('sig'), { name: 'new one', platform: 'web' }));
  const pending = (await a.devices()).find((d) => d.status === 'pending')!;
  const real = a.identity!.privateKey;
  a.identity!.privateKey = b.identity!.privateKey;
  await assert.rejects(a.approve(pending), code('bad_signature'));
  a.identity!.privateKey = real;
  assert.ok(approvalMessage('a', 'b', 'c').includes('b'));
});

test('recovery codes are blocked after 10 tries, even across devices', async () => {
  const a = make();
  const { recoveryCodes } = await a.register(p(mail('recbrute')));
  const [b, c] = [make(), make()];
  await b.login(p(mail('recbrute'), { platform: 'web' }));
  await c.login(p(mail('recbrute'), { platform: 'web' }));
  for (let i = 0; i < 10; i++) await assert.rejects((i % 2 ? b : c).recover(`AAAA-BBBB-CCCC-${1000 + i}`), code('bad_code'));
  await assert.rejects(b.recover(recoveryCodes[0]!), code('rate_limited'));
  await assert.rejects(b.devices(), code('device_pending'));
});

test('recovery code: works once, but old machines do not trust it until someone confirms there', async () => {
  const a = make();
  const { recoveryCodes } = await a.register(p(mail('rec')));
  const b = make();
  await b.login(p(mail('rec'), { name: 'new machine', platform: 'windows' }));
  await assert.rejects(b.recover('AAAA-BBBB-CCCC-DDDD'), code('bad_code'));
  assert.equal((await b.recover(recoveryCodes[0]!.toLowerCase())).device.status, 'approved');
  const list = await a.devices();
  const bView = list.find((d) => d.id === b.identity!.deviceId)!;
  assert.equal(await a.trusts(bView.id, list), false);
  await a.trustLocally(bView);
  assert.equal(await a.trusts(bView.id, list), true);
  const c = make();
  await c.login(p(mail('rec'), { name: 'machine 3', platform: 'web' }));
  await assert.rejects(c.recover(recoveryCodes[0]!), code('bad_code'));
  // Codes leaked: after renewing, every old code is dead, and it takes the password.
  await assert.rejects(a.renewRecoveryCodes('wrong password'), code('bad_credentials'));
  const fresh = await a.renewRecoveryCodes(PASS);
  assert.equal(fresh.length, 8);
  await assert.rejects(c.recover(recoveryCodes[1]!), code('bad_code'));
  assert.equal((await c.recover(fresh[0]!)).device.status, 'approved');
});

test('revoking can cascade to the devices it approved', async () => {
  const { a, b } = await pair('cas');
  const c = make();
  await c.login(p(mail('cas'), { name: 'approved by B', platform: 'web' }));
  await b.approve((await b.devices()).find((d) => d.status === 'pending')!);
  await c.reloadMe();
  assert.equal(await a.trusts(c.identity!.deviceId, await a.devices()), true);
  await a.revoke(b.identity!.deviceId, true);
  const list = await a.devices();
  assert.equal(list.filter((d) => d.status === 'revoked').length, 2);
});

test('change password', async () => {
  const { a } = await pair('pw');
  await assert.rejects(a.changePassword('wrong', 'new password 12345'), code('bad_credentials'));
  await a.changePassword(PASS, 'new password 12345');
  await assert.rejects(make().login(p(mail('pw'))), code('bad_credentials'));
});

test('TURN returns temporary credentials', async () => {
  const { a } = await pair('ice');
  const s = (await a.ice()).iceServers.at(-1)!;
  assert.match(s.username!, /^\d{10}:[0-9a-f-]{36}$/);
  assert.ok(s.credential);
});

test('message link: presence, handshake relay, end notice, cut on revocation', async () => {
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
  await until(() => got.b.some((m) => m.t === 'error' && m.code === 'device_pending'), 'pending device refused');
  await a.approve((await a.devices()).find((d) => d.status === 'pending')!);
  await b.reloadMe();
  assert.equal((await b.devices()).find((d) => d.id === hostId)!.hosting, true);

  const sessionId = randomUUID();
  b.send({ t: 'session.open', sessionId, hostId });
  b.send({ t: 'signal', sessionId, body: 'hello', sig: 's' });
  await until(() => got.a.some((m) => m.t === 'signal' && m.body === 'hello' && m.from === b.identity!.deviceId), 'signal');
  assert.ok(got.a.findIndex((m) => m.t === 'session.incoming') < got.a.findIndex((m) => m.t === 'signal'));

  // Another account that knows the session id cannot cut in.
  const { a: x } = await pair('ws-la');
  x.connect();
  await until(() => x.link === 'online', 'x online');
  x.send({ t: 'signal', sessionId, body: 'chen ngang', sig: 's' });
  x.send({ t: 'session.end', sessionId, reason: 'pha' });
  x.send({ t: 'session.open', sessionId: randomUUID(), hostId });
  const xs: ServerMessage[] = [];
  x.on('message', (m) => xs.push(m));
  await until(() => xs.some((m) => m.t === 'error' && m.code === 'host_offline'), 'x refused');
  assert.ok(!got.a.some((m) => (m.t === 'signal' && m.body === 'chen ngang') || m.t === 'session.ended'));

  await a.revoke(b.identity!.deviceId);
  await until(() => got.a.some((m) => m.t === 'session.ended' && m.reason === 'revoked'), 'session cut');
  await until(() => b.identity === null, 'b signed out');
});

test('a machine that was just approved can be controlled at once, without reconnecting', async () => {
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
  // A browser asking for the host role never gets it.
  const w = make('host');
  await w.login(p(mail('promote'), { name: 'web', platform: 'web' }));
  w.connect();
  await until(() => w.link === 'online', 'online');
  await a.approve((await a.devices()).find((d) => d.id === w.identity!.deviceId)!);
  assert.equal((await a.devices()).find((d) => d.id === w.identity!.deviceId)!.hosting, false);
});

test('link lost mid-session: reconnecting brings back the session and missed messages, and no other machine can steal it', async () => {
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
  await until(() => opened, 'session open');
  b.disconnect();
  await until(async () => !(await a.devices()).find((d) => d.id === b.identity!.deviceId)!.online, 'b gone');
  a.send({ t: 'signal', sessionId, body: 'missed', sig: 's' });
  c.send({ t: 'session.resume', sessionId });
  await until(() => cs.some((m) => m.t === 'session.ended'), 'c refused');
  assert.ok(!cs.some((m) => m.t === 'signal'));
  b.connect();
  await until(() => got.some((m) => m.t === 'signal' && m.body === 'missed'), 'missed message');
  assert.ok(!got.some((m) => m.t === 'session.ended'));
});

test('fallback address: used when the main one is unreachable, and a different server is refused', async () => {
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
  assert.equal((await a.devices()).length, 2, 'a strange server must not erase the key');
});

test('Cloudflare TURN: credentials through the API, cached, and an API failure does not block sessions', async () => {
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

test('a pending retry must not disturb a link that was reopened by hand', async () => {
  const { a } = await pair('retry');
  a.connect();
  await until(() => a.link === 'online', 'online');
  const inner = a as unknown as { ws: { close(): void } | null; retry: number };
  inner.retry = 1;
  inner.ws!.close();
  await until(() => !inner.ws, 'dropped');
  a.connect();
  await until(() => a.link === 'online', 'back online');
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(a.link, 'online');
});

test('a session opened while the link is coming back reaches the other machine', async () => {
  const { a: host, b } = await pair('early');
  host.disconnect();
  const h = new LRemoteClient({ store: host.store, role: 'host' });
  clients.push(h);
  await h.restore();
  h.connect();
  b.connect();
  await until(() => h.link === 'online' && b.link === 'online', 'both online');
  const incoming: string[] = [];
  const ended: string[] = [];
  h.on('message', (m) => { if (m.t === 'session.incoming') incoming.push(m.sessionId); });
  b.on('message', (m) => { if (m.t === 'session.ended') ended.push(m.reason); });
  const inner = b as unknown as { ws: { close(): void } | null };
  inner.ws!.close();
  await until(() => !inner.ws, 'dropped');
  const sessionId = randomUUID();
  b.keep(sessionId, true);
  b.send({ t: 'session.open', sessionId, hostId: h.identity!.deviceId });
  await until(() => incoming.includes(sessionId), 'the host hears about it');
  assert.deepEqual(ended, []);
});

test('a server that is only down does not switch to the HTTPS channel', async () => {
  const { a } = await pair('down');
  const urls: string[] = [];
  const spy = new LRemoteClient({ store: a.store, fetch: async (u, i) => { urls.push(String(u)); if (String(u).endsWith('/health')) throw new TypeError('offline'); return fetch(u, i); }, WebSocket: NoWebSocket as unknown as typeof WebSocket });
  clients.push(spy);
  await spy.restore();
  spy.connect();
  await until(() => urls.filter((u) => u.endsWith('/health')).length >= 3, 'three failed tries');
  assert.ok(!urls.some((u) => u.endsWith('/channel')));
});

/** Like Safari on an iPhone with a self-signed certificate: page and API work, WebSocket does not. */
class NoWebSocket {
  onclose?: (e: { code: number }) => void;
  readyState = 3;
  constructor() {
    setTimeout(() => this.onclose?.({ code: 1006 }), 5);
  }
  close() {}
}

test('a browser without WebSocket can still control through the HTTPS channel', async () => {
  const { a: host } = await pair('httpch');
  host.disconnect();
  const h = new LRemoteClient({ store: host.store, role: 'host' });
  clients.push(h);
  await h.restore();
  h.connect();
  await until(() => h.link === 'online', 'host online');

  const web = new LRemoteClient({ store: new MemoryStore(), WebSocket: NoWebSocket as unknown as typeof WebSocket });
  clients.push(web);
  await web.login(p(mail('httpch'), { name: 'iPhone', platform: 'web', canHost: false }));
  let changed = 0;
  web.on('devices', () => changed++);
  web.connect();
  await until(() => web.link === 'online', 'HTTPS channel open');
  const seen = changed;
  await h.approve((await h.devices()).find((d) => d.status === 'pending')!);
  await until(() => changed > seen, 'told about the approval');

  const atHost: ServerMessage[] = [];
  const atWeb: ServerMessage[] = [];
  h.on('message', (m) => atHost.push(m));
  web.on('message', (m) => atWeb.push(m));
  const sessionId = randomUUID();
  web.send({ t: 'session.open', sessionId, hostId: h.identity!.deviceId });
  for (let i = 0; i < 60; i++) web.send({ t: 'signal', sessionId, body: `b${i}`, sig: 's' });
  await until(() => atHost.length === 61, 'host got every message');
  assert.deepEqual(atHost.slice(1).map((m) => m.t === 'signal' && m.body), Array.from({ length: 60 }, (_, i) => `b${i}`), 'in order');
  h.send({ t: 'signal', sessionId, body: 'x'.repeat(60_000), sig: 's' });
  h.send({ t: 'signal', sessionId, body: 'tiếng Việt', sig: 's' });
  await until(() => atWeb.length === 2, 'messages reach the browser');
  assert.equal(atWeb[1]!.t === 'signal' && atWeb[1]!.body, 'tiếng Việt');

  let out = false;
  web.on('signedOut', () => (out = true));
  await h.revoke(web.identity!.deviceId);
  await until(() => atHost.some((m) => m.t === 'session.ended'), 'session ends on revocation');
  await until(() => out || web.link !== 'online', 'browser disconnected');

  const post = (body: unknown) => fetch(`${server.url}/api/v1/channel`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.status);
  assert.equal(await post({ key: 'a-guess', messages: [{ t: 'ping' }] }), 404);
  assert.equal(await post({}), 404);
  assert.equal((await fetch(`${server.url}/api/v1/channel`)).status, 401);
});

test('accented passwords match from any system; reset on the server machine', async () => {
  const a = make();
  const pass = 'mật khẩu có dấu';
  await a.register(p(mail('accents'), { password: pass.normalize('NFD') }));
  await make().login(p(mail('accents'), { password: pass.normalize('NFC') }));
  await make().login(p(mail('accents'), { password: pass.normalize('NFD') }));

  for (let i = 0; i < 9; i++) await make().login(p(mail('accents'), { password: 'wrong' })).catch(() => undefined);
  await assert.rejects(server.resetPassword(mail('accents'), 'short'));
  await assert.rejects(server.resetPassword(mail('missing'), 'an entirely new password'));
  await server.resetPassword(mail('accents').toUpperCase(), 'an entirely new password');
  assert.ok((await server.emails()).includes(mail('accents')));
  await assert.rejects(make().login(p(mail('accents'), { password: pass })), code('bad_credentials'));
  const b = make();
  assert.equal((await b.login(p(mail('accents'), { password: 'an entirely new password' }))).device.status, 'pending', 'still needs approval');
  assert.ok((await a.history()).some((h) => h.kind === 'password.reset'));
});

test('addresses for other machines: no virtual adapters, real network first', () => {
  const i = (address: string, internal = false) => [{ address, internal, family: 'IPv4' }] as any;
  assert.deepEqual(lanAddresses({ 'vEthernet (WSL)': i('172.22.0.1'), 'Loopback Pseudo-Interface 1': i('127.0.0.1', true), Ethernet: i('10.0.0.5'), 'Wi-Fi': i('192.168.1.20') }), ['192.168.1.20', '10.0.0.5']);
  assert.deepEqual(lanAddresses({ en0: i('192.168.1.3'), utun3: i('10.8.0.2'), bridge100: i('192.168.64.1') }), ['192.168.1.3']);
  assert.deepEqual(lanAddresses({ docker0: i('172.17.0.1') }), ['172.17.0.1']);
  assert.deepEqual(lanAddresses({ eth0: i('169.254.3.4') }), []);
});

test('refuses plain HTTP on the network', () => {
  assert.throws(() => loadConfig({ HOST: '0.0.0.0' }), /plain HTTP/);
  assert.equal(loadConfig({ TLS: 'self' }).host, '0.0.0.0');
  assert.throws(() => LRemoteClient.normalizeUrl('http://192.168.1.5:8787'), code('insecure'));
});

test('the message link refuses foreign websites and old versions', async () => {
  const ws = await import('ws');
  const s1 = new ws.WebSocket(`${server.url.replace('http', 'ws')}/ws`, { origin: 'https://evil.test' });
  await new Promise<void>((ok, no) => {
    s1.on('error', () => ok());
    s1.on('open', () => no(new Error('should have been blocked')));
  });
  const s2 = new ws.WebSocket(`${server.url.replace('http', 'ws')}/ws`);
  s2.on('open', () => s2.send(JSON.stringify({ t: 'auth', token: 'x', role: 'ui', v: 999 })));
  assert.equal(await new Promise((ok) => s2.on('close', (c) => ok(c))), 4010);
});

test('addresses: private ranges, forwarded requests, one IPv6 network counts once', () => {
  for (const ip of ['127.0.0.1', '::ffff:192.168.1.5', '10.0.0.4', '172.20.1.1', '::1', 'fe80::1', 'fd00::2']) assert.ok(isPrivate(ip), ip);
  for (const ip of ['8.8.8.8', '172.32.0.1', '100.64.0.9', '2606:4700::1', '', undefined]) assert.ok(!isPrivate(ip), String(ip));
  const req = (remoteAddress: string, headers = {}) => ({ headers, socket: { remoteAddress } }) as never;
  assert.equal(isOutside(req('192.168.1.5'), false), false);
  assert.equal(isOutside(req('127.0.0.1', { 'x-forwarded-for': '192.168.1.5' }), false), true);
  assert.equal(isOutside(req('8.8.8.8'), false), true);
  assert.equal(limitKey('2001:db8:0:1::5'), limitKey('2001:db8:0:1:ffff:1:2:3'));
  assert.notEqual(limitKey('2001:db8:0:1::5'), limitKey('2001:db8:0:2::5'));
  assert.equal(limitKey('::ffff:1.2.3.4'), '1.2.3.4');
  // The tunnel appends the real address last; whatever the visitor claimed stands before it.
  assert.equal(upgradeAddress(req('127.0.0.1', { 'x-forwarded-for': '1.1.1.1, 9.9.9.9' }), false), '9.9.9.9');
  assert.equal(upgradeAddress(req('192.168.1.5', { 'x-forwarded-for': '1.1.1.1' }), false), '192.168.1.5');
});

test('a home server reached through a tunnel', async (t) => {
  const home = await start({ ...loadConfig({ PORT: '0', TUNNEL_PORT: '0' }), tunnelPort: 0, dataDir: ':memory:', ipLimitScale: 100 });
  const made: LRemoteClient[] = [];
  t.after(async () => {
    for (const c of made) c.disconnect();
    await home.close();
  });
  const outside = `http://127.0.0.1:${home.tunnelPort}`;
  const reg = (serverUrl: string, extra = {}) => ({ serverUrl, email: mail('home'), password: PASS, name: 'Home PC', platform: 'windows' as const, canHost: true, ...extra });
  const fresh = (store = new MemoryStore()) => {
    const c = new LRemoteClient({ store });
    made.push(c);
    return Object.assign(c, { store });
  };

  await assert.rejects(fresh().register(reg(outside)), code('signup_closed'), 'a stranger cannot claim a new server');
  const pc = fresh();
  await pc.register(reg(home.url));

  // Same answer whether the password is right, wrong, or the account does not exist, however often it is tried.
  for (let i = 0; i < 15; i++) await assert.rejects(fresh().login(reg(outside, { password: `guess number ${i}` })), code('pairing_closed'));
  await assert.rejects(fresh().login(reg(outside)), code('pairing_closed'));
  await assert.rejects(fresh().login(reg(outside, { email: mail('nobody') })), code('pairing_closed'));
  // The guesses above did not lock out the local network.
  const tablet = fresh();
  await tablet.login(reg(home.url, { name: 'Tablet', platform: 'ios' }));
  await pc.approve((await pc.devices()).find((d) => d.status === 'pending')!);

  // An approved device away from home keeps working and can sign in again with its own key.
  await tablet.setServer(outside, 'main');
  await tablet.restore();
  tablet.connect();
  await until(() => tablet.link === 'online', 'online through the tunnel');

  // Opening the door lets in exactly one new device, which still waits for approval.
  assert.ok((await tablet.allowNewDevice()).getTime() > Date.now() + 9 * 60_000);
  await assert.rejects(fresh().login(reg(outside, { password: 'still a wrong one' })), code('bad_credentials'));
  assert.equal((await fresh().login(reg(outside, { name: 'Phone', platform: 'ios' }))).device.status, 'pending');
  await assert.rejects(fresh().login(reg(outside, { name: 'Another', platform: 'ios' })), code('pairing_closed'));
  assert.ok((await pc.history()).some((h) => h.kind === 'pairing.opened'));
});

test('a pending device cannot open the door for others', async () => {
  await make().register(p(mail('door')));
  const b = make();
  await b.login(p(mail('door'), { name: 'Phone', platform: 'ios' }));
  await assert.rejects(b.allowNewDevice(), code('device_pending'));
});

test('texts signed under the new name are accepted as well as the old one', async () => {
  const post = async (path: string, body: unknown, token?: string) => {
    const r = await fetch(`${server.url}/api/v1${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
    return { status: r.status, body: r.status === 204 ? null : await r.json() as Record<string, any> };
  };
  const email = mail('names');
  const nonce = async () => (await post('/auth/nonce', {})).body!['nonce'] as string;
  const device = (publicKey: string) => ({ name: 'M', platform: 'mac', canHost: true, publicKey });
  const [first, second] = [await generateDeviceKey(), await generateDeviceKey()];
  let n = await nonce();
  const a = await post('/auth/register', { email, password: PASS, signupCode: 'invite-me', nonce: n, device: device(first.publicKey), signature: await sign(first.privateKey, loginMessage(n, email, 'lremote')) });
  assert.equal(a.status, 201);
  n = await nonce();
  const b = await post('/auth/login', { email, password: PASS, nonce: n, device: device(second.publicKey), signature: await sign(second.privateKey, loginMessage(n, email, 'noidesk')) });
  const { accountId, device: me } = b.body!['me'];
  n = await nonce();
  assert.equal((await post('/auth/token', { deviceId: me.id, nonce: n, signature: await sign(second.privateKey, tokenMessage(n, me.id, 'lremote')) })).status, 201);
  const forged = await sign(second.privateKey, approvalMessage(accountId, me.id, second.publicKey, 'lremote'));
  assert.equal((await post(`/devices/${me.id}/approve`, { signature: forged }, a.body!['token'])).status, 400);
  const good = await sign(first.privateKey, approvalMessage(accountId, me.id, second.publicKey, 'lremote'));
  assert.equal((await post(`/devices/${me.id}/approve`, { signature: good }, a.body!['token'])).status, 204);
});
