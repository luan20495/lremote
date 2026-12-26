/**
 * The server behind an imitation of Cloudflare Access: a door that shows nothing before a code is typed, except under /api and
 * /ws, as the guide says to set it up. A new desktop app signs in through it, and a browser does every day.
 * Run on Linux with Xvfb and openbox: npm run e2e:access
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { createServer as createSecure, request as ask } from 'node:https';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { shell } from '../apps/web/e2e/electron-phone.mjs';
import electronPath from 'electron';
import { _electron, chromium } from 'playwright-core';
import { generate } from 'selfsigned';
import { LRemoteClient, MemoryStore } from '../packages/core/dist/index.js';
import { start } from '../apps/server/dist/app.js';
import { loadConfig } from '../apps/server/dist/config.js';

const ROOT = resolve(import.meta.dirname, '..');
const DISPLAY = `:${process.env.E2E_DISPLAY ?? 88}`;
const [EMAIL, PASS, CODE] = ['minh@example.test', 'a rather long password 2026', '482913'];
const tmp = mkdtempSync(join(tmpdir(), 'lremote-access-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, fn, ms = 20_000) => {
  for (const t = Date.now(); Date.now() - t < ms; await sleep(60)) {
    const v = await Promise.resolve(fn()).catch(() => null);
    if (v) return v;
  }
  throw new Error(`Timed out: ${what}`);
};
const step = async (name, fn) => {
  const t = Date.now();
  await fn();
  console.log(`ok   ${name} (${Date.now() - t} ms)`);
};
const listen = (s) => new Promise((ok) => s.listen(0, '127.0.0.1', () => ok(s.address().port)));

// Cloudflare's part: its public keys, and the door.
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const certs = createServer((_q, r) => r.end(JSON.stringify({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1' }] })));
const issuer = `http://127.0.0.1:${await listen(certs)}`;
const audience = 'c'.repeat(64);
let lasts = 3600;
const passport = () => {
  const text = [{ alg: 'RS256', kid: 'k1' }, { iss: issuer, aud: [audience], email: EMAIL, exp: Math.floor(Date.now() / 1000) + lasts }].map((v) => Buffer.from(JSON.stringify(v)).toString('base64url')).join('.');
  return `${text}.${sign('RSA-SHA256', Buffer.from(text), privateKey).toString('base64url')}`;
};
/** Changed on the way, as somebody does who sets this up. */
const access = { issuer, audience };
let publicPaths = true;
const server = await start({ ...loadConfig({ PORT: '0' }), dataDir: ':memory:', access, webDir: join(ROOT, 'apps/web/dist'), ipLimitScale: 100 });
const origin = Number(new URL(server.url).port);
const { private: key, cert } = await generate([{ name: 'commonName', value: 'localhost' }], { keyType: 'ec', algorithm: 'sha256', extensions: [{ name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }] }] });
const guests = new Map();
const doors = [];
const edge = createSecure({ key, cert }, (q, r) => {
  const url = new URL(q.url, 'https://localhost');
  const open = publicPaths && url.pathname.startsWith('/api');
  const id = /CF_Authorization=([\w-]+)/.exec(q.headers.cookie ?? '')?.[1];
  const guest = guests.get(id);
  if (!open && url.pathname === '/door' && url.searchParams.get('code') === CODE) {
    const next = randomUUID();
    guests.set(next, { token: passport(), ends: Date.now() + lasts * 1000 });
    return void r.writeHead(302, { 'set-cookie': `CF_Authorization=${next}; Path=/; Secure; HttpOnly`, location: url.searchParams.get('to') }).end();
  }
  if (!open && !(guest && guest.ends > Date.now())) {
    doors.push(url.pathname);
    return void r.writeHead(200, { 'content-type': 'text/html' }).end(`<h1>Get a login code emailed to you</h1><form action="/door"><input name="code"><input type="hidden" name="to" value="${url.pathname}"><button>Sign in</button></form>`);
  }
  q.pipe(request({ port: origin, host: '127.0.0.1', method: q.method, path: q.url, headers: { ...q.headers, 'x-forwarded-for': '203.0.113.9', ...(open ? {} : { 'cf-access-jwt-assertion': guest.token }) } }, (a) => {
    r.writeHead(a.statusCode, a.headers);
    a.pipe(r);
  }).on('error', () => r.destroy()));
});
const links = new Set();
edge.on('upgrade', (q, s) => {
  if (!publicPaths) return void s.end('HTTP/1.1 302 Found\r\nLocation: https://team.example/door\r\n\r\n');
  links.add(s);
  const to = connect(origin, '127.0.0.1', () => to.write(`GET ${q.url} HTTP/1.1\r\n${Object.entries({ ...q.headers, 'x-forwarded-for': '203.0.113.9' }).map(([k, v]) => `${k}: ${v}\r\n`).join('')}\r\n`));
  s.pipe(to).pipe(s);
  for (const x of [s, to]) x.on('error', () => { s.destroy(); to.destroy(); });
});
const url = `https://localhost:${await listen(edge)}`;

const procs = [spawn('Xvfb', [DISPLAY, '-screen', '0', '1280x800x24'], { stdio: 'ignore' })];
await sleep(800);
procs.push(spawn('openbox', [], { stdio: 'ignore', env: { ...process.env, DISPLAY } }));
let app;
let browser;
let failed = false;
try {
  // Somebody at home, who approves.
  const owner = new LRemoteClient({ store: new MemoryStore() });
  await owner.register({ serverUrl: server.url, email: EMAIL, password: PASS, name: 'PC', platform: 'windows', canHost: true });
  const approve = async (name) => {
    const d = await until(`${name} waits`, async () => (await owner.devices()).find((x) => x.status === 'pending' && x.name.includes(name)));
    await owner.approve(d, PASS);
  };

  await step('a new desktop app: the code in a window of its own, then the password', async () => {
    app = await _electron.launch({ executablePath: electronPath, args: [...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), join(ROOT, 'apps/desktop'), `--data=${join(tmp, 'A')}`], env: { ...process.env, DISPLAY, HTTPS_PROXY: '', https_proxy: '', HTTP_PROXY: '', http_proxy: '' } });
    const ui = await until('the window', () => app.windows().find((w) => w.url().includes('/ui.html')));
    ui.setDefaultTimeout(10_000);
    // As people type it, without https://.
    await ui.getByLabel('Máy chủ').fill(url.slice('https://'.length));
    await ui.getByLabel('Email').fill(EMAIL);
    await ui.getByLabel('Mật khẩu').fill(PASS);
    await ui.getByLabel('Tên máy này').fill('Laptop');
    await ui.getByRole('button', { name: 'Đăng nhập' }).click();
    await ui.getByRole('button', { name: 'Giống hệt, tin máy chủ này' }).click();
    const door = () => until('the door', () => app.windows().find((w) => w.url().startsWith(url)));
    // Closed without a code: nothing goes on, and the person hears why.
    await (await door()).close();
    await ui.getByText('cần nhập mã Cloudflare gửi qua email').waitFor();
    await ui.getByRole('button', { name: 'Đăng nhập' }).click();
    const page = await door();
    assert.equal(await page.evaluate(() => typeof window.desktop), 'undefined', "Cloudflare's page has nothing of the app");
    await page.locator('input[name=code]').fill(CODE);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await ui.getByText('Chờ duyệt thiết bị này').waitFor();
    await until('the window is gone', () => !app.windows().some((w) => !w.isClosed() && w.url().startsWith(url)));
    await approve('Laptop');
    await ui.getByRole('button', { name: 'Cho phép', exact: true }).click();
    await until('in', () => ui.getByText('Đã nối máy chủ').isVisible());
  });

  await step('the app started again needs no code, only its key', async () => {
    const before = doors.length;
    await app.close();
    app = await _electron.launch({ executablePath: electronPath, args: [...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), join(ROOT, 'apps/desktop'), `--data=${join(tmp, 'A')}`], env: { ...process.env, DISPLAY, HTTPS_PROXY: '', https_proxy: '', HTTP_PROXY: '', http_proxy: '' } });
    const ui = await until('the window', () => app.windows().find((w) => w.url().includes('/ui.html')));
    await until('in', () => ui.getByText('Đã nối máy chủ').isVisible());
    assert.equal(doors.length, before);
  });

  await step('mistakes while setting up: the app that is known goes on, or is back as soon as they are put right', async () => {
    const ui = app.windows().find((w) => w.url().includes('/ui.html'));
    const dropped = () => { for (const s of links) s.destroy(); links.clear(); };
    const back = () => until('back', () => links.size > 0 && ui.getByText('Đã nối máy chủ').isVisible(), 40_000);
    // The wrong application, and nothing of it at all.
    for (const wrong of ['d'.repeat(64), '']) {
      access.audience = wrong;
      dropped();
      await back();
      const cookie = `CF_Authorization=${randomUUID()}`;
      guests.set(cookie.split('=')[1], { token: passport(), ends: Date.now() + 60_000 });
      const said = await new Promise((ok) => ask(`${url}/`, { rejectUnauthorized: false, headers: { cookie } }, (r) => { let t = ''; r.on('data', (d) => (t += d)).on('end', () => ok([r.statusCode, t])); }).end());
      assert.equal(said[0], 403);
      assert.match(said[1], /ACCESS_AUD/);
    }
    access.audience = audience;
    // The step with the public paths left out: nothing gets through, and nobody is signed out by it.
    publicPaths = false;
    dropped();
    await until('gone', async () => !(await ui.getByText('Đã nối máy chủ').isVisible()));
    await sleep(3000);
    assert.equal(await ui.getByLabel('Mật khẩu').count(), 0, 'no sign-in form');
    publicPaths = true;
    await back();
  });

  let page;
  if (process.env.E2E_BROWSER === 'electron') {
    browser = await _electron.launch({ executablePath: electronPath, args: ['--no-sandbox', '--ignore-certificate-errors', shell(join(tmp, 'browser'))], env: { ...process.env, DISPLAY } });
    page = await browser.firstWindow();
  } else {
    browser = await chromium.launch({ executablePath: process.env.E2E_BROWSER ?? '/opt/pw-browsers/chromium', args: ['--no-sandbox'] });
    page = await (await browser.newContext({ ignoreHTTPSErrors: true })).newPage();
  }
  page.setDefaultTimeout(10_000);
  const typeCode = async () => {
    await page.locator('input[name=code]').fill(CODE);
    await page.getByRole('button', { name: 'Sign in' }).click();
  };
  await step('a browser: the code, the password, approval', async () => {
    lasts = 12;
    await page.goto(url);
    await typeCode();
    await page.getByLabel('Email').fill(EMAIL);
    await page.getByLabel('Mật khẩu', { exact: true }).fill(PASS);
    await page.locator('button.primary').click();
    await until('waits', async () => (await owner.devices()).some((d) => d.status === 'pending'));
    await approve('');
    await page.getByRole('heading', { name: 'Máy tính' }).waitFor();
  });
  await step('the day is over: the page says so, the code opens it again, and the approval stays', async () => {
    await sleep(12_500);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    // Whatever the person does next needs a new token at some time; opening the app again does at once.
    await page.reload();
    await page.getByText('Get a login code emailed to you').waitFor();
    lasts = 3600;
    await typeCode();
    await page.getByRole('heading', { name: 'Máy tính' }).waitFor();
    await page.getByText('Laptop').first().waitFor();
  });
  await step('a page left open says what to do when its pass is over', async () => {
    lasts = 6;
    guests.clear();
    await page.context().clearCookies();
    await page.goto(url);
    await typeCode();
    await page.getByRole('heading', { name: 'Máy tính' }).waitFor();
    await sleep(6500);
    await page.getByRole('button', { name: /^Điều khiển/ }).first().click();
    await page.getByRole('heading', { name: 'Xác nhận qua email' }).or(page.getByText('Mã qua email của Cloudflare đã hết hạn')).first().waitFor();
    const back = page.getByRole('button', { name: 'Về danh sách' });
    if (await back.isVisible()) await back.click();
    await page.getByRole('button', { name: 'Nhận mã' }).click();
    lasts = 3600;
    await typeCode();
    await page.getByRole('heading', { name: 'Máy tính' }).waitFor();
  });
} catch (e) {
  failed = true;
  console.log('FAIL', e.stack);
  for (const w of [...(app?.windows() ?? []), ...(browser?.contexts().flatMap((c) => c.pages()) ?? [])]) console.log('     ', w.url().slice(0, 60), await w.evaluate(() => document.body.innerText.slice(0, 500).replace(/\n+/g, ' | ')).catch((x) => x.message));
} finally {
  await Promise.race([Promise.allSettled([app?.close(), browser?.close(), server.close()]), sleep(5000)]);
  for (const p of procs.reverse()) p.kill();
  rmSync(tmp, { recursive: true, force: true });
}
console.log(failed ? 'FAILED' : 'All steps passed');
process.exit(failed ? 1 : 0);
