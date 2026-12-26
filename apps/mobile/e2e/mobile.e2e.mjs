/**
 * End-to-end test of the mobile app: real server, real simulated host, real WebRTC; touch input is synthesised through CDP.
 * Run after `npm run build` at the root:  npm run e2e -w @lremote/mobile
 * ORIGIN=https://localhost uses the Android app's origin; the default is the iOS app's origin.
 * SHOTS=<directory> saves a screenshot of every screen.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import electronPath from 'electron';
import { _electron } from 'playwright-core';

const here = import.meta.dirname;
const root = join(here, '../../..');
const { start } = await import(join(root, 'apps/server/dist/app.js'));
const { loadConfig } = await import(join(root, 'apps/server/dist/config.js'));
const tmp = mkdtempSync(join(tmpdir(), 'lremote-mobile-'));
const dist = join(tmp, 'dist');
const shots = process.env.SHOTS;
const origin = process.env.ORIGIN ?? 'capacitor://localhost';
if (shots) mkdirSync(shots, { recursive: true });
execFileSync(join(root, 'node_modules/.bin/vite'), ['build', '--mode', 'e2e', '--outDir', dist, '--emptyOutDir', '--logLevel', 'warn'], { cwd: join(here, '..'), stdio: 'inherit' });

let xvfb;
const display = 100 + (process.pid % 800);
if (process.platform === 'linux' && !process.env.DISPLAY) {
  xvfb = spawn('Xvfb', [`:${display}`, '-screen', '0', '1500x1200x24'], { stdio: 'ignore' });
  process.env.DISPLAY = `:${display}`;
  await new Promise((r) => setTimeout(r, 800));
}
const server = await start({ ...loadConfig({ PORT: '0', TUNNEL_PORT: '0' }), tunnelPort: 0, strangerTries: 0, dataDir: ':memory:', ipLimitScale: 100 });
/** The same server as seen through a tunnel, from the internet. */
const outside = `http://127.0.0.1:${server.tunnelPort}`;
const apps = [];
const launch = async (entry, ...args) => {
  const a = await _electron.launch({ executablePath: electronPath, args: [...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), entry, ...args] });
  apps.push(a);
  const page = await a.firstWindow();
  if (process.env.E2E_LOG) page.on('console', (m) => console.log(`[${args[0]}]`, m.text()));
  return [page, a];
};
const until = async (what, fn, ms = 15_000) => {
  const t = Date.now();
  let last;
  while (Date.now() - t < ms) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) { last = e; }
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`Timed out waiting for: ${what}${last ? ` (${last.message})` : ''}`);
};
let failed = 0;
const step = async (name, fn) => {
  try {
    const note = await fn();
    console.log(`ok   ${name}${note ? `: ${note}` : ''}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n     ${e.stack}`);
  }
};

try {
  const sim = (await launch(join(root, 'tools/simulator'), `--data=${join(tmp, 'sim')}`, `--server=${server.url}`, '--platform=windows', '--approve=off'))[0];
  await until('simulated host', () => sim.evaluate(() => window.sim?.client.link === 'online'));
  const st = () => sim.evaluate(() => window.sim.state());

  const [page, shell] = await launch(join(here, 'shell.cjs'), `--data=${join(tmp, 'phone')}`, `--dist=${dist}`, `--origin=${origin}`);
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  const cdp = await shell.context().newCDPSession(page);
  const size = async (width, height) => {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true, screenWidth: width, screenHeight: height });
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await page.waitForTimeout(250);
  };
  const dark = (v) => cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: v ? 'dark' : 'light' }] });
  const shot = async (name) => {
    if (!shots) return;
    await page.waitForTimeout(150);
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
    (await import('node:fs')).writeFileSync(join(shots, `${name}.png`), Buffer.from(data, 'base64'));
  };
  const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
  const swipe = async (from, to, { steps = 8, hold = 0, end = 80 } = {}) => {
    await touch('touchStart', from);
    if (hold) await page.waitForTimeout(hold);
    for (let i = 1; i <= steps; i++) {
      await touch('touchMove', from.map(([x, y], k) => [x + ((to[k][0] - x) * i) / steps, y + ((to[k][1] - y) * i) / steps]));
      await page.waitForTimeout(12);
    }
    await page.waitForTimeout(end);
    await touch('touchEnd', []);
  };
  const tap = async (...pts) => { await touch('touchStart', pts); await page.waitForTimeout(40); await touch('touchEnd', []); };
  /** Taps a button like a real finger, so that focus handling is tested too. */
  const press = async (name, scope = page) => {
    const el = scope.getByRole('button', { name, exact: true }).first();
    await el.scrollIntoViewIfNeeded();
    const b = await el.boundingBox();
    assert.ok(b, `button not found: ${name}`);
    await tap([b.x + b.width / 2, b.y + b.height / 2]);
    await page.waitForTimeout(80);
  };
  const stage = () => page.locator('.surface').boundingBox();
  /** Point on the phone's screen for x, y (0..1) on the remote. */
  const on = async (x, y) => {
    const s = await stage();
    const p = await page.evaluate(([x, y]) => view.toBox(x, y), [x, y]);
    return [s.x + p.x, s.y + p.y];
  };
  const centre = async () => { const s = await stage(); return [s.x + s.width / 2, s.y + s.height / 2]; };
  const near = (a, b, d = 0.02) => Math.abs(a.x - b[0]) < d && Math.abs(a.y - b[1]) < d;

  await size(390, 844);
  await until('sign-in screen', () => page.getByRole('button', { name: 'Đăng nhập' }).isVisible());
  await shot('01-sign-in');

  await step('a failed sign-in explains why', async () => {
    await page.getByLabel('Máy chủ').fill(server.url);
    await page.getByLabel('Email').fill('sim@lremote.local');
    const pass = page.locator('input[name=password]');
    await pass.fill('mật-khẩu-sai');
    await page.getByText('Mật khẩu đang có chữ có dấu').waitFor({ timeout: 2000 });
    await press('Hiện mật khẩu');
    assert.equal(await pass.getAttribute('type'), 'text');
    await shot('01b-show-password');
    await press('Hiện mật khẩu');
    assert.equal(await pass.getAttribute('type'), 'password');
    await press('Đăng nhập');
    await page.getByText('Email hoặc mật khẩu không đúng.').waitFor({ timeout: 5000 });
    await page.getByLabel('Máy chủ').fill('http://192.168.1.5:8787');
    await press('Đăng nhập');
    await page.getByText('Chỉ dùng https').waitFor({ timeout: 5000 });
    await page.getByLabel('Máy chủ').fill(outside);
    await press('Đăng nhập');
    await page.getByText('tạm không nhận thiết bị mới từ ngoài').waitFor({ timeout: 5000 });
    await shot('01c-pairing-closed');
    await page.getByLabel('Máy chủ').fill(server.url);
  });
  await step('signing in shows the approval code, matching the one on the computer', async () => {
    await page.locator('input[name=password]').fill('lremote-sim-2026');
    await press('Đăng nhập');
    await page.getByText('Duyệt thiết bị này').waitFor({ timeout: 8000 });
    const code = await until('code', async () => { const t = (await page.locator('.code').innerText()).replace(/\s+/g, ''); return t.length === 12 && t; });
    await shot('02-pending');
    const seen = await sim.evaluate(async () => {
      const c = window.sim.client;
      const d = (await c.devices()).find((x) => x.status === 'pending');
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`noidesk-code-v1\n${d.publicKey}`)));
      let n = hash.reduce((a, b) => (a << 8n) | BigInt(b), 0n), out = '';
      const abc = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
      for (let i = 0; i < 12; i++) { out += abc[Number(n % 30n)]; n /= 30n; }
      return { code: out, name: d.name, canHost: d.canHost };
    });
    assert.equal(seen.code, code);
    assert.equal(seen.canHost, false);
    await sim.evaluate(async () => { const c = window.sim.client; await c.approve((await c.devices()).find((x) => x.status === 'pending'), window.sim.password); });
    await page.getByText('Máy của bạn').waitFor({ timeout: 5000 });
  });
  await step('the list shows the online computer', async () => {
    await page.getByText('Simulator').waitFor({ timeout: 5000 });
    await page.getByText('Sẵn sàng').waitFor({ timeout: 5000 });
    await shot('03-devices');
  });
  await step('reopening the app stays signed in', async () => {
    await page.reload();
    await page.getByText('Sẵn sàng').waitFor({ timeout: 8000 });
  });

  const connect = async () => {
    const h = await page.locator('.host').first().boundingBox();
    await tap([h.x + 60, h.y + 30]);
    await until('picture', () => page.evaluate(() => window.session?.state === 'connected' && document.querySelector('video').videoWidth > 0));
    await until('info', () => page.evaluate(() => session.info?.displays.length === 2));
  };
  await step('opens a session and shows the gesture guide once', async () => {
    await connect();
    await shot('04-gestures');
    await press('Bắt đầu');
    await page.waitForTimeout(400);
    await shot('05-phone-session');
  });

  /** The arrow's tip sits on the remote cursor, and the arrow stays small at any zoom. */
  const checkArrow = async () => {
    const arrow = await page.locator('.arrow svg').boundingBox();
    const c = (await st()).cursor;
    const [ax, ay] = await on(c.x, c.y);
    const off = Math.hypot(arrow.x - ax, arrow.y - ay);
    assert.ok(off < 1.5, `the tip is ${off.toFixed(2)} px away from the remote cursor`);
    assert.ok(arrow.height > 13.9 && arrow.height < 20.1, `the arrow is ${arrow.height} px tall`);
  };
  await step('pointer mode: swipe moves the cursor, tap clicks', async () => {
    const [x, y] = await centre();
    await swipe([[x, y]], [[x + 60, y + 30]]);
    const s = await until('cursor', async () => { const v = await st(); return v.cursor.x > 0.6 && v.cursor.y > 0.55 && v; });
    assert.equal(s.clicks, 0);
    await page.waitForTimeout(400);
    const flash = page.evaluate(() => new Promise((done) => {
      const el = document.querySelector('.arrow');
      let from = 0;
      new MutationObserver((_, o) => {
        if (el.classList.contains('down')) from ||= performance.now();
        else if (from) { o.disconnect(); done(performance.now() - from); }
      }).observe(el, { attributes: true, attributeFilter: ['class'] });
    }));
    await tap([x, y]);
    await until('click', async () => (await st()).clicks === 1);
    const lit = await flash;
    assert.ok(lit >= 100, `the arrow flashed for only ${lit} ms`);
    assert.ok(near((await st()).cursor, [s.cursor.x, s.cursor.y]), 'the click must land at the cursor, not under the finger');
    await checkArrow();
  });
  await step('two fingers: right click and scroll', async () => {
    await page.waitForTimeout(500);
    const [x, y] = await centre();
    await tap([x - 30, y], [x + 30, y]);
    await until('right click', async () => (await st()).clicks === 2);
    const before = (await st()).scroll;
    await swipe([[x - 30, y + 80], [x + 30, y + 80]], [[x - 30, y - 40], [x + 30, y - 40]]);
    await until('scroll down', async () => (await st()).scroll - before > 100);
  });
  await step('hold and swipe drags', async () => {
    await page.waitForTimeout(500);
    const [x, y] = await centre();
    await touch('touchStart', [[x, y]]);
    await until('button held', async () => (await st()).buttons.includes(0));
    const a = (await st()).cursor;
    for (let i = 1; i <= 5; i++) { await touch('touchMove', [[x - i * 8, y]]); await page.waitForTimeout(12); }
    await until('dragging', async () => { const v = await st(); return v.buttons.includes(0) && v.cursor.x < a.x - 0.08; });
    await touch('touchEnd', []);
    await until('release', async () => (await st()).buttons.length === 0);
  });
  await step('pinch zoom keeps the cursor in place', async () => {
    const [x, y] = await centre();
    await swipe([[x - 20, y], [x + 20, y]], [[x - 120, y], [x + 120, y]], { steps: 14 });
    const z = await page.evaluate(() => view.zoom);
    assert.ok(z > 2.5, `zoom ${z}`);
    await shot('06-zoom');
    await page.waitForTimeout(400);
    const n = (await st()).clicks;
    await tap([x, y]);
    await until('click while zoomed', async () => (await st()).clicks === n + 1);
    await checkArrow();
  });

  await step('on-screen keyboard: Telex rewrites, delete, Enter', async () => {
    await press('Bàn phím');
    await until('field focused', () => page.evaluate(() => document.activeElement?.className === 'field'));
    await size(390, 510); // the on-screen keyboard covers the bottom
    await shot('07-keyboard');
    // A real input method replaces the whole word while composing; imeSetComposition does exactly that.
    for (const w of ['t', 'ti', 'tie', 'tiê', 'tiên', 'tiêng', 'tiếng']) await cdp.send('Input.imeSetComposition', { text: w, selectionStart: w.length, selectionEnd: w.length });
    await cdp.send('Input.insertText', { text: 'tiếng' });
    await cdp.send('Input.insertText', { text: ' ' });
    for (const w of ['V', 'Vi', 'Vie', 'Viê', 'Viêt', 'Việt']) await cdp.send('Input.imeSetComposition', { text: w, selectionStart: w.length, selectionEnd: w.length });
    await cdp.send('Input.insertText', { text: 'Việt' });
    await until('text on the host', async () => (await st()).text === 'tiếng Việt');
    await page.keyboard.press('Backspace');
    await until('deleted', async () => (await st()).text === 'tiếng Việ');
    await cdp.send('Input.insertText', { text: 't' });
    for (let i = 0; i < 3; i++) await page.keyboard.press('Enter');
    await until('text', async () => (await st()).text === 'tiếng Việt');
    assert.equal((await st()).keys.length, 0);
    for (let i = 0; i < 12; i++) await page.keyboard.press('Backspace');
    await until('all deleted after a field reset', async () => (await st()).text === '');
  });
  const logged = [];
  sim.on('console', (m) => { const k = /^SIM input (.*)$/.exec(m.text()); if (k) logged.push(JSON.parse(k[1])); });
  const keysSent = () => logged.filter((e) => e.t === 'k').map((e) => (e.d ? '+' : '-') + e.c).join(' ');
  await step('Ctrl then C sends Ctrl+C and the keyboard stays open', async () => {
    logged.length = 0;
    await press('Ctrl');
    assert.equal(await page.getByRole('button', { name: 'Ctrl', exact: true }).getAttribute('aria-pressed'), 'true');
    await cdp.send('Input.insertText', { text: 'c' });
    await until('combination', () => keysSent() === '+ControlLeft +KeyC -KeyC -ControlLeft');
    assert.equal(await page.getByRole('button', { name: 'Ctrl', exact: true }).getAttribute('aria-pressed'), 'false');
    logged.length = 0;
    await press('Mũi tên lên');
    await until('arrow key', () => keysSent() === '+ArrowUp -ArrowUp');
    assert.equal(await page.evaluate(() => document.activeElement?.className), 'field');
    // Tapping Alt twice holds it: press Tab repeatedly to pick a window, tap once more to release.
    logged.length = 0;
    for (const k of ['Alt', 'Alt', 'Tab', 'Tab']) await press(k);
    await until('Alt held', async () => (await st()).keys.includes('AltLeft'));
    await press('Alt');
    await until('Alt held, Tab twice', () => keysSent() === '+AltLeft +Tab -Tab +Tab -Tab -AltLeft');
    logged.length = 0;
    await press('Tổ hợp phím');
    await shot('07b-combinations');
    await press('Hiện màn hình nền');
    await until('Win D', () => keysSent() === '+MetaLeft +KeyD -KeyD -MetaLeft');
    await press('Tổ hợp phím');
    logged.length = 0;
    await page.keyboard.press('Control+KeyV');
    await page.keyboard.press('ArrowLeft');
    await until('physical keyboard', () => keysSent() === '+ControlLeft +KeyV -KeyV -ControlLeft +ArrowLeft -ArrowLeft');
    await press('Cất bàn phím');
    await size(390, 844);
    await until('toolbar back', () => page.getByRole('button', { name: 'Ngắt' }).isVisible());
  });
  await step('shortcut panel', async () => {
    logged.length = 0;
    await press('Phím tắt');
    await shot('08-shortcuts');
    await page.getByRole('button', { name: /^Đổi cửa sổ/ }).click();
    await until('Alt Tab', () => keysSent() === '+AltLeft +Tab -Tab -AltLeft');
  });
  await step('compose, then send', async () => {
    await press('Thêm');
    await shot('09-more');
    await press('Soạn cả đoạn rồi gửi');
    await page.getByLabel('Nội dung gửi').fill('Xin chào, đây là đoạn dài');
    await press('Gửi');
    await until('text', async () => (await st()).text.endsWith('Xin chào, đây là đoạn dài'));
  });
  await step('receives the remote clipboard', async () => {
    await sim.evaluate(() => window.sim.agent.pushClipboard('chữ từ máy tính'));
    await page.getByText('Máy kia vừa chép chữ').waitFor({ timeout: 4000 });
  });
  await step('switches displays', async () => {
    await press('Màn hình');
    await shot('10-displays');
    await page.getByRole('button', { name: /^Display 2/ }).click();
    await until('display 2', async () => (await st()).shown === 'sim-2');
    await until('info', () => page.evaluate(() => session.info.active === 'sim-2'));
  });

  await step('landscape and tablet layouts', async () => {
    await size(844, 390);
    await shot('11-landscape');
    const bar = await page.locator('.bar').boundingBox();
    assert.ok(bar.x > 700 && bar.height > 300, 'the toolbar must sit on the right');
    for (const b of await page.locator('.bar button').all()) { const r = await b.boundingBox(); assert.ok(r.y >= 0 && r.y + r.height <= 390, 'a button overflows'); }
    await size(1180, 820);
    await shot('12-tablet');
    const s = await stage();
    assert.ok(s.width > 1100 && s.height > 700);
  });
  await step('touch mode: tap clicks in place, hold right-clicks, swipe drags', async () => {
    await press('Chuột');
    await page.waitForTimeout(500);
    await tap(await on(0.2, 0.3));
    await until('click in place', async () => near((await st()).cursor, [0.2, 0.3]));
    await page.waitForTimeout(800);
    logged.length = 0;
    await touch('touchStart', [await on(0.7, 0.6)]);
    await until('right button', () => logged.some((e) => e.t === 'b' && e.b === 2 && e.d));
    await touch('touchEnd', []);
    await page.waitForTimeout(400);
    logged.length = 0;
    await swipe([await on(0.3, 0.3)], [await on(0.6, 0.5)], { hold: 90 });
    await until('drag', () => logged.filter((e) => e.t === 'b').length === 2);
    const [a, b] = logged.filter((e) => e.t === 'b');
    assert.ok(a.d && near(a, [0.3, 0.3]) && !b.d && near(b, [0.6, 0.5]), JSON.stringify([a, b]));
  });

  await step('back asks before disconnecting; Disconnect returns to the list', async () => {
    await page.evaluate(() => goBack());
    await page.getByText('Ngắt điều khiển?').waitFor({ timeout: 2000 });
    await page.evaluate(() => goBack());
    await until('dialog closed, session alive', async () => !(await page.getByText('Ngắt điều khiển?').isVisible()) && page.evaluate(() => session.state === 'connected'));
    await press('Ngắt');
    await page.getByText('Máy của bạn').waitFor({ timeout: 4000 });
    await until('host idle', async () => !(await st()).controlled);
    await shot('13-tablet-devices');
  });
  await step('explains a disconnect by the host and can reconnect', async () => {
    await size(390, 844);
    await page.waitForTimeout(300);
    await connect();
    await sim.evaluate(() => window.sim.agent.stop());
    await page.getByText('Người ở máy kia đã ngắt phiên.').waitFor({ timeout: 4000 });
    await shot('14-ended');
    await press('Kết nối lại');
    await until('reconnected', () => page.evaluate(() => session.state === 'connected'));
  });
  await step('backgrounding releases all keys; reopening reconnects', async () => {
    // The way for keys opens a moment after the connection.
    await until('ready for keys', () => page.evaluate(() => !!session.info));
    await page.evaluate(() => session.key('ShiftLeft', true));
    await until('key held', async () => (await st()).keys.includes('ShiftLeft'));
    await page.evaluate(() => { Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
    await until('keys released', async () => (await st()).keys.length === 0);
    // If the session drops during sleep, reopening the app reconnects.
    const old = await page.evaluate(() => { session.finish('link-failed'); return session.id; });
    await sim.evaluate(() => window.sim.agent.stop());
    await page.evaluate(() => { delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); });
    await until('automatic reconnect', () => page.evaluate((o) => session.id !== o && session.state === 'connected', old));
  });
  await step('dark theme', async () => {
    await press('Ngắt');
    await dark(true);
    await shot('15-dark');
    await dark(false);
  });
  await step('approves another device from the phone', async () => {
    await sim.evaluate(async (serverUrl) => {
      const C = window.sim.client.constructor;
      const mem = { v: null, load: async () => mem.v, save: async (x) => void (mem.v = x), clear: async () => void (mem.v = null) };
      window.extra = new C({ store: mem });
      await extra.login({ serverUrl, email: 'sim@lremote.local', password: 'lremote-sim-2026', name: 'Laptop mới', platform: 'mac', canHost: true });
    }, server.url);
    await page.getByText('Laptop mới xin vào tài khoản').waitFor({ timeout: 5000 });
    assert.ok(await page.getByText('mà không phải hỏi lại').isVisible(), 'approval must state what it grants');
    await shot('16-approve-device');
    await page.locator('input[name=password]').fill('lremote-sim-2026');
    await press('Duyệt');
    await until('approved', () => sim.evaluate(async () => (await extra.reloadMe()).device.status === 'approved'));
    await page.getByText('Laptop mới').waitFor({ timeout: 4000 });
  });
  await step('after too many wrong passwords from the internet, lets in one new device from there, then hides behind its approval card', async () => {
    const login = () => sim.evaluate(async (serverUrl) => {
      const C = window.sim.client.constructor;
      const mem = { v: null, load: async () => mem.v, save: async (x) => void (mem.v = x), clear: async () => void (mem.v = null) };
      try {
        await new C({ store: mem }).login({ serverUrl, email: 'sim@lremote.local', password: 'lremote-sim-2026', name: 'Máy ở xa', platform: 'windows', canHost: true });
        return 'ok';
      } catch (e) { return e.code; }
    }, outside);
    assert.equal(await login(), 'pairing_closed');
    await press('Thêm thiết bị');
    await page.locator('input[name=password]').fill('lremote-sim-2026');
    await press('Cho thiết bị mới vào từ internet, 10 phút');
    await page.getByText(/đăng nhập được tới \d\d:\d\d/).waitFor({ timeout: 4000 });
    await shot('17-add-device');
    assert.equal(await login(), 'ok');
    await page.getByText('Máy ở xa xin vào tài khoản').waitFor({ timeout: 5000 });
    assert.equal(await page.getByRole('dialog').count(), 0, 'the sheet must not cover the approval card');
    await press('Từ chối');
    assert.equal(await login(), 'pairing_closed', 'the door closes after one device');
  });
  await step('a revoked device returns to the sign-in screen', async () => {
    await sim.evaluate(async () => { const c = window.sim.client; await c.revoke((await c.devices()).find((d) => !d.canHost && d.status === 'approved').id, window.sim.password); });
    await page.getByRole('button', { name: 'Đăng nhập' }).waitFor({ timeout: 5000 });
  });
  await step('no console errors', () => assert.deepEqual(problems.filter((p) => !/401|403|status of/.test(p)), []));
} finally {
  await Promise.all(apps.map((a) => a.close().catch(() => undefined)));
  await server.close();
  xvfb?.kill();
  rmSync(tmp, { recursive: true, force: true });
}
console.log(failed ? `\n${failed} steps failed` : '\nAll steps passed');
process.exit(failed ? 1 : 0);
