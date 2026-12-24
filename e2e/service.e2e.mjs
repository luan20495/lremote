/**
 * The server as the Windows service runs it: the app's program in Node mode, its folders, the requests through files,
 * and a clean stop. Runs on any system; what Windows itself does is tested by e2e/windows-service.ps1.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import electronPath from 'electron';
import { build } from 'esbuild';
import { generateDeviceKey, loginMessage, sign } from '../packages/protocol/dist/index.js';

const root = join(import.meta.dirname, '..');
/** E2E_HOME keeps the data, for a test that needs a server which has run before. */
const home = process.env.E2E_HOME ?? mkdtempSync(join(tmpdir(), 'lremote-svc-'));
const [data, control] = [join(home, 'data'), join(home, 'control')];
mkdirSync(data, { recursive: true });
mkdirSync(control, { recursive: true });
const mailFile = join(home, 'mail.mjs');
await build({ entryPoints: [join(root, 'apps/desktop/src/main/service-mail.ts')], bundle: true, platform: 'node', format: 'esm', outfile: mailFile, logLevel: 'error' });
const { seal } = await import(pathToFileURL(mailFile));
const port = 21000 + (process.pid % 20000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, fn, ms = 20_000) => {
  for (const t = Date.now(); Date.now() - t < ms; await sleep(50)) {
    // Windows can refuse to open a file that is just being replaced.
    try { const v = await fn(); if (v) return v; } catch { /* try again */ }
  }
  throw new Error(`Timed out: ${what}`);
};
const step = async (name, fn) => { const t = Date.now(); const note = await fn(); console.log(`ok   ${name}${note ? `: ${note}` : ''} (${Date.now() - t} ms)`); };
const status = () => (existsSync(join(control, 'status.json')) ? JSON.parse(readFileSync(join(control, 'status.json'), 'utf8')) : null);
const launch = () => {
  const p = spawn(electronPath, [join(root, 'apps/desktop/dist/service.mjs')], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', LREMOTE_HOME: home, LREMOTE_LOCAL_PORT: String(port), LREMOTE_TUNNEL_PORT: String(port + 1) }, stdio: ['pipe', 'inherit', 'inherit'],
  });
  return Object.assign(p, { gone: new Promise((r) => p.once('exit', r)) });
};
const call = (method, path, body) => new Promise((resolve, reject) => {
  const q = request({ host: 'localhost', port, method, path, rejectUnauthorized: false, headers: { 'content-type': 'application/json' } }, (r) => {
    const print = r.socket.getPeerCertificate().fingerprint256;
    let s = '';
    r.on('data', (d) => (s += d)).on('end', () => resolve({ status: r.statusCode, body: s, print }));
  });
  q.on('error', reject).end(body && JSON.stringify(body));
});
const ask = async (text) => {
  const id = randomUUID();
  writeFileSync(join(control, `${id}.tmp`), text);
  renameSync(join(control, `${id}.tmp`), join(control, `ask-${id}.json`));
  const file = join(control, `answer-${id}.json`);
  await until('an answer', () => existsSync(file));
  assert.ok(!existsSync(join(control, `ask-${id}.json`)), 'the request is gone');
  return JSON.parse(readFileSync(file, 'utf8'));
};
const email = 'service@example.test';
const signIn = async (path, password) => {
  const { nonce } = JSON.parse((await call('POST', '/api/v1/auth/nonce', {})).body);
  const k = await generateDeviceKey();
  return call('POST', `/api/v1/auth/${path}`, { email, password, nonce, device: { name: 'S', platform: 'windows', canHost: true, publicKey: k.publicKey }, signature: await sign(k.privateKey, loginMessage(nonce, email)) });
};

let p = launch();
let print;
try {
  await step('comes up and says where', async () => {
    const s = await until('status', status);
    assert.equal(s.port, port);
    const h = await call('GET', '/api/v1/health');
    assert.equal(h.status, 200, h.body);
    print = s.fingerprint;
    assert.equal(h.print, print);
    return s.version;
  });
  await step('answers requests from the folder: accounts and a new password', async () => {
    assert.equal((await signIn('register', 'the first password 1')).status, 201);
    assert.deepEqual(await ask(seal(status().publicKey, { do: 'emails' })), { value: [email] });
    const sealed = seal(status().publicKey, { do: 'reset-password', email, next: 'the second password 2' });
    assert.ok(!sealed.includes('second'));
    assert.ok(!('error' in (await ask(sealed))));
    assert.equal((await signIn('login', 'the first password 1')).status, 401);
    assert.equal((await signIn('login', 'the second password 2')).status, 201);
  });
  await step('junk in the folder is refused and does not stop it', async () => {
    for (const junk of ['', '{}', 'x'.repeat(20_000), seal(status().publicKey, { do: 'something else' })]) await ask(junk);
    assert.equal((await call('GET', '/api/v1/health')).status, 200);
  });
  await step('closes properly when its input ends', async () => {
    p.stdin.end();
    assert.equal(await p.gone, 0);
    assert.equal(status(), null);
  });
  await step('the next start keeps the certificate and the accounts, and forgets old requests', async () => {
    writeFileSync(join(control, `ask-${randomUUID()}.json`), 'old');
    p = launch();
    assert.equal((await until('status', status)).fingerprint, print);
    assert.equal((await signIn('login', 'the second password 2')).status, 201);
    assert.deepEqual(readdirSync(control), ['status.json']);
    p.stdin.end();
    await p.gone;
  });
  await step('a taken port is reported in failed.txt', async () => {
    const other = createServer().listen(port, '0.0.0.0');
    await sleep(100);
    p = launch();
    assert.equal(await p.gone, 1);
    assert.match(readFileSync(join(control, 'failed.txt'), 'utf8'), /port 8787/);
    other.close();
  });
  console.log('All steps passed');
} catch (e) {
  console.log('FAIL', e);
  p.kill();
  process.exitCode = 1;
}
