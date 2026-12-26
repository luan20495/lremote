import { WebSocket as WsClient } from 'ws';
import { ApiError, MemoryStore, PROTOCOL_VERSION, LRemoteClient, approvalMessage, enroller, generateDeviceKey, loginMessage, newSalt, prover, seal, sign, stretch, tokenMessage, type ServerMessage } from '@lremote/core';
import assert from 'node:assert/strict';
import { argon2id } from 'hash-wasm';
import { generateKeyPairSync, randomBytes, randomUUID, sign as rsaSign } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { connect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { lanAddresses, start, type Running } from '../app.js';
import { accessState, loadConfig } from '../config.js';
import { openDb } from '../db.js';
import { isOutside, isPrivate, limitKey, upgradeAddress } from '../origin.js';
import { codeAt, stepAt } from '../second.js';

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
  await a.approve((await a.devices()).find((d) => d.status === 'pending')!, PASS);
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
  await assert.rejects(b.revoke(me.device.id, PASS), code('device_pending'));

  const list = await a.devices();
  const pending = list.find((d) => d.status === 'pending')!;
  assert.equal(pending.canHost, false, 'an iPad cannot claim to be controllable');
  assert.equal(await a.trusts(pending.id, list), false);
  await a.approve(pending, PASS);
  await b.reloadMe();
  const after = await a.devices();
  assert.equal(await a.trusts(pending.id, after), true);
  assert.equal(await b.trusts(me.device.id, await b.devices()), true);

  await a.revoke(pending.id, PASS);
  await assert.rejects(b.devices(), code('revoked'));
  assert.equal(b.identity, null, 'the key on a revoked machine must be erased');
  assert.ok((await a.history()).some((h) => h.kind === 'device.revoked'));
});

test('a revoked device says so also when its key cannot be erased', async () => {
  const { a, b } = await pair('stuck-key');
  let told = 0;
  b.on('signedOut', () => told++);
  b.store.clear = () => Promise.reject(new Error('the store is broken'));
  await a.revoke(b.identity!.deviceId, PASS);
  await assert.rejects(b.devices(), code('revoked'));
  assert.equal(b.identity, null);
  // The key is still in the store. The next start is told the same.
  await assert.rejects(b.restore(), code('revoked'));
  assert.equal(told, 2);
});

test('signing out fails out loud when neither the server hears of it nor the key can be erased', async () => {
  const { a, b } = await pair('sign-out');
  let told = 0;
  b.on('signedOut', () => told++);
  const { serverUrl } = b.identity!;
  b.store.clear = () => Promise.reject(new Error('the store is broken'));
  b.identity!.serverUrl = 'http://localhost:1';
  await assert.rejects(b.signOut(), /the store is broken/);
  assert.ok(b.identity, 'still signed in, and says so');
  assert.equal(told, 0);
  // The server hears of it: the key is worth nothing then, erased or not.
  b.identity!.serverUrl = serverUrl;
  await b.signOut();
  assert.equal(b.identity, null);
  assert.equal(told, 1);
  assert.equal((await a.devices()).filter((d) => d.status === 'approved').length, 1);
  // Without the server it is enough that the key is gone.
  const c = make('ui');
  await c.login(p(mail('sign-out'), { name: 'Tablet', platform: 'ios' }));
  c.identity!.serverUrl = 'http://localhost:1';
  await c.signOut();
  assert.equal(await c.store.load(), null);
});

test('an account whose recovery codes did not arrive is still there, with this device in it', async () => {
  let cut = true;
  const store = new MemoryStore();
  const c = new LRemoteClient({ store, fetch: async (u, o) => { if (cut && /\/(recovery-codes|devices)$/.test(String(u))) throw new TypeError('offline'); return fetch(u, o); } });
  clients.push(c);
  const { me, recoveryCodes } = await c.register(p(mail('no-codes')));
  assert.deepEqual([me.device.status, recoveryCodes], ['approved', []]);
  assert.ok(await store.load());
  cut = false;
  assert.equal((await c.renewRecoveryCodes(PASS)).length, 8);
  assert.ok(await c.trusts(me.device.id, await c.devices()), 'what could not be pinned then is pinned now');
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
  await assert.rejects(a.approve(pending, PASS), code('not_pending'));
  await assert.rejects(a.revoke(y.identity!.deviceId, PASS), code('not_found'));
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
  await assert.rejects(a.approve(pending, PASS), code('bad_signature'));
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
  await b.approve((await b.devices()).find((d) => d.status === 'pending')!, PASS);
  await c.reloadMe();
  assert.equal(await a.trusts(c.identity!.deviceId, await a.devices()), true);
  await a.revoke(b.identity!.deviceId, PASS, 'too');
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
  await a.approve((await a.devices()).find((d) => d.status === 'pending')!, PASS);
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

  await a.revoke(b.identity!.deviceId, PASS);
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
    if (how === 'approve') await a.approve(await find(), PASS);
    else await h.recover(recoveryCodes[0]!);
    assert.equal((await find()).hosting, true, how);
  }
  // A browser asking for the host role never gets it.
  const w = make('host');
  await w.login(p(mail('promote'), { name: 'web', platform: 'web' }));
  w.connect();
  await until(() => w.link === 'online', 'online');
  await a.approve((await a.devices()).find((d) => d.id === w.identity!.deviceId)!, PASS);
  assert.equal((await a.devices()).find((d) => d.id === w.identity!.deviceId)!.hosting, false);
});

test('link lost mid-session: reconnecting brings back the session and missed messages, and no other machine can steal it', async () => {
  const a = make('host');
  await a.register(p(mail('resume')));
  const b = make();
  await b.login(p(mail('resume'), { name: 'b', platform: 'web' }));
  await a.approve((await a.devices()).find((d) => d.status === 'pending')!, PASS);
  const c = make();
  await c.login(p(mail('resume'), { name: 'c', platform: 'web' }));
  await a.approve((await a.devices()).find((d) => d.status === 'pending')!, PASS);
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

/** Cloudflare's API as far as we use it. */
async function fakeCloudflare() {
  const { createServer } = await import('node:http');
  const state = { calls: 0, broken: false, busy: false, url: '', ended: [] as string[], name: 'u', hold: null as Promise<void> | null };
  const api = createServer((q, r) => {
    if (q.url!.endsWith('/revoke')) {
      if (state.busy) return void r.writeHead(503).end();
      state.ended.push(q.url!);
      return void r.writeHead(q.headers.authorization === 'Bearer bi-mat' ? 204 : 401).end();
    }
    state.calls++;
    let body = '';
    q.on('data', (d) => (body += d)).on('end', async () => {
      await state.hold;
      const ok = !state.broken && q.url === '/v1/turn/keys/keykeykey/credentials/generate-ice-servers' && q.headers.authorization === 'Bearer bi-mat' && JSON.parse(body).ttl === 43200;
      r.writeHead(ok ? 201 : 500, { 'content-type': 'application/json' });
      r.end(JSON.stringify(ok ? { iceServers: [{ urls: ['stun:stun.cloudflare.com:3478'] }, { urls: ['turn:turn.cloudflare.com:3478?transport=udp', 'javascript:x'], username: state.name, credential: 'c' }] } : {}));
    });
  });
  await new Promise<void>((done) => api.listen(0, '127.0.0.1', done));
  state.url = `http://127.0.0.1:${(api.address() as any).port}`;
  return Object.assign(state, { close: () => api.close() });
}
const CF = { CF_TURN_KEY_ID: 'keykeykey', CF_TURN_API_TOKEN: 'bi-mat' };

/** Two approved devices on their own server, linked, with a session open between them. */
async function session(url: string, name: string) {
  const host = make('host');
  await host.register({ ...p(mail(name)), serverUrl: url });
  const viewer = make();
  await viewer.login({ ...p(mail(name), { name: 'v', platform: 'web' }), serverUrl: url });
  await host.approve((await host.devices()).find((d) => d.status === 'pending')!, PASS);
  const [toHost, toViewer]: [ServerMessage[], ServerMessage[]] = [[], []];
  host.on('message', (m) => toHost.push(m));
  viewer.on('message', (m) => toViewer.push(m));
  host.connect();
  viewer.connect();
  await until(() => host.link === 'online' && viewer.link === 'online', 'online');
  const open = async () => {
    const id = randomUUID();
    host.keep(id, true);
    viewer.keep(id, true);
    viewer.send({ t: 'session.open', sessionId: id, hostId: host.identity!.deviceId });
    await until(() => toHost.some((m) => m.t === 'session.incoming' && m.sessionId === id), 'session open');
    return id;
  };
  const signal = async (from: 'host' | 'viewer', sessionId: string, body: string) => {
    (from === 'host' ? host : viewer).send({ t: 'signal', sessionId, body, sig: 's' });
    await until(() => (from === 'host' ? toViewer : toHost).some((m) => m.t === 'signal' && m.body === body), `signal ${body}`);
  };
  const ended = (m: ServerMessage[], id: string) => m.flatMap((x) => (x.t === 'session.ended' && x.sessionId === id ? [x.reason] : []));
  return { host, viewer, toHost, toViewer, open, signal, ended };
}

test('Cloudflare TURN: only for sessions that count their traffic, cached, and an API failure does not block sessions', async () => {
  const api = await fakeCloudflare();
  const base = { ...loadConfig({ PORT: '0', ...CF }), dataDir: ':memory:', cloudflareUrl: api.url, signupCode: 'invite-me', turnKeepMs: 1000, turnRetryMs: 200 };
  const s1 = await start(base);
  const { host, viewer, open } = await session(s1.url, 'cf');
  assert.deepEqual((await viewer.ice()).iceServers, [], 'no session, nothing to count');
  await open();
  const want = [{ urls: ['stun:stun.cloudflare.com:3478'] }, { urls: ['turn:turn.cloudflare.com:3478?transport=udp'], username: 'u', credential: 'c' }];
  assert.deepEqual(await viewer.ice(), { iceServers: want, relayLeft: 900e9 });
  assert.deepEqual((await host.ice()).iceServers, want);
  assert.equal(api.calls, 2);
  await viewer.ice();
  assert.equal(api.calls, 2, 'cached, by device');
  // An hour later there are new ones, and one more set is on its way when the device is taken out: all of them end.
  await new Promise((r) => setTimeout(r, 1100));
  api.name = 'later';
  await viewer.ice();
  await new Promise((r) => setTimeout(r, 1100));
  api.name = 'last';
  let go = () => {};
  api.hold = new Promise((ok) => (go = ok));
  const waiting = viewer.ice().catch(() => null);
  await until(() => api.calls === 4, 'on its way');
  api.busy = true;
  await host.revoke(viewer.identity!.deviceId, PASS);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(api.ended.length, 0);
  api.busy = false;
  await until(() => api.ended.length === 2, 'the credentials of a removed device end at Cloudflare');
  go();
  const late = await waiting;
  assert.ok(!late || late.iceServers.length === 0);
  await until(() => api.ended.length === 3, 'the late one too');
  assert.deepEqual(api.ended.map((x) => x.split('/').at(-2)).sort(), ['last', 'later', 'u']);
  api.hold = null;
  await s1.close();
  api.broken = true;
  const s2 = await start(base);
  const other = await session(s2.url, 'cf');
  await other.open();
  assert.deepEqual((await other.viewer.ice()).iceServers, []);
  await s2.close();
  api.close();
});

test('a host that does not count its traffic gets no Cloudflare TURN', async () => {
  const api = await fakeCloudflare();
  const s = await start({ ...loadConfig({ PORT: '0', ...CF }), dataDir: ':memory:', cloudflareUrl: api.url, signupCode: 'invite-me' });
  const x = await session(s.url, 'old-host');
  x.host.disconnect();
  // An older app signs in to the message link without saying that it counts.
  const { token } = (x.host as unknown as { token: { value: string } }).token ? { token: (x.host as unknown as { token: { value: string } }).token.value } : { token: '' };
  const ws = new WebSocket(`${s.url.replace('http', 'ws')}/ws`);
  let incoming = false;
  ws.onmessage = (e) => (incoming ||= String(e.data).includes('session.incoming'));
  ws.onopen = () => ws.send(JSON.stringify({ t: 'auth', token, role: 'host', v: 1 }));
  await until(async () => (await x.viewer.devices()).some((d) => d.hosting), 'old host online');
  x.viewer.send({ t: 'session.open', sessionId: randomUUID(), hostId: x.host.identity!.deviceId });
  await until(() => incoming, 'session open');
  assert.deepEqual((await x.viewer.ice()).iceServers, []);
  assert.equal(api.calls, 0);
  ws.close();
  await s.close();
  api.close();
});

test('traffic through Cloudflare stops at the limit, also after a restart, and direct sessions go on', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'relay-'));
  const api = await fakeCloudflare();
  const base = { ...loadConfig({ PORT: '0', ...CF, RELAY_LIMIT_GB: '0,001' }), dataDir, cloudflareUrl: api.url };
  assert.equal(base.relayLimit, 1e6);
  let s = await start(base);
  const x = await session(s.url, 'cap').catch(async (e) => { await s.close(); throw e; });
  const relayed = await x.open();
  const direct = await x.open();
  x.host.send({ t: 'relay', sessionId: relayed, bytes: 600_000 });
  await until(() => x.toHost.some((m) => m.t === 'relay.left' && m.bytes === 400_000), 'what is left');
  assert.deepEqual(await x.viewer.relayUsage(), { used: 600_000, limit: 1e6, days: 31 });
  // Only the controlled machine counts; anyone else, and nonsense, changes nothing.
  x.viewer.send({ t: 'relay', sessionId: relayed, bytes: 1e6 });
  for (const bytes of [-5, 1.5, 'x']) x.host.send({ t: 'relay', sessionId: relayed, bytes: bytes as number });
  await x.signal('host', relayed, 'after nonsense');
  await x.signal('viewer', relayed, 'after nonsense too');
  assert.equal((await x.viewer.relayUsage())!.used, 600_000);

  const port = s.port;
  await s.close();
  s = await start({ ...base, port });
  await until(() => x.host.link === 'online' && x.viewer.link === 'online', 'online after the restart');
  assert.equal((await x.viewer.relayUsage())!.used, 600_000, 'the count survives a restart');
  await x.signal('viewer', relayed, 'still there');
  x.host.send({ t: 'relay', sessionId: relayed, bytes: 500_000 });
  await until(() => x.ended(x.toViewer, relayed).includes('relay-limit') && x.ended(x.toHost, relayed).includes('relay-limit'), 'both are told');
  await x.signal('viewer', direct, 'direct goes on');
  assert.deepEqual(x.ended(x.toViewer, direct), []);
  assert.deepEqual(await x.viewer.ice(), { iceServers: [], relayLeft: 0 });
  await s.close();
  api.close();
  rmSync(dataDir, { recursive: true });
  assert.throws(() => loadConfig({ RELAY_LIMIT_GB: 'many' }), /RELAY_LIMIT_GB/);
});

test('a session outlives a long loss of the message link and a restart of the server, but not a revoked device', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'grace-'));
  const base = { ...loadConfig({ PORT: '0' }), dataDir, sessionGraceMs: 100 };
  let s = await start(base);
  const x = await session(s.url, 'grace');
  for (const side of ['viewer', 'host'] as const) {
    const id = await x.open();
    x[side].disconnect();
    const other = side === 'viewer' ? x.toHost : x.toViewer;
    await until(() => x.ended(other, id).includes('disconnected'), `${side} counted as gone`);
    x[side].connect();
    await until(() => x[side].link === 'online', 'back');
    await x.signal(side, id, `${side} is back`);
    await x.signal(side === 'viewer' ? 'host' : 'viewer', id, `answer to ${side}`);
    // Someone hangs up: that is final, whoever asks for the session later.
    x.viewer.send({ t: 'session.end', sessionId: id, reason: 'viewer-ended' });
    await until(() => x.ended(x.toHost, id).includes('viewer-ended'), 'hung up');
    x.host.send({ t: 'session.resume', sessionId: id });
    await until(() => x.ended(x.toHost, id).at(-1) === 'disconnected' && x.ended(x.toHost, id).length >= 2, 'not taken up again');
    x.host.keep(id, false);
    x.viewer.keep(id, false);
  }
  const id = await x.open();
  const port = s.port;
  await s.close();
  await until(() => x.host.link !== 'online' && x.viewer.link !== 'online', 'both have noticed');
  s = await start({ ...base, port });
  await until(() => x.host.link === 'online' && x.viewer.link === 'online', 'online after the restart');
  await x.signal('viewer', id, 'after the restart');
  await x.signal('host', id, 'after the restart too');

  // Revoked while off the message link: the other side hears it at once, and the session cannot come back.
  x.viewer.disconnect();
  await until(async () => !(await x.host.devices()).find((d) => d.id === x.viewer.identity!.deviceId)!.online, 'viewer off the link');
  await x.host.revoke(x.viewer.identity!.deviceId, PASS);
  await until(() => x.ended(x.toHost, id).includes('revoked') || x.ended(x.toHost, id).includes('disconnected'), 'host told');
  x.host.send({ t: 'session.resume', sessionId: id });
  const before = x.ended(x.toHost, id).length;
  await until(() => x.ended(x.toHost, id).length > before, 'stays ended');
  await s.close();
  rmSync(dataDir, { recursive: true });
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
  await h.approve((await h.devices()).find((d) => d.status === 'pending')!, PASS);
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
  await h.revoke(web.identity!.deviceId, PASS);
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

  // The right password brings a new device as far as the waiting list, from anywhere and at any time. Nothing more without approval.
  const phone = fresh();
  assert.equal((await phone.login(reg(outside, { name: 'Phone', platform: 'ios' }))).device.status, 'pending');
  await assert.rejects(phone.devices(), code('device_pending'));
  await pc.approve((await pc.devices()).find((d) => d.status === 'pending')!, PASS);
  assert.equal((await phone.reloadMe()).device.status, 'approved');

  // A stranger gets the same answers for an account that does not exist, and is stopped after ten tries.
  for (const email of [mail('home'), mail('nobody')]) {
    for (let i = 0; i < 10; i++) await assert.rejects(fresh().login(reg(outside, { email, password: `guess number ${i}` })), code('bad_credentials'));
    await assert.rejects(fresh().login(reg(outside, { email })), code('rate_limited'));
  }
  // The guesses above did not lock out the local network.
  const tablet = fresh();
  await tablet.login(reg(home.url, { name: 'Tablet', platform: 'ios' }));
  await pc.approve((await pc.devices()).find((d) => d.status === 'pending')!, PASS);

  // An approved device away from home keeps working and can sign in again with its own key.
  await tablet.setServer(outside, 'main');
  await tablet.restore();
  tablet.connect();
  await until(() => tablet.link === 'online', 'online through the tunnel');

  // Many addresses together: the account closes to strangers for the day, whether it exists or not.
  let address = 0;
  const from = (ip: string) => { const c = new LRemoteClient({ store: new MemoryStore(), fetch: (u, o) => fetch(u, { ...o, headers: { ...(o?.headers as Record<string, string>), 'x-forwarded-for': ip } }) }); made.push(c); return c; };
  for (const email of [mail('home'), mail('nobody')]) {
    await until(async () => {
      const tries = await Promise.allSettled(Array.from({ length: 9 }, () => from(`203.0.113.${++address % 250}`)).flatMap((c) => [c.login(reg(outside, { email, password: 'a wrong one' }))]));
      return tries.some((t) => t.status === 'rejected' && code('pairing_closed')(t.reason));
    }, 'closed to strangers');
    await assert.rejects(from('198.51.100.7').login(reg(outside, { email })), code('pairing_closed'), 'even with the right password');
  }
  // Nobody the owner knows is locked out: the local network, and a known device away from home, still sign in.
  assert.equal((await fresh().login(reg(home.url, { name: 'Laptop' }))).device.status, 'pending');
  // An approved device can let one new device in.
  assert.ok((await tablet.allowNewDevice(PASS)).getTime() > Date.now() + 9 * 60_000);
  assert.equal((await from('198.51.100.8').login(reg(outside, { name: 'Watch', platform: 'ios' }))).device.status, 'pending');
  await assert.rejects(from('198.51.100.9').login(reg(outside, { name: 'Another', platform: 'ios' })), code('pairing_closed'));
  // Changing the password throws out whoever is still waiting.
  await pc.changePassword(PASS, 'another long password 2026');
  assert.equal((await pc.devices()).filter((d) => d.status === 'pending').length, 0);
  assert.ok((await pc.history()).some((h) => h.kind === 'pairing.opened'));
});

test('guessing from the local network has a daily limit too, and known devices do not feel it', async () => {
  const s = await start(settings({ localTries: 4 }));
  const reg = (extra = {}) => ({ ...p(mail('local'), extra), serverUrl: s.url });
  const pc = make();
  await pc.register(reg());
  for (let i = 0; i < 3; i++) await assert.rejects(make().login(reg({ password: `guess number ${i}` })), code('bad_credentials'));
  // A right password starts the count again, so the owner's typing mistakes do not add up.
  await make().login(reg({ name: 'Phone', platform: 'ios' }));
  for (let i = 0; i < 4; i++) await assert.rejects(make().login(reg({ password: `guess number ${i}` })), code('bad_credentials'));
  await assert.rejects(make().login(reg()), code('pairing_closed'), 'even with the right password');
  assert.equal((await pc.restore())!.device.status, 'approved');
  await pc.allowNewDevice(PASS);
  assert.equal((await make().login(reg({ name: 'Tablet', platform: 'ios' }))).device.status, 'pending');
  await s.close();
});

test('a pending device cannot open the door for others', async () => {
  await make().register(p(mail('door')));
  const b = make();
  await b.login(p(mail('door'), { name: 'Phone', platform: 'ios' }));
  await assert.rejects(b.allowNewDevice(PASS), code('device_pending'));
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
  assert.equal((await post(`/devices/${me.id}/approve`, { signature: forged, password: PASS }, a.body!['token'])).status, 400);
  const good = await sign(first.privateKey, approvalMessage(accountId, me.id, second.publicKey, 'lremote'));
  assert.equal((await post(`/devices/${me.id}/approve`, { signature: good, password: PASS }, a.body!['token'])).status, 200);
});

test('a stranger cannot stop the server with a broken address, or fill its memory before signing in', async () => {
  // Such a request once raised an error that nobody caught, which ended the whole server (up to 0.1.9).
  const faults: unknown[] = [];
  const caught = (e: unknown) => faults.push(e);
  process.prependListener('uncaughtException', caught);
  const ask = (path: string) => new Promise<string>((ok, no) => {
    const c = connect(server.port, '127.0.0.1', () => c.write(`GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`));
    c.once('data', (d) => (c.destroy(), ok(String(d).split('\r\n')[0]!)));
    c.once('error', no);
    c.setTimeout(3000, () => (c.destroy(), no(new Error(`no answer to ${path}`))));
  });
  for (const path of ['//', 'http://[', '/\\\\', '//ws', '/ws/../..']) assert.match(await ask(path), /403/, path);
  assert.match(await ask('/ws?x=%'), /101/);
  const code = (send: (ws: WebSocket) => void) => new Promise<number>((ok) => {
    const ws = new WebSocket(`${server.url.replace('http', 'ws')}/ws`);
    ws.onopen = () => send(ws);
    ws.onclose = (e) => ok(e.code);
  });
  const t = Date.now();
  await code((ws) => ws.send(JSON.stringify({ t: 'auth', token: 'x'.repeat(100_000) })));
  await code((ws) => { for (let i = 0; i < 300; i++) ws.send('{"t":"ping"}'); });
  assert.ok(Date.now() - t < 5000, 'both are cut off at once');
  process.off('uncaughtException', caught);
  assert.deepEqual(faults, []);
});

// --- What strangers and stolen devices must not be able to do ---

const settings = (extra = {}) => ({ ...loadConfig({ PORT: '0' }), dataDir: ':memory:', signupCode: 'invite-me', ...extra });
/** A client that the server takes for one on the internet, at this address. */
const fromOutside = (address: string, store = new MemoryStore()) => {
  const c = new LRemoteClient({ store, fetch: (u, o) => fetch(u, { ...o, headers: { ...(o?.headers as Record<string, string>), 'x-forwarded-for': address, 'cf-ipcountry': 'VN' } }) });
  clients.push(c);
  return c;
};

test('many sign-ins at once hold up neither the server nor the devices it knows', async () => {
  const s = await start(settings({ ipLimitScale: 1 }));
  const at = (email: string, extra = {}) => ({ ...p(email, extra), serverUrl: s.url });
  const owner = make();
  await owner.register(at(mail('flood')));
  // The slow part of the new way runs on the stranger's own machine. Apps from before 0.1.19 leave it to the server.
  const { start: half } = await prover(await stretch('a wrong password', newSalt()));
  const strangers = (n: number, net: string, who: (i: number) => string) => Promise.all(Array.from({ length: n }, async (_x, i) => {
    const email = who(i);
    const key = await generateDeviceKey();
    const post = async (path: string, body: object) => (await fetch(`${s.url}/api/v1${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `${net}:${i.toString(16)}::1` }, body: JSON.stringify(body) })).json() as Promise<Record<string, string>>;
    const { nonce } = await post('/auth/nonce', {});
    const signed = { email, nonce, signature: await sign(key.privateKey, loginMessage(nonce!, email)), device: { name: 'x', platform: 'ios', canHost: false, publicKey: key.publicKey } };
    const r = i % 2 ? await post('/auth/login', { ...signed, password: `guess number ${i}` }) : await post('/auth/proof', { ...signed, start: half });
    return r['code'] ?? (r['answer'] ? 'answer' : 'in');
  }));
  const flood = strangers(300, '2001:db8', (i) => `nobody${i}@example.test`);
  await new Promise((r) => setTimeout(r, 150));
  let slowest = 0;
  for (let i = 0; i < 10; i++) {
    const t = performance.now();
    await fetch(`${s.url}/api/v1/health`);
    slowest = Math.max(slowest, performance.now() - t);
  }
  // Before 0.1.18 it took ten seconds. The strangers of this test use the same processor, so a busy machine needs some room.
  assert.ok(slowest < 2500, `an answer took ${Math.round(slowest)} ms`);
  const t = performance.now();
  await make().login(at(mail('flood'), { name: 'Laptop' }));
  assert.ok(performance.now() - t < 3000, 'a device on the local network does not wait behind them');
  const codes = await flood;
  assert.ok(codes.includes('busy') || codes.includes('rate_limited'), codes.join());
  assert.ok(!codes.includes('in'));

  // While an approved device lets a new one in, strangers who try the same email still wait behind everyone.
  await owner.allowNewDevice(PASS);
  const door = strangers(100, '2001:db9', () => mail('flood'));
  await new Promise((r) => setTimeout(r, 300));
  const u = performance.now();
  await owner.renewRecoveryCodes(PASS);
  assert.ok(performance.now() - u < 1500, 'the owner does not wait for them');
  assert.ok(!(await door).includes('in'));
  await s.close();
});

test('silent connections from one address leave room for everyone else, and do not stay', async () => {
  const s = await start(settings({ ipLimitScale: 1 }));
  const port = Number(new URL(s.url).port);
  const dial = (address: string) => new Promise<{ status: string; socket: Socket }>((done) => {
    const socket = connect(port, '127.0.0.1', () => socket.write(`GET /ws HTTP/1.1\r\nHost: localhost:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nX-Forwarded-For: ${address}\r\n\r\n`));
    socket.on('error', () => undefined);
    socket.once('data', (d) => done({ status: String(d).split(' ')[1]!, socket }));
  });
  const many = await Promise.all(Array.from({ length: 200 }, () => dial('203.0.113.9')));
  assert.equal(many.filter((x) => x.status === '101').length, 6);
  const customer = await Promise.all(Array.from({ length: 50 }, (_x, i) => dial(`2001:db8:1:${i.toString(16)}::1`)));
  assert.equal(customer.filter((x) => x.status === '101').length, 12, 'one network');
  const crowd = await Promise.all(Array.from({ length: 200 }, (_x, i) => dial(`198.51.100.${i}`)));
  assert.equal(crowd.filter((x) => x.status === '101').length, 132, '150 in all from the internet');
  // The local network keeps its places.
  const { a } = await (async () => {
    const a = make();
    await a.register({ ...p(mail('room')), serverUrl: s.url });
    a.connect();
    await until(() => a.link === 'online', 'a device at home gets through');
    return { a };
  })();
  const gone = many.find((x) => x.status === '101')!.socket;
  await new Promise<void>((done) => gone.once('close', () => done()));
  assert.equal((await dial('203.0.113.9')).status, '101', 'the places are free again after ten seconds');
  for (const x of [...many, ...crowd]) x.socket.destroy();
  a.disconnect();
  await s.close();
});

test('taking out a device names what came in through it, wants the password, and its approvals count for nothing afterwards', async () => {
  const { a: pc, b: phone } = await pair('stolen');
  const evil = make();
  await evil.login(p(mail('stolen'), { name: 'Evil', platform: 'web' }));
  await phone.approve((await phone.devices()).find((d) => d.status === 'pending')!, PASS);
  const { deviceId, privateKey } = phone.identity!;
  await assert.rejects(phone.approve((await phone.devices())[0]!, 'a wrong password'), code('bad_credentials'));
  await assert.rejects(phone.revoke(pc.identity!.deviceId, 'a wrong password'), code('bad_credentials'));
  await assert.rejects(pc.revoke(deviceId, PASS, []), (e) => e instanceof ApiError && e.code === 'also_let_in' && e.message.includes('Evil'));
  // An app from before 0.1.18.
  await assert.rejects((pc as unknown as { call(m: string, path: string): Promise<void> }).call('DELETE', `/devices/${deviceId}`), code('password_needed'));
  await pc.revoke(deviceId, PASS);
  assert.deepEqual((await pc.devices()).map((d) => [d.name, d.status]), [['Machine A', 'approved'], ['Phone', 'revoked'], ['Evil', 'revoked']]);

  // A server that was taken over shows one more device with a signature the phone made earlier.
  const late = await generateDeviceKey();
  const list = await pc.devices();
  const id = randomUUID();
  const signature = await sign(privateKey, approvalMessage(pc.identity!.accountId, id, late.publicKey));
  const forged = { ...list[0]!, id, publicKey: late.publicKey, approvedBy: deviceId, approvalSig: signature, name: 'Late' };
  assert.equal(await pc.trusts(id, [...list, forged]), false);

  // The same trick in the very answer that tells of the revocation: it is not taken for a device that was kept.
  const [a, b] = [make(), make()];
  await a.register(p(mail('moment')));
  await b.login(p(mail('moment'), { name: 'Phone', platform: 'ios' }));
  await a.approve((await a.devices()).find((d) => d.status === 'pending')!, PASS);
  await a.devices();
  const stolen = b.identity!;
  await a.revoke(stolen.deviceId, PASS);
  const raw = a as unknown as { call(m: string, path: string): Promise<unknown> };
  const call = raw.call.bind(a);
  const sig = await sign(stolen.privateKey, approvalMessage(a.identity!.accountId, id, late.publicKey));
  raw.call = async (m, path) => (path === '/devices' ? [...(await call(m, path)) as object[], { ...forged, approvedBy: stolen.deviceId, approvalSig: sig }] : call(m, path));
  const told = await a.devices();
  assert.equal(told.length, 3);
  assert.equal(await a.trusts(id, told), false);
});

test('devices that the owner keeps stay trusted when the one that let them in is taken out, also for machines that were asleep', async () => {
  const { a: pc, b: phone } = await pair('kept');
  const tablet = make();
  await tablet.login(p(mail('kept'), { name: 'Tablet', platform: 'ios' }));
  await phone.approve((await phone.devices()).find((d) => d.status === 'pending')!, PASS);
  const laptop = make();
  await laptop.login(p(mail('kept'), { name: 'Laptop' }));
  await tablet.reloadMe();
  await tablet.approve((await tablet.devices()).find((d) => d.status === 'pending')!, PASS);
  await laptop.reloadMe();
  await pc.devices();
  await pc.revoke(phone.identity!.deviceId, PASS, [tablet.identity!.deviceId, laptop.identity!.deviceId]);
  for (const c of [pc, tablet, laptop]) {
    const list = await c.devices();
    for (const d of list) assert.equal(await c.trusts(d.id, list), d.name !== 'Phone', `${c.me!.device.name} and ${d.name}`);
  }
  // The first machine of the account can go as well.
  await laptop.revoke(pc.identity!.deviceId, PASS, [tablet.identity!.deviceId, laptop.identity!.deviceId]);
  for (const c of [tablet, laptop]) {
    const list = await c.devices();
    for (const d of list) assert.equal(await c.trusts(d.id, list), d.status === 'approved', `${c.me!.device.name} and ${d.name}`);
  }
  // Only a machine from before 0.1.18 asks whether the kept ones are the owner's, not one that has just joined.
  const later = make();
  await later.login(p(mail('kept'), { name: 'Later' }));
  await laptop.approve((await laptop.devices()).find((d) => d.status === 'pending')!, PASS);
  await later.reloadMe();
  assert.deepEqual(later.toReview(await later.devices()), []);
  assert.ok((await later.devices()).filter((d) => d.status === 'approved').length === 3);
  const old = later.identity!;
  for (const k of ['strict', 'seen'] as const) delete old[k];
  old.revoked = [];
  old.anchors = { [pc.identity!.deviceId]: pc.identity!.publicKey, [old.deviceId]: old.publicKey };
  assert.deepEqual(later.toReview(await later.devices()).map((d) => d.name), ['Tablet'], 'the laptop came in through the tablet');
});

test('wrong passwords do not push anything out of the history; places are written down, and the devices hear of it', async () => {
  const s = await start(settings());
  const at = (extra = {}) => ({ ...p(mail('log')), serverUrl: s.url, ...extra });
  const owner = make();
  await owner.register(at());
  const heard: string[] = [];
  owner.on('alert', (x) => heard.push(`${x.kind} ${x.place}`));
  owner.connect();
  await until(() => owner.link === 'online', 'online');
  for (let i = 0; i < 101; i++) await fromOutside(`198.51.100.${Math.floor(i / 9)}`).login(at({ password: `guess ${i}` })).catch(() => undefined);
  const history = await owner.history();
  assert.ok(history.some((h) => h.kind === 'account.created'));
  assert.deepEqual(history.filter((h) => h.kind === 'login.failed').map((h) => [h.place, h.count]).slice(-2), [['198.51.100.1 VN', 9], ['198.51.100.0 VN', 9]]);
  assert.equal(history.filter((h) => h.kind === 'login.refused').length, 1, 'tries after the limit leave a line too');
  assert.deepEqual(heard, ['login.failed 198.51.100.0 VN', 'login.refused 198.51.100.11 VN']);
  const door = await owner.allowNewDevice(PASS);
  assert.ok(door);
  const guest = fromOutside('203.0.113.77');
  await guest.login(at({ name: 'New phone', platform: 'ios' }));
  await until(() => heard.includes('device.requested 203.0.113.77 VN'), 'told about a new device');
  await s.close();
});

test('counters outlive a restart', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'limits-'));
  let s = await start(settings({ dataDir }));
  await make().register({ ...p(mail('count')), serverUrl: s.url });
  const wrong = () => make().login({ ...p(mail('count'), { password: 'not this one' }), serverUrl: s.url });
  for (let i = 0; i < 10; i++) await assert.rejects(wrong(), code('bad_credentials'));
  await s.close();
  s = await start(settings({ dataDir }));
  await assert.rejects(wrong(), code('rate_limited'));
  await s.close();
  rmSync(dataDir, { recursive: true, force: true });
});

test('the second step: a new device needs the code too, each code counts once, and a missing code raises the alarm', async () => {
  const s = await start(settings({ codeWaitMs: 300 }));
  const at = (extra = {}) => ({ ...p(mail('second')), serverUrl: s.url, ...extra });
  const owner = make();
  const { recoveryCodes } = await owner.register(at());
  const heard: string[] = [];
  owner.on('alert', (x) => heard.push(x.kind));
  owner.connect();
  await until(() => owner.link === 'online', 'online');
  await assert.rejects(owner.offerSecondStep('a wrong password'), code('bad_credentials'));
  const { secret, uri } = await owner.offerSecondStep(PASS);
  assert.match(uri, /^otpauth:\/\/totp\/LRemote%3A.+\?secret=[A-Z2-7]{32}&issuer=LRemote$/);
  const now = () => stepAt(Date.now());
  await assert.rejects(owner.turnOnSecondStep('000000'), code('bad_code'));
  assert.equal((await owner.reloadMe()).secondStep, false, 'nothing changes until a code proves that the app has the secret');
  const first = now() - 1;
  assert.equal((await owner.turnOnSecondStep(codeAt(secret, first))).secondStep, true);

  await assert.rejects(make().login(at({ password: 'a wrong password' })), code('bad_credentials'), 'the code is not mentioned before the password is right');
  await assert.rejects(make().login(at({ name: 'Thief' })), code('code_needed'));
  await until(() => heard.includes('login.no-code'), 'told that somebody has the password');
  // Wrong passwords before it, or a made-up code with it, do not keep the alarm quiet.
  heard.length = 0;
  for (let i = 0; i < 3; i++) await assert.rejects(make().login(at({ password: `guess number ${i}` })), code('bad_credentials'));
  await until(() => heard.includes('login.failed'), 'three wrong passwords');
  await assert.rejects(make().login(at({ code: '123456' })), code('bad_code'));
  await until(() => heard.includes('login.no-code'), 'told again');
  await assert.rejects(make().login(at({ code: codeAt(secret, first) })), code('bad_code'), 'used already');
  await assert.rejects(make().login(at({ code: codeAt(secret, first - 5) })), code('bad_code'), 'too old');
  const good = codeAt(secret, now());
  const both = await Promise.allSettled([make().login(at({ code: good })), make().login(at({ code: good }))]);
  assert.equal(both.filter((x) => x.status === 'fulfilled').length, 1, 'two at the same moment: one of them');
  assert.equal((await make().login(at({ code: recoveryCodes[0] }))).device.status, 'pending');
  await assert.rejects(make().login(at({ code: recoveryCodes[0] })), code('bad_code'));

  await assert.rejects(owner.changePassword(PASS, 'another long password'), code('code_needed'));
  await assert.rejects(owner.renewRecoveryCodes(PASS), code('code_needed'));
  await assert.rejects(owner.turnOffSecondStep(PASS, '123456'), code('bad_code'));
  assert.equal((await owner.turnOffSecondStep(PASS, codeAt(secret, now() + 1))).secondStep, false);
  await make().login(at({ name: 'Without a code' }));
  // Lost the phone with the authenticator, but not the recovery codes.
  const lost = await owner.offerSecondStep(PASS);
  await owner.turnOnSecondStep(codeAt(lost.secret, now()));
  assert.equal((await owner.turnOffSecondStep(PASS, recoveryCodes[2]!)).secondStep, false);
  // Lost both: whoever sits at the server resets the password, and the second step goes with it.
  const again = await owner.offerSecondStep(PASS);
  await owner.turnOnSecondStep(codeAt(again.secret, now()));
  await s.resetPassword(mail('second'), 'a password set at the server');
  await make().login(at({ password: 'a password set at the server', name: 'After the reset' }));
  await s.close();
});
test('whoever knows the password can use up the codes for a while; a new password gives them back', async () => {
  const s = await start(settings());
  const at = (extra = {}) => ({ ...p(mail('codes')), serverUrl: s.url, ...extra });
  const owner = make();
  const { recoveryCodes } = await owner.register(at());
  const { secret } = await owner.offerSecondStep(PASS);
  const now = stepAt(Date.now());
  await owner.turnOnSecondStep(codeAt(secret, now - 1));
  for (let i = 0; i < 11; i++) await make().login(at({ code: '123456' })).catch(() => undefined);
  await assert.rejects(make().login(at({ code: recoveryCodes[1] })), code('rate_limited'));
  await owner.changePassword(PASS, 'another long password 2026', codeAt(secret, now));
  assert.equal((await make().login(at({ code: recoveryCodes[1], password: 'another long password 2026' }))).device.status, 'pending');
  await s.close();
});

test('codes of the authenticator app follow RFC 6238', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  for (const [time, want] of [[59, '287082'], [1111111109, '081804'], [1234567890, '005924'], [20000000000, '353130']] as const) assert.equal(codeAt(secret, stepAt(time * 1000)), want);
});

test('a browser signs in again every day and keeps its approval; apps do not', async () => {
  const s = await start(settings({ webSignInMs: 1500 }));
  const at = (extra = {}) => ({ ...p(mail('day')), serverUrl: s.url, ...extra });
  const [pc, web] = [make('host'), make()];
  await pc.register(at());
  await web.login(at({ name: 'Browser', platform: 'web', canHost: false }));
  await pc.approve((await pc.devices()).find((d) => d.status === 'pending')!, PASS);
  await web.reloadMe();
  pc.connect();
  web.connect();
  await until(() => pc.link === 'online' && web.link === 'online', 'online');
  await new Promise((r) => setTimeout(r, 1600));
  const errors: string[] = [];
  web.on('message', (m) => m.t === 'error' && errors.push(m.code));
  web.send({ t: 'session.open', sessionId: randomUUID(), hostId: pc.identity!.deviceId });
  await until(() => errors.includes('sign_in_again'), 'no new session from an old page');
  const later = make('ui', web.store);
  let asked = 0;
  later.on('signInAgain', () => asked++);
  await assert.rejects(later.restore(), code('sign_in_again'));
  assert.equal(asked, 1);
  assert.equal(later.identity!.email, mail('day'));
  await assert.rejects(later.signInAgain('a wrong password'), code('bad_credentials'));
  assert.equal((await later.signInAgain(PASS)).device.status, 'approved');
  assert.equal((await later.devices()).length, 2);
  await make('host', pc.store).restore();
  // A new password asks the browsers at once.
  await pc.changePassword(PASS, 'another long password 2026');
  await assert.rejects(make('ui', web.store).restore(), code('sign_in_again'));
  await s.close();
});

// --- The password stays on the device ---

test('neither the password nor any code or secret can be read by whoever carries the messages', async () => {
  const s = await start(settings({ webSignInMs: 1500 }));
  const seen: string[] = [];
  const spy: typeof fetch = async (u, o) => {
    const r = await fetch(u, o);
    seen.push(String(u), JSON.stringify(o?.headers ?? {}), String(o?.body ?? ''), await r.clone().text());
    return r;
  };
  const dev = () => { const c = new LRemoteClient({ store: new MemoryStore(), fetch: spy }); clients.push(c); return c; };
  const at = (extra = {}) => ({ ...p(mail('wire'), extra), serverUrl: s.url });
  const next = 'mật khẩu thứ hai 2026';
  const pc = dev();
  const { recoveryCodes } = await pc.register(at());
  assert.equal(recoveryCodes.length, 8);
  const web = dev();
  await assert.rejects(dev().login(at({ password: 'sai mật khẩu rồi' })), code('bad_credentials'));
  await web.login(at({ name: 'Browser', platform: 'web', canHost: false }));
  await pc.approve((await pc.devices()).find((d) => d.status === 'pending')!, PASS);
  const { secret } = await pc.offerSecondStep(PASS);
  const now = stepAt(Date.now());
  const code6 = (key: string, by = 0) => codeAt(key, now + by);
  await pc.turnOnSecondStep(code6(secret, -1));
  await pc.changePassword(PASS, next, code6(secret));
  await new Promise((r) => setTimeout(r, 1600));
  const last = code6(secret, 1);
  const again = new LRemoteClient({ store: (web as unknown as { opts: { store: MemoryStore } }).opts.store, fetch: spy });
  await assert.rejects(again.restore(), code('sign_in_again'));
  assert.equal((await again.signInAgain(next, last)).device.status, 'approved');
  const tablet = dev();
  await tablet.login(at({ password: next, code: recoveryCodes[0], name: 'Tablet', platform: 'ios', canHost: false }));
  await pc.revoke((await pc.devices()).find((d) => d.platform === 'web')!.id, next);
  const all = seen.join('\n');
  assert.ok(all.includes(mail('wire')), 'the spy works');
  const hidden = [PASS, next, 'sai mật khẩu rồi', secret, last, ...recoveryCodes];
  for (const x of hidden) for (const form of [x, x.normalize('NFD'), encodeURIComponent(x), JSON.stringify(x).slice(1, -1), Buffer.from(x).toString('base64').slice(0, -3), Buffer.from(x).toString('hex')]) assert.ok(!all.includes(form), `on the wire: ${form}`);
  await s.close();
});

test('an answer that whoever carries the messages made up is refused, wherever a password was asked for', async () => {
  const s = await start(settings({ webSignInMs: 1500 }));
  /** What the edge answers in place of the server. Null: hand on what the server says. */
  let lie: ((path: string) => unknown) | null = null;
  const lying: typeof fetch = async (u, o) => {
    const path = new URL(String(u)).pathname.slice('/api/v1'.length);
    const made = path === '/auth/token' && !String(o?.body).includes('proof') ? null : lie?.(path);
    return made === undefined || made === null ? fetch(u, o) : new Response(made === '' ? null : JSON.stringify(made), { status: made === '' ? 204 : 200 });
  };
  const dev = (store = new MemoryStore()) => { const c = new LRemoteClient({ store, fetch: lying }); clients.push(c); return c; };
  const at = (extra = {}) => ({ ...p(mail('liar'), extra), serverUrl: s.url });
  const pc = dev();
  await pc.register(at());
  const webStore = new MemoryStore();
  await dev(webStore).login(at({ name: 'Browser', platform: 'web', canHost: false }));
  const web = (await pc.devices()).find((d) => d.status === 'pending')!;
  const { secret } = await pc.offerSecondStep(PASS);
  const step = stepAt(Date.now());
  await pc.turnOnSecondStep(codeAt(secret, step - 1));
  const { answer } = await prover(await stretch(PASS, newSalt())).then(async (h) => ({ answer: h.start }));
  const session = { token: 'x', expiresAt: new Date(Date.now() + 900_000).toISOString(), me: { accountId: randomUUID(), email: mail('liar'), device: web } };
  const calls: [string, unknown, () => Promise<unknown>][] = [
    ['/pairing', { until: new Date(Date.now() + 600_000).toISOString() }, () => pc.allowNewDevice(PASS)],
    ['/auth/recovery-codes', { recoveryCodes: ['FAKE-FAKE-FAKE-FAKE'] }, () => pc.renewRecoveryCodes(PASS)],
    ['/auth/second', { secret: 'A'.repeat(32), uri: 'otpauth://totp/x' }, () => pc.offerSecondStep(PASS)],
    ['/auth/second/off', { ok: true }, () => pc.turnOffSecondStep(PASS, '000000')],
    ['/auth/password/start', { answer }, () => pc.changePassword(PASS, 'the next long password 2026')],
    [`/devices/${web.id}/approve`, { ok: true }, () => pc.approve(web, PASS)],
    [`/devices/${web.id}/revoke`, { ok: true }, () => pc.revoke(web.id, PASS)],
    ['/auth/login', session, () => dev().login(at({ name: 'Phone', platform: 'ios' }))],
    ['/auth/token', session, async () => { await pc.approve(web, PASS); await new Promise((r) => setTimeout(r, 1600)); const again = dev(webStore); await assert.rejects(again.restore(), code('sign_in_again')); return again.signInAgain(PASS); }],
  ];
  for (const [path, plain, act] of calls) {
    for (const said of [plain, '', { sealed: 'AAAA' }]) {
      if (path === '/auth/token' && said !== plain) continue;
      let asked = 0;
      lie = (x) => (x === path ? (asked++, said) : null);
      await assert.rejects(act(), (e) => code('bad_response')(e) || assert.fail(`${path} answered ${JSON.stringify(said)}: ${String(e)}`));
      assert.equal(asked, 1, path);
      // Proofs that the edge swallowed count as wrong passwords until a right one comes.
      lie = null;
      if (path !== '/auth/token') await pc.allowNewDevice(PASS);
    }
  }
  // The new password is on its way, and the edge says that all went well.
  lie = (x) => (x === '/auth/password' ? { ok: true } : null);
  await assert.rejects(pc.changePassword(PASS, 'the next long password 2026', codeAt(secret, step)), code('bad_response'));
  // None of it reached the server, so the password is what it was.
  lie = null;
  assert.ok((await pc.allowNewDevice(PASS)).getTime() > Date.now());
  await s.close();
});

test('strangers who start proofs and leave them take no place of those the server knows', async () => {
  const s = await start(settings({ ipLimitScale: 100 }));
  const at = (extra = {}) => ({ ...p(mail('begun'), extra), serverUrl: s.url });
  const owner = make();
  await owner.register(at());
  await owner.allowNewDevice(PASS);
  const { start: half } = await prover(await stretch('a wrong password', newSalt()));
  const begin = async (i: number, email: string) => {
    const key = await generateDeviceKey();
    const post = async (path: string, body: object) => (await fetch(`${s.url}/api/v1${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `2001:db8:${i.toString(16)}::1` }, body: JSON.stringify(body) })).json() as Promise<Record<string, string>>;
    const { nonce } = await post('/auth/nonce', {});
    const r = await post('/auth/proof', { email, nonce, signature: await sign(key.privateKey, loginMessage(nonce!, email)), device: { name: 'x', platform: 'ios', canHost: false, publicKey: key.publicKey }, start: half });
    return r['answer'] ? 'answer' : r['code']!;
  };
  const all = async (from: number, email: (i: number) => string) => {
    const said: string[] = [];
    for (let i = 0; i < 160; i += 40) said.push(...(await Promise.all(Array.from({ length: 40 }, (_x, n) => begin(from + i + n, email(i + n))))));
    return said;
  };
  // Whoever does not know the email takes nothing from the door that is open for the owner's new phone.
  const nobody = await all(1, (i) => `nobody${i}@example.test`);
  assert.equal(nobody.filter((x) => x === 'answer').length, 100);
  assert.equal(await begin(0x900, mail('begun')), 'answer');
  const door = await all(0x1000, () => mail('begun'));
  assert.equal(door.filter((x) => x === 'answer').length, 99);
  assert.ok([...nobody, ...door].every((x) => x === 'answer' || x === 'busy'), 'nothing else is said');
  // Whom the server knows, and the local network, notice nothing.
  assert.equal((await owner.renewRecoveryCodes(PASS)).length, 8);
  assert.equal((await make().login(at({ name: 'Laptop' }))).device.status, 'pending');
  await s.close();
  // And all of them together get only so many tries a minute.
  const small = await start(settings({ ipLimitScale: 1 }));
  const host = make();
  await host.register({ ...at(), serverUrl: small.url });
  await host.allowNewDevice(PASS);
  const tries: string[] = [];
  for (let i = 0; i < 70; i++) {
    const key = await generateDeviceKey();
    const post = async (path: string, body: object) => (await fetch(`${small.url}/api/v1${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `2001:db8:${i.toString(16)}::1` }, body: JSON.stringify(body) })).json() as Promise<Record<string, string>>;
    const { nonce } = await post('/auth/nonce', {});
    const r = await post('/auth/proof', { email: mail('begun'), nonce, signature: await sign(key.privateKey, loginMessage(nonce!, mail('begun'))), device: { name: 'x', platform: 'ios', canHost: false, publicKey: key.publicKey }, start: half });
    tries.push(r['answer'] ? 'answer' : r['code']!);
  }
  assert.equal(tries.filter((x) => x === 'answer').length, 60);
  assert.ok(tries.slice(60).every((x) => x === 'rate_limited'));
  assert.equal((await host.renewRecoveryCodes(PASS)).length, 8);
  await small.close();
});

test('without its key file the server still runs, and a password set on the machine puts things right', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lremote-key-'));
  const config = () => settings({ dataDir: dir });
  const at = (url: string, extra = {}) => ({ ...p(mail('key'), extra), serverUrl: url });
  let s = await start(config());
  const pc = make();
  await pc.register(at(s.url));
  await s.close();
  const file = join(dir, 'server.key');
  const kept = readFileSync(file);
  rmSync(file);
  s = await start(config());
  await pc.setServer(s.url, 'main');
  assert.equal((await pc.restore())!.device.status, 'approved', 'known devices go on');
  await assert.rejects(pc.allowNewDevice(PASS), code('server_key'));
  await assert.rejects(make().login(at(s.url)), code('server_key'));
  await s.close();
  // The old file back: all as before.
  writeFileSync(file, kept);
  s = await start(config());
  await pc.setServer(s.url, 'main');
  await pc.allowNewDevice(PASS);
  await s.close();
  rmSync(file);
  s = await start(config());
  await assert.rejects(s.resetPassword(mail('nobody'), 'the next long password 2026'), /tài khoản/);
  await s.resetPassword(mail('key'), 'the next long password 2026');
  await pc.setServer(s.url, 'main');
  await assert.rejects(pc.allowNewDevice(PASS), /không đúng/);
  await pc.allowNewDevice('the next long password 2026');
  assert.equal((await make().login(at(s.url, { password: 'the next long password 2026' }))).device.status, 'pending');
  await s.close();
  rmSync(dir, { recursive: true, force: true });
});

test('a machine is back within seconds after its server was away, also with a token that the server has forgotten', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lremote-back-'));
  let s = await start(settings({ dataDir: dir }));
  const port = Number(new URL(s.url).port);
  const store = new MemoryStore();
  const window = make('ui', store);
  await window.register({ ...p(mail('back')), serverUrl: s.url });
  const host = make('host', store);
  await host.restore();
  host.connect();
  await until(() => host.link === 'online', 'online');
  await s.close();
  await new Promise((r) => setTimeout(r, 9000));
  s = await start(settings({ dataDir: dir, port }));
  const t = Date.now();
  while (host.link !== 'online' && Date.now() - t < 30_000) await new Promise((r) => setTimeout(r, 50));
  // 8 seconds at most between two tries, give or take 30 %, and then no second wait for the forgotten token.
  assert.ok(Date.now() - t < 12_500, `back after ${Date.now() - t} ms`);
  host.disconnect();
  await s.close();
  rmSync(dir, { recursive: true, force: true });
});

test('a proof is good for one request, one device and one minute; unfinished ones count as guesses', async () => {
  const s = await start(settings());
  const at = (extra = {}) => ({ ...p(mail('proof'), extra), serverUrl: s.url });
  const post = async (path: string, body: object, token?: string) => { const r = await fetch(`${s.url}/api/v1${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }); const t = await r.text(); return { status: r.status, ...(t ? JSON.parse(t) as Record<string, any> : {}) } as Record<string, any>; };
  const pc = make();
  await pc.register(at());
  const token = (pc as unknown as { token: { value: string } }).token.value;
  const { salt } = await post('/auth/proof', { email: mail('proof') });
  const stretched = await stretch(PASS, salt);
  const proof = async () => { const h = await prover(stretched); const { id, answer } = await post('/auth/proof/device', { start: h.start }, token); const d = h.finish(answer)!; return { proof: { id, finish: d.finish }, key: d.key }; };
  // Encrypted for one request, so it does not open another.
  const a = await proof();
  assert.equal((await post('/auth/recovery-codes', { proof: a.proof, sealed: await seal(a.key, 'server', 'POST /pairing', {}) }, token))['code'], 'invalid');
  assert.equal((await post('/pairing', { proof: a.proof, sealed: await seal(a.key, 'server', 'POST /pairing', {}) }, token))['code'], 'proof_gone', 'once only');
  const b = await proof();
  assert.equal((await post('/pairing', { proof: b.proof, sealed: 'AAAA' }, token))['code'], 'invalid');
  const c = await proof();
  assert.ok((await post('/pairing', { proof: c.proof, sealed: await seal(c.key, 'server', 'POST /pairing', {}) }, token))['sealed']);
  // Someone on the way signs in with a device of their own in place of the person's.
  const [mine, theirs] = [await generateDeviceKey(), await generateDeviceKey()];
  const { nonce } = await post('/auth/nonce', {});
  const h = await prover(stretched);
  const r = await post('/auth/proof', { email: mail('proof'), start: h.start, nonce, signature: await sign(theirs.privateKey, loginMessage(nonce, mail('proof'))), device: { name: 'Swapped', platform: 'mac', canHost: true, publicKey: theirs.publicKey } });
  const d = h.finish(r['answer'])!;
  assert.equal((await post('/auth/login', { proof: { id: r['id'], finish: d.finish }, sealed: await seal(d.key, 'server', 'POST /auth/login', { publicKey: mine.publicKey }) }))['code'], 'bad_signature');
  assert.equal((await pc.devices()).length, 1);
  // A sign-up answer for an account that exists would let people guess without being counted.
  assert.match((await post('/auth/enroll', { email: mail('proof'), start: (await enroller(stretched)).start, signupCode: 'invite-me' }))['code'], /email_taken/);
  // Ten starts, none finished: the eleventh is refused.
  for (let i = 0; i < 10; i++) await post('/auth/proof/device', { start: h.start }, token);
  assert.equal((await post('/auth/proof/device', { start: h.start }, token))['code'], 'rate_limited');
  // An email without an account looks like one with.
  const [x, y] = [await post('/auth/proof', { email: 'nobody@example.test' }), await post('/auth/proof', { email: 'nobody@example.test' })];
  assert.equal(x['salt'], y['salt']);
  assert.equal(x['salt'].length, salt.length);
  await s.close();
});

test('accounts from before 0.1.19 move over by themselves, and apps from before still sign in', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lremote-move-'));
  const config = () => settings({ dataDir: dir });
  const at = (url: string, extra = {}) => ({ ...p(mail('old'), extra), serverUrl: url });
  let s = await start(config());
  await make().register(at(s.url));
  await s.close();
  const db = await openDb(null, dir);
  const old = await argon2id({ password: PASS.normalize('NFC'), salt: randomBytes(16), parallelism: 1, iterations: 2, memorySize: 19_456, hashLength: 32, outputType: 'encoded' });
  await db.query('update accounts set password_hash = $1, record = null, salt = null', [old]);
  await db.close();
  s = await start(config());
  const phone = make();
  const me = await phone.login(at(s.url, { name: 'Phone', platform: 'ios' }));
  assert.equal(me.device.status, 'pending');
  assert.equal(me.oldPassword, true, 'worth a new one');
  await assert.rejects(make().login(at(s.url, { password: 'not this one' })), code('bad_credentials'));
  const key = await generateDeviceKey();
  const post = async (path: string, body: object) => (await fetch(`${s.url}/api/v1${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json() as Promise<Record<string, any>>;
  const send = async (password: string) => { const { nonce } = await post('/auth/nonce', {}); return post('/auth/login', { email: mail('old'), password, nonce, signature: await sign(key.privateKey, loginMessage(nonce, mail('old'))), device: { name: 'Old app', platform: 'mac', canHost: true, publicKey: key.publicKey } }); };
  assert.equal((await send('not this one'))['code'], 'bad_credentials');
  assert.equal((await send(PASS))['me'].device.status, 'pending');
  await s.resetPassword(mail('old'), 'the next long password 2026');
  assert.equal((await phone.reloadMe()).oldPassword, false);
  await s.close();
  const after = await openDb(null, dir);
  const row = (await after.query('select password_hash, record, salt from accounts'))[0]!;
  assert.equal(row['password_hash'], '');
  assert.ok(row['record'].length > 200 && row['salt'].length === 22);
  // Back to 0.1.18 for a while, where the person set a password on the server machine: that one counts from now on.
  const [salt, back] = [randomBytes(16), 'set on the way back 2026'];
  await after.query('update accounts set password_hash = $1', [await argon2id({ password: back, salt, parallelism: 1, iterations: 2, memorySize: 19_456, hashLength: 32, outputType: 'encoded' })]);
  await after.close();
  s = await start(config());
  await assert.rejects(make().login(at(s.url, { password: 'the next long password 2026' })), code('bad_credentials'));
  assert.equal((await make().login(at(s.url, { password: back, name: 'Laptop' }))).device.status, 'pending');
  await s.close();
  rmSync(dir, { recursive: true, force: true });
});

test('never falls back to sending the password when the server claims to be an old one', async () => {
  const bodies: string[] = [];
  const old = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d)).on('end', () => {
      bodies.push(body);
      const known = req.url!.endsWith('/auth/nonce');
      res.writeHead(known ? 201 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(known ? { nonce: 'n'.repeat(32) } : { statusCode: 404, message: 'Cannot POST' }));
    });
  });
  await new Promise<void>((ok) => old.listen(0, '127.0.0.1', ok));
  await assert.rejects(make().login({ ...p(mail('claims')), serverUrl: `http://127.0.0.1:${(old.address() as { port: number }).port}` }), code('old_server'));
  assert.ok(!bodies.join().includes(PASS));
  old.close();
});

test('the password for one session reaches only its host, and only from its viewer', async () => {
  const s = await start(settings());
  const x = await session(s.url, 'who');
  const id = await x.open();
  const heard = () => x.toHost.filter((m) => m.t === 'session.confirmed').length;
  await assert.rejects(x.viewer.confirmSession(id, 'not the password'), code('bad_credentials'));
  await assert.rejects(x.host.confirmSession(id, PASS), code('session_gone'), 'the host cannot answer its own question');
  await assert.rejects(x.viewer.confirmSession(randomUUID(), PASS), code('session_gone'));
  assert.equal(heard(), 0);
  await x.viewer.confirmSession(id, PASS);
  await until(() => heard() === 1, 'the host hears it');
  // A passkey hangs on the device that made it.
  const k = { id: 'cred', rp: 'lremote.example.com', alg: -7 as const, key: 'AAAA' };
  await assert.rejects(x.viewer.setPasskey('not the password', k), code('bad_credentials'));
  await x.viewer.setPasskey(PASS, k);
  const list = await x.host.devices();
  assert.equal(list.find((d) => d.id === x.viewer.identity!.deviceId)!.passkey!.id, 'cred');
  assert.equal(list.find((d) => d.id === x.host.identity!.deviceId)!.passkey, null);
  assert.ok((await x.host.history()).some((h) => h.kind === 'passkey.set'));
  await s.close();
});

// --- Cloudflare Access ---

test('behind Cloudflare Access a browser and a new device need its code, an app that is known does not', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  let served = 0;
  const cloudflare = createServer((_q, r) => { served++; r.setHeader('content-type', 'application/json').end(JSON.stringify({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'one', alg: 'RS256', use: 'sig' }] })); });
  await new Promise<void>((ok) => cloudflare.listen(0, '127.0.0.1', ok));
  const issuer = `http://127.0.0.1:${(cloudflare.address() as { port: number }).port}`;
  const audience = 'a'.repeat(64);
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const token = (claims = {}, head = {}, key = privateKey) => {
    const text = `${b64({ alg: 'RS256', kid: 'one', ...head })}.${b64({ iss: issuer, aud: [audience], email: 'me@example.test', exp: Date.now() / 1000 + 3600, ...claims })}`;
    return `${text}.${rsaSign('RSA-SHA256', Buffer.from(text), key).toString('base64url')}`;
  };
  const web = mkdtempSync(join(tmpdir(), 'lremote-web-'));
  writeFileSync(join(web, 'index.html'), 'the page');
  const s = await start(settings({ access: { issuer, audience }, webDir: web }));
  const at = (extra = {}) => ({ ...p(mail('access'), extra), serverUrl: s.url });
  const outside = { 'x-forwarded-for': '203.0.113.5' };
  const get = (path: string, headers: Record<string, string> = {}) => fetch(s.url + path, { headers: { ...outside, ...headers } });

  // The page: nothing without Cloudflare's word, and only its true word counts.
  assert.equal((await get('/')).status, 403);
  assert.equal(served, 0, 'nobody asks Cloudflare anything without a token');
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  for (const bad of [token({ exp: Date.now() / 1000 - 5 }), token({ aud: ['b'.repeat(64)] }), token({ iss: 'https://someone.cloudflareaccess.com' }), token({ email: undefined }), token({}, {}, other), token({}, { kid: 'two' }), token({}, { alg: 'none' }), `${token()}.x`, 'nonsense', '..']) {
    assert.equal((await get('/', { 'cf-access-jwt-assertion': bad })).status, 403, bad.slice(0, 40));
  }
  assert.equal(served, 1, 'made-up key names do not send the server to Cloudflare again and again');
  const page = await get('/', { 'cf-access-jwt-assertion': token() });
  assert.equal(await page.text(), 'the page');
  const set = page.headers.get('set-cookie')!;
  assert.match(set, /^__Host-lremote-access=\d{13}\.[\w-]{43}; Path=\/; Expires=.*; HttpOnly; Secure; SameSite=Strict$/);
  const cookie = set.split(';')[0]!;
  assert.equal((await get('/', { cookie })).status, 200);
  const [ends, mac] = cookie.split('=')[1]!.split('.');
  assert.ok(Number(ends) - Date.now() <= 3_600_000, 'no longer than Cloudflare says');
  for (const forged of [`${Number(ends) + 1000}.${mac}`, `${ends}.`, `${ends}`, `${ends}.${'A'.repeat(43)}`]) assert.equal((await get('/', { cookie: `__Host-lremote-access=${forged}` })).status, 403);

  // Nor through the calls that Cloudflare leaves open, whatever the way there looks like. fetch() would tidy these up.
  const raw = (port: number, path: string, headers: Record<string, string> = outside) => new Promise<{ status: number; text: string }>((ok, no) => request({ host: '127.0.0.1', port, path, headers }, (r) => {
    let text = '';
    r.on('data', (d) => (text += String(d))).on('end', () => ok({ status: r.statusCode!, text }));
  }).on('error', no).end());
  for (const path of ['/api/..%2findex.html', '/api%2f..%2findex.html', '/api/../index.html', '/api/..%5cindex.html', '//index.html', '/API/..%2findex.html']) {
    const r = await raw(s.port, path);
    assert.ok(r.status >= 400 && !r.text.includes('the page'), `${path}: ${r.status}`);
  }
  // The right code, and settings here that do not fit: not a word about typing it again.
  assert.match(await (await get('/', { 'cf-access-jwt-assertion': token({ aud: ['b'.repeat(64)] }) })).text(), /ACCESS_AUD/);

  // Sign-in from the internet: not even a try at a password, and nothing about which emails exist.
  const owner = make();
  await owner.register(at());
  await owner.reloadMe();
  for (const email of [mail('access'), mail('nobody-here')]) await assert.rejects(fromOutside('203.0.113.6').login(at({ email, password: 'some wrong one' })), code('access_needed'));
  await assert.rejects(fromOutside('203.0.113.6').register(at({ email: mail('access-2') })), code('access_needed'));
  const passing = (store = new MemoryStore(), pass: { cookie?: string } = { cookie }) => {
    const c = new LRemoteClient({ store, fetch: (u, o) => fetch(u, { ...o, headers: { ...(o?.headers as Record<string, string>), ...outside, ...pass } }) });
    clients.push(c);
    return c;
  };
  const store = new MemoryStore();
  const browser = passing(store);
  assert.equal((await browser.login(at({ name: 'Browser', platform: 'web', canHost: false }))).device.status, 'pending');
  await owner.approve((await owner.devices()).find((d) => d.status === 'pending')!, PASS);
  assert.equal((await browser.reloadMe()).device.status, 'approved');
  // A new app passes with the pass that its window got.
  const tablet = new MemoryStore();
  const app = new LRemoteClient({ store: tablet, fetch: (u, o) => fetch(u, { ...o, headers: { ...(o?.headers as Record<string, string>), ...outside } }) });
  app.pass = cookie.split('=')[1]!;
  await app.login(at({ name: 'Laptop', platform: 'mac' }));
  await owner.approve((await owner.devices()).find((d) => d.status === 'pending')!, PASS);

  // The day is over: the browser is out, also when it calls itself something else; the app goes on with its key alone.
  let asked = 0;
  const later = passing(store, {});
  later.on('accessNeeded', () => asked++);
  await assert.rejects(later.restore(), code('access_needed'));
  assert.equal(asked, 1);
  await assert.rejects(later.signInAgain(PASS), code('access_needed'));
  await assert.rejects(later.login(at({ name: 'Mac', platform: 'mac' })), code('access_needed'));
  assert.equal((await passing(tablet, {}).restore())!.device.status, 'approved');
  // In the local network nothing changes.
  assert.equal((await make('ui', store).restore())!.device.status, 'approved');
  assert.equal(await (await fetch(s.url)).text(), 'the page');

  // The message link of a browser stays after its pass, but starts no session.
  const link = async (headers: Record<string, string>, url = s.url, who = browser, host = owner) => {
    const { value } = (who as unknown as { token: { value: string } }).token;
    const ws = new WsClient(`${url.replace('http', 'ws')}/ws`, { headers });
    const got: ServerMessage[] = [];
    ws.on('message', (m) => got.push(JSON.parse(String(m)) as ServerMessage));
    await new Promise((ok) => ws.once('open', ok));
    ws.send(JSON.stringify({ t: 'auth', token: value, v: PROTOCOL_VERSION, role: 'ui' }));
    await until(() => got.some((m) => m.t === 'ready'), 'ready');
    ws.send(JSON.stringify({ t: 'session.open', sessionId: randomUUID(), hostId: host.identity!.deviceId }));
    const e = await until(() => got.find((m) => m.t === 'error'), 'an answer');
    ws.close();
    return (e as { code: string }).code;
  };
  assert.equal(await link(outside), 'access_needed');
  assert.equal(await link({ ...outside, cookie }), 'host_offline');
  // A tunnel that adds no headers is the internet all the same, for the message link too.
  const s2 = await start(settings({ access: { issuer, audience }, webDir: web, tunnelPort: 0 }));
  assert.equal((await raw(s2.tunnelPort!, '/', {})).status, 403);
  const lone = make();
  await lone.register({ ...p(mail('access')), serverUrl: s2.url });
  await lone.reloadMe();
  const guest = make();
  await guest.login({ ...p(mail('access'), { name: 'Browser', platform: 'web', canHost: false }), serverUrl: s2.url });
  await lone.approve((await lone.devices()).find((d) => d.status === 'pending')!, PASS);
  await guest.reloadMe();
  assert.equal(await link({}, s2.url, guest, lone), 'host_offline', 'at home');
  assert.equal(await link({}, `http://127.0.0.1:${s2.tunnelPort}`, guest, lone), 'access_needed', 'through the tunnel');
  assert.deepEqual(s2.access, { on: true, team: '127' });
  await s2.close();
  // A hosted server sees everything come from its own proxy, and still nobody passes without the code.
  const s3 = await start(settings({ access: { issuer, audience }, webDir: web, trustProxy: true }));
  assert.equal((await fetch(s3.url)).status, 403);
  await assert.rejects(make().login({ ...p(mail('access')), serverUrl: s3.url }), code('access_needed'));
  await s3.close();
  await s.close();
  cloudflare.close();
  rmSync(web, { recursive: true, force: true });
});

test('a server whose port is taken leaves the database alone', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lremote-port-'));
  const other = createServer();
  await new Promise<void>((ok) => other.listen(0, '127.0.0.1', ok));
  const { port } = other.address() as { port: number };
  await assert.rejects(start({ ...loadConfig({ PORT: String(port), HOST: '127.0.0.1' }), dataDir: dir }), { code: 'EADDRINUSE' });
  assert.deepEqual(readdirSync(dir), []);
  other.close();
  rmSync(dir, { recursive: true });
});
test('a mistake in the settings for Access keeps browsers out, and the server running', () => {
  assert.equal(loadConfig({}).access, null);
  assert.deepEqual(loadConfig({ ACCESS_TEAM: 'https://My-Team.cloudflareaccess.com/', ACCESS_AUD: 'A'.repeat(64) }).access, { issuer: 'https://my-team.cloudflareaccess.com', audience: 'a'.repeat(64) });
  for (const env of [{ ACCESS_TEAM: 'my-team' }, { ACCESS_AUD: 'a'.repeat(64) }, { ACCESS_TEAM: 'my team', ACCESS_AUD: 'a'.repeat(64) }]) {
    const { access } = loadConfig(env);
    assert.ok(access && (access.audience === '' || access.issuer.includes('invalid')));
    assert.ok(access.wrong && accessState(loadConfig(env)).on, 'and the person at the server is told which line');
  }
});
