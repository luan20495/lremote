/**
 * Tests the web app in a real browser against the real server and the simulated host.
 * Run: npm run build && npm run e2e -w @lremote/web
 * Browser: E2E_BROWSER=/path/to/chromium; empty uses the installed Chrome. E2E_ENGINE=firefox|webkit changes the engine.
 * E2E_BROWSER=electron runs the page in Electron. E2E_SHOTS=<folder> saves screenshots.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as playwright from 'playwright-core';
import electronPath from 'electron';
import { start } from '../../server/dist/app.js';
import { loadConfig } from '../../server/dist/config.js';
import { codeAt, stepAt } from '../../server/dist/second.js';

const root = join(import.meta.dirname, '../../..');
const tmp = mkdtempSync(join(tmpdir(), 'lremote-web-'));
const shots = process.env.E2E_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const sandbox = process.getuid?.() === 0 ? ['--no-sandbox'] : [];
let xvfb;
if (process.platform === 'linux' && !process.env.DISPLAY) {
  const display = `:${100 + (process.pid % 400)}`;
  xvfb = spawn('Xvfb', [display, '-screen', '0', '1400x900x24'], { stdio: 'ignore' });
  process.env.DISPLAY = display;
  await new Promise((r) => setTimeout(r, 800));
}
const EMAIL = 'sim@lremote.local';
const PASS = 'lremote-sim-2026';
const serve = (extra = {}) => start({ ...loadConfig({ PORT: '0', WEB_DIR: join(import.meta.dirname, '../dist') }), dataDir: ':memory:', ipLimitScale: 100, ...extra });
const server = await serve();
const closers = [];
const until = async (what, fn, ms = 8000) => {
  const t = Date.now();
  let last;
  while (Date.now() - t < ms) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out: ${what}${last ? ` (${last.message})` : ''}`);
};
let failed = 0;
const step = async (name, fn) => {
  const t = Date.now();
  try {
    const note = await fn();
    console.log(`ok   ${name}${note ? `: ${note}` : ''} (${Date.now() - t} ms)`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n     ${e.stack}`);
    if (shots) await page?.screenshot({ path: join(shots, `failure-${failed}.png`) }).catch(() => undefined);
  }
};

let page;
let version;
let newPage;
const electron = process.env.E2E_BROWSER === 'electron';
const engine = process.env.E2E_ENGINE ?? 'chromium';
if (electron) {
  const dir = join(tmp, 'shell');
  mkdirSync(dir);
  writeFileSync(join(dir, 'package.json'), '{"main":"main.cjs"}');
  writeFileSync(join(dir, 'main.cjs'), "const {app,BrowserWindow}=require('electron');app.setPath('userData',__dirname+'/data');app.whenReady().then(()=>new BrowserWindow({width:1280,height:860,useContentSize:true}).loadURL('about:blank'))");
  const app = await playwright._electron.launch({ executablePath: electronPath, args: [...sandbox, dir] });
  closers.push(() => app.close());
  version = `Electron, Chromium ${await app.evaluate(() => process.versions.chrome)}`;
  const first = await app.firstWindow();
  newPage = async () => first;
} else {
  const browser = await playwright[engine].launch({
    ...(process.env.E2E_BROWSER ? { executablePath: process.env.E2E_BROWSER } : engine === 'chromium' ? { channel: 'chrome' } : {}),
    args: engine === 'chromium' ? sandbox : [],
    // Without it Chromium on Linux drops names with accents.
    env: { ...process.env, LC_ALL: 'C.UTF-8' },
  });
  closers.push(() => browser.close());
  version = `${engine} ${browser.version()}`;
  newPage = async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'vi-VN', ...(engine === 'chromium' ? { permissions: ['clipboard-read', 'clipboard-write'] } : {}) });
    return ctx.newPage();
  };
}
console.log(`Browser: ${version}\n`);

const watch = (p, sink) => {
  p.on('pageerror', (e) => sink.push(e.message));
  p.on('console', (m) => m.type() === 'error' && sink.push(m.text()));
};
const launchSim = async (name, extra = [], url = server.url) => {
  const app = await playwright._electron.launch({ executablePath: electronPath, args: [...sandbox, join(root, 'tools/simulator'), `--data=${join(tmp, `sim-${closers.length}-${Math.random().toString(36).slice(2)}`)}`, `--server=${url}`, `--name=${name}`, ...extra] });
  closers.push(() => app.close());
  const p = await app.firstWindow();
  if (process.env.E2E_LOG) p.on('console', (m) => console.log(`[${name}]`, m.text()));
  await until(`${name} ready`, () => p.evaluate(() => window.sim?.client.link === 'online'));
  return { app, page: p, state: () => p.evaluate(() => window.sim.state()) };
};
const shot = (name) => (shots ? page.screenshot({ path: join(shots, `${name}.png`) }) : undefined);
const see = (text, opts) => page.getByText(text, opts).first().waitFor();
const button = (name, exact = true) => page.getByRole('button', { name, exact });
const signIn = async (name, password = PASS) => {
  await page.getByLabel('Email').fill(EMAIL);
  await page.getByLabel('Mật khẩu', { exact: true }).fill(password);
  if (name) await page.getByLabel('Tên trình duyệt này').fill(name);
  await page.locator('button.primary').click();
};
const confirmWith = (password) => page.locator('dialog').getByLabel('Mật khẩu của tài khoản', { exact: true }).fill(password);
const approve = async () => {
  await confirmWith(PASS);
  await button('Mã khớp, duyệt').click();
  await page.locator('dialog').waitFor({ state: 'detached' });
};
const pixel = () => page.evaluate(() => {
  const v = document.querySelector('video');
  if (!v?.videoWidth) return null;
  const k = new OffscreenCanvas(v.videoWidth, v.videoHeight).getContext('2d');
  k.drawImage(v, 0, 0);
  return { w: v.videoWidth, h: v.videoHeight, rgb: [...k.getImageData(v.videoWidth - 20, v.videoHeight - 20, 1, 1).data.slice(0, 3)] };
});
const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 30);
const box = () => page.evaluate(() => {
  const v = document.querySelector('video');
  const r = v.getBoundingClientRect();
  const k = Math.min(r.width / v.videoWidth, r.height / v.videoHeight);
  return { x: r.x + (r.width - v.videoWidth * k) / 2, y: r.y + (r.height - v.videoHeight * k) / 2, w: v.videoWidth * k, h: v.videoHeight * k };
});
const at = async (x, y) => {
  const b = await box();
  return [b.x + b.w * x, b.y + b.h * y];
};
const errors = [];

/** Emulated iPhone: touch screen with multi-finger input over CDP. The real keyboard and Safari need a real device. */
async function touchSteps() {
  const web = page;
  const ctx = await web.context().browser().newContext({ viewport: { width: 402, height: 760 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true, locale: 'vi-VN',
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0.0.0 Mobile/15E148 Safari/604.1' });
  page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  watch(page, errors);
  // Safari may refuse wss to a self-signed certificate, so all touch steps run over the HTTPS fallback channel.
  await page.addInitScript(() => {
    window.wsTried = 0;
    // iPhone has no requestFullscreen for web pages.
    Object.defineProperty(Document.prototype, 'fullscreenEnabled', { get: () => false });
    delete Element.prototype.requestFullscreen;
    window.WebSocket = class extends EventTarget {
      readyState = 0;
      constructor() {
        super();
        window.wsTried++;
        setTimeout(() => { this.readyState = 3; this.onerror?.(new Event('error')); this.onclose?.(new CloseEvent('close', { code: 1006 })); }, 20);
      }
      close() {}
      send() {}
    };
  });
  const channel = [];
  page.on('request', (r) => r.url().includes('/api/v1/channel') && channel.push(r.url()));
  const cdp = await ctx.newCDPSession(page);
  const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
  const swipe = async (from, to, { steps = 10, hold = 0 } = {}) => {
    await touch('touchStart', from);
    if (hold) await page.waitForTimeout(hold);
    for (let i = 1; i <= steps; i++) {
      await touch('touchMove', from.map(([x, y], k) => [x + ((to[k][0] - x) * i) / steps, y + ((to[k][1] - y) * i) / steps]));
      await page.waitForTimeout(12);
    }
    await touch('touchEnd', []);
  };
  const tap = async (...pts) => { await touch('touchStart', pts); await page.waitForTimeout(40); await touch('touchEnd', []); };
  const center = () => page.locator('.stage').evaluate((el) => { const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
  const sim = sims.main;
  /** Finds keys by what a screen reader says; the middle of each. */
  const keysOf = async (kb) => {
    const all = await kb.evaluate((el) => Object.fromEntries([...el.querySelectorAll('button')].map((b) => { const r = b.getBoundingClientRect(); return [b.getAttribute('aria-label'), [r.x + r.width / 2, r.y + r.height / 2]]; })));
    return (name) => all[name] ?? assert.fail(`no key ${name}`);
  };
  /** Key events as they reach the host. */
  const inputLog = () => {
    const list = [];
    const on = (m) => { if (!m.text().startsWith('SIM input')) return; const e = JSON.parse(m.text().slice(10)); if (e.t === 'k') list.push(`${e.d ? '+' : '-'}${e.c}`); };
    sims.now.page.on('console', on);
    return { list, expect: async (what) => { const n = what.split(' ').length; await until(what, () => list.length >= n); assert.equal(list.splice(0).join(' '), what); }, take: () => list.splice(0).join(' '), has: (c) => list.includes(`+${c}`), stop: () => sims.now.page.off('console', on) };
  };
  const noField = () => page.evaluate(() => !document.activeElement.matches('input, textarea, select, [contenteditable]'));
  /** The whole keyboard is on screen and no legend is cut off. */
  const inside = async (kb) => {
    const r = await kb.evaluate((el) => {
      const b = el.getBoundingClientRect();
      const keys = [...el.querySelectorAll('[data-k]')];
      return { height: Math.round(b.height), out: b.left < 0 || b.right > innerWidth + 0.5 || b.bottom > innerHeight + 0.5, narrow: Math.round(Math.min(...keys.map((k) => k.offsetWidth))),
        cut: keys.filter((k) => { const s = k.firstElementChild; return s.scrollWidth > s.clientWidth || s.scrollHeight > s.clientHeight; }).map((k) => k.getAttribute('aria-label')) };
    });
    assert.ok(!r.out, 'the keyboard leaves the screen');
    assert.deepEqual(r.cut, [], 'legends cut off');
    return r;
  };
  sims.now = sim;
  const settle = () => page.waitForTimeout(700); // Lets the double-tap window expire between steps.

  await step('touch: device name, show password, accented password warning', async () => {
    await page.goto(server.url);
    assert.equal(await page.getByLabel('Tên trình duyệt này').inputValue(), 'Chrome trên iPhone');
    await page.getByLabel('Email').fill(EMAIL);
    await page.getByLabel('Mật khẩu', { exact: true }).fill('mật khẩu');
    await see('tắt bộ gõ tiếng Việt', { exact: false });
    await button('Hiện mật khẩu').click();
    assert.equal(await page.getByLabel('Mật khẩu', { exact: true }).getAttribute('type'), 'text');
    await shot('20-iphone-password');
    await button('Ẩn mật khẩu').click();
    assert.equal(await page.getByLabel('Mật khẩu', { exact: true }).getAttribute('type'), 'password');
    await signIn();
    await see('Chờ duyệt trình duyệt này');
    await sim.page.evaluate(async () => sim.client.approve((await sim.client.devices()).find((x) => x.status === 'pending'), sim.password));
    await button('Điều khiển Host A').waitFor();
    await shot('21-iphone-devices');
    assert.ok(channel.length > 0 && (await page.evaluate(() => window.wsTried)) > 0, 'must use the fallback channel');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the page overflows horizontally');
  });

  await step('phone layout: finger-sized targets, readable colours, nothing cut off from 320 px, sheets close three ways', async () => {
    const dialog = page.locator('dialog');
    const check = async (where) => {
      const bad = await page.evaluate(() => {
        const top = document.querySelector('dialog') ?? document.body;
        const px = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
        const rgb = (list) => { px.fillStyle = '#fff'; px.fillRect(0, 0, 1, 1); for (const c of list) { px.fillStyle = c; px.fillRect(0, 0, 1, 1); } return [...px.getImageData(0, 0, 1, 1).data].slice(0, 3); };
        const lum = (c) => c.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
        const out = [];
        if (document.documentElement.scrollWidth > innerWidth || top.scrollWidth > top.clientWidth) out.push('overflows sideways');
        for (const b of top.querySelectorAll('button')) {
          const q = b.getBoundingClientRect();
          if (q.width < 44 || q.height < 44) out.push(`${b.ariaLabel ?? b.textContent} is ${Math.round(q.width)}×${Math.round(q.height)}`);
        }
        for (const el of top.querySelectorAll('*')) {
          if (![...el.childNodes].some((n) => n.nodeType === 3 && n.data.trim()) || !el.getClientRects().length || el.closest(':disabled')) continue;
          const back = [];
          for (let p = el; p; p = p.parentElement) back.unshift(getComputedStyle(p).backgroundColor);
          const [a, z] = [lum(rgb(back)), lum(rgb([...back, getComputedStyle(el).color]))];
          const ratio = (Math.max(a, z) + 0.05) / (Math.min(a, z) + 0.05);
          if (ratio < 4.5) out.push(`"${el.textContent}" has contrast ${ratio.toFixed(1)}`);
        }
        return out;
      });
      assert.deepEqual(bad, [], where);
    };
    const wide = page.viewportSize();
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme });
      for (const width of [320, 402]) {
        const at = (name) => `${name}, ${colorScheme}, ${width} px`;
        await page.setViewportSize({ width, height: 700 });
        await check(at('list'));
        for (const name of ['Thêm thiết bị', 'Tài khoản', 'Lịch sử', 'Chi tiết Host A']) {
          await button(name).tap();
          await dialog.waitFor();
          if (name === 'Thêm thiết bị') await page.locator('summary').tap();
          if (name === 'Lịch sử') await page.locator('dialog time').first().waitFor();
          await page.waitForTimeout(350);
          await check(at(name));
          await button('Đóng').tap();
          await dialog.waitFor({ state: 'detached' });
        }
      }
    }
    await page.setViewportSize(wide);
    // Leaving a device leads back to the list it was opened from.
    await page.getByRole('button', { name: /^Thiết bị khác/ }).tap();
    await button('Chi tiết Chrome trên iPhone').tap();
    await page.getByRole('heading', { name: 'Chi tiết' }).waitFor();
    assert.equal(await button('Thu hồi thiết bị').count(), 0, 'this browser signs out instead');
    await page.keyboard.press('Escape');
    await page.getByRole('heading', { name: 'Thiết bị khác' }).waitFor();
    await page.waitForTimeout(350);
    await page.touchscreen.tap(200, 20);
    await dialog.waitFor({ state: 'detached' });
  });

  await step('touch: guide on first use, swipe moves the cursor, tap clicks', async () => {
    await button('Điều khiển Host A').tap();
    await until('picture', async () => (await page.locator('.cover').count()) === 0 && (await pixel()));
    await button('Bắt đầu').waitFor();
    await shot('22-iphone-guide');
    await button('Bắt đầu').tap();
    const [x, y] = await center();
    const c0 = (await sim.state()).clicks;
    await swipe([[x, y]], [[x + 60, y + 20]]);
    const st = await until('cursor', async () => { const v = await sim.state(); return v.cursor.x > 0.55 && v.cursor.y > 0.5 && v; });
    assert.equal(st.clicks, c0);
    await tap([x - 100, y - 60]);
    await until('click', async () => (await sim.state()).clicks === c0 + 1);
    const after = (await sim.state()).cursor;
    assert.ok(Math.abs(after.x - st.cursor.x) < 0.02, 'a tap must not drag the cursor');
    await settle();
  });

  await step('touch: two-finger right click, two-finger scroll, hold to drag, double tap', async () => {
    const [x, y] = await center();
    const log = [];
    const onLog = (m) => m.text().startsWith('SIM input') && log.push(JSON.parse(m.text().slice(10)));
    sim.page.on('console', onLog);
    await tap([x - 30, y], [x + 30, y]);
    await until('right click', () => log.some((e) => e.t === 'b' && e.b === 2 && !e.d));
    await settle();
    const s0 = (await sim.state()).scroll;
    await swipe([[x - 30, y + 60], [x + 30, y + 60]], [[x - 30, y - 60], [x + 30, y - 60]]);
    await until('scrolled down', async () => (await sim.state()).scroll > s0 + 50);
    await settle();
    log.length = 0;
    await swipe([[x, y]], [[x - 80, y]], { hold: 550 });
    await until('drag', () => log.filter((e) => e.t === 'b').length === 2);
    const [d, u] = log.filter((e) => e.t === 'b');
    assert.ok(d.d && !u.d && d.x - u.x > 0.1, JSON.stringify([d, u]));
    await settle();
    log.length = 0;
    await tap([x, y]);
    await page.waitForTimeout(60);
    await tap([x, y]);
    await until('double click', () => log.filter((e) => e.t === 'b' && e.b === 0 && e.d).length === 2);
    sim.page.off('console', onLog);
    await settle();
  });

  await step('touch: pinch zoom keeps coordinates right, touch mode clicks the spot touched', async () => {
    const [x, y] = await center();
    const w0 = (await box()).w;
    await swipe([[x - 30, y], [x + 30, y]], [[x - 110, y], [x + 110, y]]);
    const zoomed = await until('zoomed', async () => { const b = await box(); return b.w > w0 * 1.8 && b; });
    await button('Chuột: đang bật, đổi sang cảm ứng').tap();
    await settle();
    const target = [x + 70, y - 40];
    await tap(target);
    const want = { x: (target[0] - zoomed.x) / zoomed.w, y: (target[1] - zoomed.y) / zoomed.h };
    await until('right spot', async () => { const { cursor } = await sim.state(); return Math.abs(cursor.x - want.x) < 0.01 && Math.abs(cursor.y - want.y) < 0.01; });
    await shot('23-iphone-zoom');
    await button('Thêm').tap();
    await shot('24-iphone-more');
    await button('Thu hình về vừa màn hình').tap();
    await until('fits the stage', async () => Math.abs((await box()).w - w0) < 2);
    await button('Cảm ứng: đang bật, đổi sang chuột').tap();
  });

  await step('touch: files from the menu, with a button to keep what came', async () => {
    await button('Thêm').click();
    await button('Gửi và nhận file').click();
    const panel = page.getByRole('group', { name: 'Gửi và nhận file' });
    await page.evaluate(() => { navigator.canShare = () => true; navigator.share = async (x) => { window.shared = [x.files[0].name, x.files[0].size]; }; });
    await panel.getByRole('button', { name: 'Lấy file từ máy kia' }).click();
    await panel.getByRole('button', { name: 'Lưu', exact: true }).click();
    assert.deepEqual(await until('shared', () => page.evaluate(() => window.shared)), ['từ máy kia.bin', 300_000]);
    const small = await panel.locator('button').evaluateAll((l) => l.filter((b) => b.offsetHeight < 32).map((b) => b.innerText));
    assert.deepEqual(small, []);
    await shot('24b-iphone-files');
    await panel.getByRole('button', { name: 'Xoá các dòng đã xong' }).click();
    await button('Thêm').click();
    await button('Thêm').click();
    await settle();
  });
  await step('touch: small pointer with its tip on the click point at every zoom; a quick rolling tap still clicks', async () => {
    const portrait = page.viewportSize();
    await page.setViewportSize({ width: 874, height: 340 });
    await page.waitForTimeout(400);
    const [x, y] = await center();
    const seen = [];
    for (const zoom of [0, 1, 2]) {
      if (zoom) await swipe([[x - 40, y], [x + 40, y]], [[x - 110, y], [x + 110, y]]);
      await settle();
      const c0 = (await sim.state()).clicks;
      await swipe([[x, y]], [[x + 15, y + 12]]);
      await settle();
      // 11 px of drift within 60 ms: a fingertip rolling, not a swipe.
      await swipe([[x, y]], [[x + 11, y]], { steps: 4 });
      const st = await until(`click at zoom ${zoom}`, async () => { const v = await sim.state(); return v.clicks === c0 + 1 && v; });
      const b = await box();
      const r = await page.locator('.arrow svg').evaluate((el) => { const q = el.getBoundingClientRect(); return { x: q.x, y: q.y, h: q.height }; });
      const off = Math.hypot(r.x - (b.x + st.cursor.x * b.w), r.y - (b.y + st.cursor.y * b.h));
      assert.ok(off < 1.5, `tip is ${off.toFixed(2)} px away from the click`);
      assert.ok(r.h >= 13.9 && r.h <= 20.1, `pointer is ${r.h} px tall`);
      seen.push(`${(b.h).toFixed(0)} px picture, ${r.h.toFixed(1)} px pointer, ${off.toFixed(2)} px off`);
      await shot(`32-iphone-pointer-${zoom}`);
      await settle();
    }
    await button('Mở thanh công cụ').tap();
    await button('Thêm').tap();
    await button('Thu hình về vừa màn hình').tap();
    await page.setViewportSize(portrait);
    await page.waitForTimeout(400);
    return seen.join('; ');
  });

  await step('own keyboard, upright iPhone, Windows: no text field, every fast tap arrives, shortcuts, repeat', async () => {
    const before = (await sim.state()).text;
    const w0 = (await box()).w;
    await button('Bàn phím').tap();
    const kb = page.getByRole('group', { name: 'Bàn phím Windows' });
    await kb.waitFor();
    assert.ok(await noField(), 'a focused text field would open the phone keyboard and its strip');
    await page.waitForTimeout(200);
    assert.ok(Math.abs((await box()).w - w0) < 1, 'the picture keeps its size');
    const h = await kb.evaluate((el) => el.offsetHeight);
    await shot('40-iphone-windows');
    const key = await keysOf(kb);
    const log = inputLog();
    // 60 taps, two thumbs overlapping: each key goes down before the previous one is up.
    const words = 'thequickbrownfoxjumpsoverthelazydogpackmyboxwithfivedozenjugs';
    const t0 = Date.now();
    for (let i = 0; i < words.length; i += 2) {
      const [a, b] = [key(words[i]), words[i + 1] && key(words[i + 1])];
      await touch('touchStart', [a]);
      if (b) await touch('touchStart', [a, b]);
      await touch('touchEnd', []);
    }
    const per = (Date.now() - t0) / words.length;
    await until('all letters', async () => (await sim.state()).text === before + words);
    assert.deepEqual((await sim.state()).keys, []);
    log.take();
    // Between keys and beside a short row still counts for the nearest key.
    const a = key('a');
    await tap([3, a[1]]);
    await log.expect('+KeyA -KeyA');
    await tap(key('Ctrl'));
    assert.equal(await kb.getByRole('button', { name: 'Ctrl' }).getAttribute('aria-pressed'), 'true');
    await tap(key('c'));
    await log.expect('+ControlLeft +KeyC -KeyC -ControlLeft');
    // Win held with one thumb while the other presses D.
    await touch('touchStart', [key('Win')]);
    await touch('touchStart', [key('Win'), key('d')]);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [{ x: key('d')[0], y: key('d')[1], id: 1 }] });
    await touch('touchEnd', []);
    await log.expect('+MetaLeft +KeyD -KeyD -MetaLeft');
    const long = (await sim.state()).text.length;
    await touch('touchStart', [key('Xoá lùi')]);
    await page.waitForTimeout(900);
    await touch('touchEnd', []);
    const gone = long - (await sim.state()).text.length;
    assert.ok(gone >= 5 && gone <= 14, `held delete took ${gone}`);
    log.take();
    await tap(key('Số và ký hiệu'));
    await shot('41-iphone-windows-symbols');
    await tap((await keysOf(kb))('@'));
    await log.expect('+ShiftLeft +Digit2 -Digit2 -ShiftLeft');
    await tap((await keysOf(kb))('Phím chức năng và di chuyển'));
    await shot('42-iphone-windows-more');
    assert.equal(await kb.evaluate((el) => el.offsetHeight), h, 'pages of one height');
    const more = await keysOf(kb);
    for (const [name, code] of [['F5', 'F5'], ['Print Screen', 'PrintScreen'], ['Delete', 'Delete'], ['Home', 'Home'], ['Mũi tên lên', 'ArrowUp']]) {
      await tap(more(name));
      await log.expect(`+${code} -${code}`);
    }
    await tap(more('Chữ cái'));
    await tap((await keysOf(kb))('Phím tắt'));
    await shot('43-iphone-windows-shortcuts');
    await page.waitForTimeout(400);
    assert.equal(log.take(), '', 'changing the page must not press what appears under the finger');
    await page.getByRole('button', { name: /^Đổi cửa sổ/ }).tap();
    await log.expect('+AltLeft +Tab -Tab -AltLeft');
    await button('ABC').tap();
    assert.ok(await noField());
    assert.deepEqual(await page.evaluate(() => [visualViewport.scale, scrollX, scrollY, String(getSelection())]), [1, 0, 0, '']);
    log.stop();
    return `${h} px tall, ${per.toFixed(0)} ms per tap`;
  });

  await step('own keyboard: nothing stays held after hiding it, leaving the page or turning the phone', async () => {
    const kb = page.locator('.kb');
    const held = async () => (await sim.state()).keys;
    const lockAlt = async () => {
      await settle();
      await tap((await keysOf(kb))('Alt'));
      await tap((await keysOf(kb))('Alt'));
      await until('Alt held', async () => (await held()).includes('AltLeft'));
    };
    const free = (what) => until(what, async () => (await held()).length === 0);
    await lockAlt();
    await tap((await keysOf(kb))('Alt'));
    await free('third tap');
    await lockAlt();
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await free('page left');
    assert.equal(await kb.locator('[data-latch]').count(), 0);
    await lockAlt();
    await touch('touchStart', [(await keysOf(kb))('e')]);
    await until('E held', async () => (await held()).includes('KeyE'));
    await page.setViewportSize({ width: 874, height: 340 });
    await free('phone turned');
    await touch('touchEnd', []);
    await page.setViewportSize({ width: 402, height: 760 });
    await page.waitForTimeout(300);
    await lockAlt();
    await button('Cất bàn phím').tap();
    await free('hidden');
    await button('Bàn phím').waitFor();
  });

  await step('own keyboard, a modifier also applies to a tap on the picture; screen readers can press keys', async () => {
    await button('Bàn phím').tap();
    const kb = page.locator('.kb');
    const log = inputLog();
    await tap((await keysOf(kb))('Ctrl'));
    await settle();
    await tap(await center());
    await log.expect('+ControlLeft -ControlLeft');
    await page.waitForTimeout(800);
    await kb.getByRole('button', { name: 'g', exact: true }).evaluate((el) => el.click());
    await log.expect('+KeyG -KeyG');
    log.stop();
    await button('Cất bàn phím').tap();
  });

  await step('own keyboard on its side: the full Windows keyboard, all of it on screen', async () => {
    await page.setViewportSize({ width: 874, height: 340 });
    await button('Mở bàn phím').tap();
    const kb = page.getByRole('group', { name: 'Bàn phím Windows' });
    await kb.waitFor();
    await page.waitForTimeout(200);
    await shot('44-iphone-landscape-windows');
    const r = await inside(kb);
    const picture = await page.locator('.stage').evaluate((el) => el.offsetHeight);
    const log = inputLog();
    for (const [name, code] of [['F12', 'F12'], ['Page Down', 'PageDown'], ['Delete', 'Delete'], ['Mũi tên trái', 'ArrowLeft'], ['Q', 'KeyQ']]) {
      await tap((await keysOf(kb))(name));
      await log.expect(`+${code} -${code}`);
    }
    log.stop();
    await button('Cất bàn phím').tap();
    await button('Mở bàn phím').waitFor();
    await page.setViewportSize({ width: 402, height: 760 });
    await button('Bàn phím').waitFor();
    return `keyboard ${r.height} px, picture ${picture} px, narrowest key ${r.narrow} px`;
  });

  await step('touch: phone keyboard types Vietnamese, deletes, one-shot Ctrl', async () => {
    const before = (await sim.state()).text;
    await button('Bàn phím').tap();
    await button('Dùng bàn phím của điện thoại').tap();
    await button('Cất').waitFor();
    assert.equal(await page.locator('.kb').count(), 0);
    assert.equal(await page.evaluate(() => document.activeElement.className), 'ghost');
    // A Telex input method rewrites what was typed: "tie" -> "tiê" -> "tiế".
    await cdp.send('Input.insertText', { text: 'tie' });
    await page.evaluate(() => {
      const f = document.activeElement;
      for (const s of ['tiê', 'tiế', 'tiếng']) {
        f.value = f.value.replace(/\S+$/, s);
        f.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
      }
    });
    await until('composed word', async () => (await sim.state()).text === `${before}tiếng`);
    await page.keyboard.press('Backspace');
    await until('deleted', async () => (await sim.state()).text === `${before}tiến`);
    // The iPhone keyboard shrinks only the visual viewport. 386 px is what a real one left in portrait.
    const cover = (height) => page.evaluate((h) => {
      if (h) Object.defineProperty(visualViewport, 'height', { configurable: true, get: () => h });
      else delete visualViewport.height;
      visualViewport.dispatchEvent(new Event('resize'));
    }, height);
    await cover(386);
    await page.waitForTimeout(200);
    const row = await page.locator('.keys').evaluate((el) => {
      const tops = new Set([...el.querySelectorAll('button')].map((b) => Math.round(b.getBoundingClientRect().top)));
      const r = el.querySelector('.row');
      return { rows: tops.size, height: el.offsetHeight, bottom: Math.round(el.getBoundingClientRect().bottom), scrolls: r.scrollWidth > r.clientWidth, fits: document.documentElement.scrollWidth <= innerWidth };
    });
    assert.equal(row.rows, 1, 'all keys must share one row');
    assert.ok(row.height <= 60 && row.bottom === 386 && row.scrolls && row.fits, JSON.stringify(row));
    await shot('25-iphone-typing');
    const k = await page.locator('.keys .row').boundingBox();
    await swipe([[k.x + k.width - 20, k.y + 20]], [[k.x + 20, k.y + 20]]);
    await until('the key row scrolls under a finger', () => page.locator('.keys .row').evaluate((el) => el.scrollLeft > 80));
    assert.equal(await page.evaluate(() => document.activeElement.className), 'ghost', 'scrolling the row must not close the keyboard');
    await shot('25-iphone-typing-scrolled');
    await page.locator('.keys .row').evaluate((el) => (el.scrollLeft = 0));
    await settle();
    const log = [];
    const onLog = (m) => m.text().startsWith('SIM input') && log.push(JSON.parse(m.text().slice(10)));
    sim.page.on('console', onLog);
    await button('Ctrl').tap();
    await cdp.send('Input.insertText', { text: 'a' });
    await until('Ctrl A', () => log.length >= 4);
    assert.deepEqual(log.slice(0, 4).map((e) => [e.c, e.d]), [['ControlLeft', true], ['KeyA', true], ['KeyA', false], ['ControlLeft', false]]);
    assert.equal(await button('Ctrl').getAttribute('aria-pressed'), 'false');
    assert.equal(await page.evaluate(() => document.activeElement.className), 'ghost', 'the keyboard must stay open');
    sim.page.off('console', onLog);
    await cover(0);
    // Back to our own keyboard without closing the picture's layout.
    await button('Dùng bàn phím máy tính').tap();
    await page.locator('.kb').waitFor();
    assert.ok(await noField());
    await button('Dùng bàn phím của điện thoại').tap();
    await button('Cất').tap();
    await button('Bàn phím').waitFor();
    return `key row ${row.height} px tall`;
  });

  await step('touch: shortcuts, full screen in landscape, direct typing, Back keeps the session', async () => {
    await button('Phím tắt').tap();
    await shot('26-iphone-keys');
    const seen = sim.page.waitForEvent('console', { predicate: (m) => m.text().includes('"c":"Tab"') && m.text().includes('"d":true'), timeout: 5000 });
    await page.getByRole('button', { name: 'Đổi cửa sổ' }).first().tap();
    await seen;
    await page.setViewportSize({ width: 800, height: 350 });
    // Landscape enters full screen: the picture takes the full height and only the floating group remains.
    await until('picture fills the page height', async () => { const b = await box(); return Math.abs(b.h - 350) < 1 && b; });
    assert.equal(await page.locator('.bar').count(), 0);
    await see('Thêm vào Màn hình chính', { exact: false });
    await shot('27-iphone-landscape');
    await button('Đã hiểu').tap();
    const open = button('Mở thanh công cụ');
    const from = await open.boundingBox();
    await swipe([[from.x + 20, from.y + 20]], [[from.x - 200, from.y - 40]]);
    const to = await open.boundingBox();
    assert.ok(Math.abs(to.x - (from.x - 220)) < 3 && Math.abs(to.y - (from.y - 60)) < 3, JSON.stringify([from, to]));
    assert.equal(await page.locator('.bar').count(), 0, 'dragging must not open the toolbar');
    await settle(); // Chrome swallows a tap right after a fast swipe.
    await open.tap();
    await button('Thu nhỏ, thoát toàn màn hình').waitFor();
    assert.ok(Math.abs((await box()).h - 350) < 1, 'the picture must not jump when the toolbar opens');
    await shot('29-iphone-landscape-toolbar');
    await settle();
    await tap([300, 170]);
    await until('touching the picture hides the toolbar', async () => (await page.locator('.bar').count()) === 0);
    // The keyboard opens from the floating button, types straight into the host, and the cursor stays visible above it.
    await swipe([[150, 175]], [[150, 235]]);
    await button('Mở bàn phím').tap();
    await button('Dùng bàn phím của điện thoại').tap();
    assert.equal(await page.evaluate(() => document.activeElement.className), 'ghost');
    await page.setViewportSize({ width: 800, height: 170 });
    await page.waitForTimeout(200);
    const seenAt = await page.evaluate(() => { const a = document.querySelector('.arrow').getBoundingClientRect(); const s = document.querySelector('.stage').getBoundingClientRect(); return { y: a.y, top: s.top, bottom: s.bottom }; });
    assert.ok(seenAt.bottom > 115, 'the picture must reach the key row');
    assert.ok(seenAt.y > seenAt.top && seenAt.y < seenAt.bottom, JSON.stringify(seenAt));
    const had = (await sim.state()).text;
    await cdp.send('Input.insertText', { text: 'ổn' });
    await until('typed directly', async () => (await sim.state()).text === `${had}ổn`);
    await page.keyboard.press('Enter');
    await shot('31-iphone-landscape-typing');
    const start = sim.page.waitForEvent('console', { predicate: (m) => m.text().includes('"c":"MetaLeft","d":true'), timeout: 5000 });
    await button('Menu Start').tap();
    await start;
    await page.setViewportSize({ width: 800, height: 350 });
    await button('Cất').tap();
    await button('Mở bàn phím').waitFor();
    await page.setViewportSize({ width: 402, height: 760 });
    await button('Bàn phím').waitFor();
    await button('Phóng to toàn màn hình').tap();
    await button('Mở thanh công cụ').waitFor();
    await shot('30-iphone-portrait-full-screen');
    await button('Mở thanh công cụ').tap();
    await button('Thu nhỏ, thoát toàn màn hình').tap();
    await button('Phóng to toàn màn hình').waitFor();
    await page.goBack();
    await see('Bấm Ngắt khi muốn rời phiên');
    assert.ok((await sim.state()).controlled);
    await button('Ngắt').tap();
    await page.getByRole('heading', { name: 'Máy tính', exact: true }).waitFor();
    await until('host is free', async () => !(await sim.state()).controlled);
  });

  await step('iPad: an attached mouse clicks the right spot', async () => {
    await page.setViewportSize({ width: 820, height: 1180 });
    await page.reload();
    await button('Điều khiển Host A').tap();
    await until('picture', async () => (await page.locator('.cover').count()) === 0 && (await pixel()));
    await shot('28-ipad');
    await button('Bàn phím').tap();
    await inside(page.locator('.kb'));
    await shot('45-ipad-windows');
    await button('Cất bàn phím').tap();
    await page.mouse.click(...(await at(0.25, 0.25)));
    await until('attached mouse', async () => { const { cursor } = await sim.state(); return Math.abs(cursor.x - 0.25) < 0.01 && Math.abs(cursor.y - 0.25) < 0.01; });
    await button('Ngắt').tap();
    await until('host is free', async () => !(await sim.state()).controlled);
  });

  await step('own keyboard for a Mac: its own keys in its own order, fn, Command Q, Spotlight', async () => {
    const mac = (sims.now = await launchSim('Host Mac', ['--approve=off', '--platform=mac']));
    await sim.page.evaluate(async () => sim.client.approve((await sim.client.devices()).find((x) => x.status === 'pending'), sim.password));
    await page.setViewportSize({ width: 402, height: 760 });
    await page.reload();
    await button('Điều khiển Host Mac').tap();
    await until('picture', async () => (await page.locator('.cover').count()) === 0 && (await pixel()));
    await button('Bàn phím').tap();
    const kb = page.getByRole('group', { name: 'Bàn phím Mac' });
    await kb.waitFor();
    await inside(kb);
    await shot('50-iphone-mac');
    const log = inputLog();
    let key = await keysOf(kb);
    assert.ok(key('control')[0] < key('option')[0] && key('option')[0] < key('command')[0]);
    await tap(key('command'));
    await tap(key('q'));
    await log.expect('+MetaLeft +KeyQ -KeyQ -MetaLeft');
    await tap(key('Phím chức năng và di chuyển'));
    await inside(kb);
    await shot('51-iphone-mac-more');
    await tap((await keysOf(kb))('Chữ cái'));
    await tap((await keysOf(kb))('Phím tắt'));
    await shot('52-iphone-mac-shortcuts');
    await page.getByRole('button', { name: /^Spotlight/ }).tap();
    await log.expect('+MetaLeft +Space -Space -MetaLeft');
    await button('ABC').tap();
    await page.setViewportSize({ width: 874, height: 340 });
    await page.waitForTimeout(300);
    await inside(kb);
    await shot('53-iphone-landscape-mac');
    key = await keysOf(kb);
    await tap(key('caps lock'));
    await tap(key('A'));
    await log.expect('+ShiftLeft +KeyA -KeyA -ShiftLeft');
    await tap(await kb.getByRole('button', { name: /^fn/ }).boundingBox().then((b) => [b.x + b.width / 2, b.y + b.height / 2]));
    await tap((await keysOf(kb))('Home'));
    await log.expect('+Home -Home');
    await page.setViewportSize({ width: 820, height: 1180 });
    await page.waitForTimeout(300);
    await inside(kb);
    await shot('54-ipad-mac');
    log.stop();
    await button('Cất bàn phím').tap();
    await button('Ngắt').tap();
    await until('host is free', async () => !(await mac.state()).controlled);
    await sim.page.evaluate(async () => sim.client.revoke((await sim.client.devices()).find((x) => x.name === 'Host Mac').id, sim.password));
    await mac.app.close();
  });
  await ctx.close();
  page = web;
}
const sims = {};

try {
  const sim = (sims.main = await launchSim('Host A', ['--approve=off']));
  const connect = async (name = 'Host A') => {
    await button(`Điều khiển ${name}`).click();
    await until('picture visible', async () => (await page.locator('.cover').count()) === 0 && (await pixel()));
  };
  const endSession = async (ms) => {
    await button('Ngắt').click();
    await page.getByRole('heading', { name: 'Máy tính', exact: true }).waitFor();
    await until('host is free', async () => !(await sim.state()).controlled, ms);
  };
  page = await newPage();
  watch(page, errors);
  page.setDefaultTimeout(8000);
  // Keep the /ws sockets so that a step can break them.
  await page.addInitScript(() => {
    const Real = window.WebSocket;
    window.sockets = [];
    window.WebSocket = class extends Real { constructor(...a) { super(...a); window.sockets.push(this); } };
  });

  await step('wrong password, weak password and closed sign-up show the right message', async () => {
    await page.goto(server.url);
    await signIn('', 'sai-mat-khau-123');
    await see('Email hoặc mật khẩu không đúng.');
    await shot('01-sign-in');
    await button('Chưa có tài khoản? Tạo mới').click();
    await page.getByLabel('Email').fill('khac@lremote.local');
    await page.getByLabel('Mật khẩu', { exact: true }).fill('mot-mat-khau-dai-2026');
    await page.getByLabel('Mật khẩu', { exact: true }).fill('12345');
    await page.locator('button.primary').click();
    await see('bạn mới nhập 5', { exact: false });
    await page.getByLabel('Mật khẩu', { exact: true }).fill('123456');
    await page.locator('button.primary').click();
    await see('quá dễ đoán', { exact: false });
    await page.getByLabel('Mật khẩu', { exact: true }).fill('b4y-ty');
    await page.locator('button.primary').click();
    await see('Máy chủ này không mở đăng ký.', { exact: false });
    await button('Đã có tài khoản? Đăng nhập').click();
  });

  await step('sign in: wait for approval, matching codes, survives a reload, enters once approved', async () => {
    await signIn('Test web');
    await see('Chờ duyệt trình duyệt này');
    const shown = await until('code', async () => { const t = await page.locator('.code').textContent(); return /^[2-9A-Z]{4}(-[2-9A-Z]{4}){2}$/.test(t) && t; });
    await shot('02-pending');
    await page.reload();
    await until('code after reload', async () => (await page.locator('.code').textContent()) === shown);
    const code = await sim.page.evaluate(async () => {
      const d = (await sim.client.devices()).find((x) => x.status === 'pending');
      await sim.client.approve(d, sim.password);
      return d.publicKey;
    });
    const { deviceCode } = await import('@lremote/core');
    assert.equal(await deviceCode(code), shown);
    await page.getByRole('heading', { name: 'Máy tính', exact: true }).waitFor();
    await button('Điều khiển Host A').waitFor();
  });

  await step('connect and see display 1', async () => {
    await connect();
    const p = await until('blue picture', async () => { const p = await pixel(); return p && near(p.rgb, [0x1d, 0x4e, 0xd8]) && p; });
    return `${p.w}×${p.h}`;
  });

  await step('mouse: left click, right click, drag, scroll', async () => {
    await page.mouse.click(...(await at(0.25, 0.75)));
    const st = await until('click', async () => { const v = await sim.state(); return v.clicks === 1 && v; });
    assert.ok(Math.abs(st.cursor.x - 0.25) < 0.01 && Math.abs(st.cursor.y - 0.75) < 0.01, JSON.stringify(st.cursor));
    await page.mouse.move(...(await at(0.5, 0.5)));
    await page.mouse.down({ button: 'right' });
    await until('right button held', async () => (await sim.state()).buttons.includes(2));
    await page.mouse.up({ button: 'right' });
    await until('right button released', async () => (await sim.state()).buttons.length === 0);
    await page.mouse.move(...(await at(0.3, 0.3)));
    await page.mouse.down();
    await page.mouse.move(...(await at(0.8, 0.6)), { steps: 8 });
    await until('drag', async () => { const v = await sim.state(); return v.buttons.includes(0) && Math.abs(v.cursor.x - 0.8) < 0.01; });
    await page.mouse.up();
    await page.mouse.wheel(0, 240);
    // One step of a wheel, which counts the same however many pixels this browser makes of it.
    await until('scroll', async () => (await sim.state()).scroll === 100);
  });

  await step('keyboard: typing, combinations, nothing swallowed by the browser', async () => {
    await page.keyboard.type('xin chao');
    await page.keyboard.press('Shift+KeyA');
    await until('text', async () => (await sim.state()).text === 'xin chaoA');
    await page.keyboard.down('Shift');
    await until('held', async () => (await sim.state()).keys.includes('ShiftLeft'));
    await button('Văn bản').click();
    await until('released on blur', async () => (await sim.state()).keys.length === 0);
    await page.keyboard.up('Shift');
  });

  await step('text panel: type Vietnamese and fill the clipboard', async () => {
    await page.getByLabel('Soạn ở đây').fill(' tiếng Việt 👋');
    await shot('04-text-panel');
    await button('Gõ vào máy kia').click();
    await until('text', async () => (await sim.state()).text === 'xin chaoA tiếng Việt 👋');
    await button('Văn bản').click();
    await page.getByLabel('Soạn ở đây').fill('đoạn dài\nhai dòng');
    await button('Đưa vào clipboard').click();
    await until('clipboard', async () => (await sim.state()).clip === 'đoạn dài\nhai dòng');
  });

  await step('shortcut buttons send the keys of the host system', async () => {
    const seen = sim.page.waitForEvent('console', { predicate: (m) => m.text().includes('"c":"MetaLeft"') && m.text().includes('"d":true'), timeout: 5000 });
    await button('Phím tắt').click();
    await shot('05-keys');
    await page.getByRole('button', { name: 'Phím Windows', exact: true }).click();
    await seen;
    await until('released', async () => (await sim.state()).keys.length === 0);
  });

  await step('paste: clipboard reaches the host before Ctrl+V', async () => {
    const log = [];
    const onLog = (m) => /SIM (clipboard|input)/.test(m.text()) && log.push(m.text());
    sim.page.on('console', onLog);
    await page.evaluate(() => navigator.clipboard.writeText('từ web'));
    await page.keyboard.press('ControlOrMeta+KeyV');
    await until('reached the host', async () => (await sim.state()).clip === 'từ web');
    await until('V key', () => log.some((l) => l.includes('"c":"KeyV","d":true')));
    sim.page.off('console', onLog);
    const clip = log.findIndex((l) => l.startsWith('SIM clipboard'));
    const v = log.findIndex((l) => l.includes('"c":"KeyV","d":true'));
    assert.ok(clip >= 0 && clip < v, log.join('\n'));
    assert.equal(log.filter((l) => l.includes('"c":"KeyV","d":true')).length, 1, log.join('\n'));
    await until('all released', async () => (await sim.state()).keys.length === 0);
  });

  await step('copying on the host reaches the browser clipboard', async () => {
    await sim.page.evaluate(() => sim.agent.pushClipboard('từ máy'));
    await until('reached the browser', () => page.evaluate(async () => (await navigator.clipboard.readText()) === 'từ máy'));
  });

  await step('files: sent from the browser, downloaded from the host, cancelled, and refused when the host takes none', async () => {
    const data = await sim.page.evaluate(() => Array.from(sim.testBytes(700_000)));
    await button('File').click();
    const panel = page.getByRole('group', { name: 'Gửi và nhận file' });
    await panel.locator('input[type=file]').setInputFiles({ name: 'ảnh.png', mimeType: 'image/png', buffer: Buffer.from(data) });
    await until('on the host', () => sim.page.evaluate(() => sim.received.length === 1));
    assert.deepEqual(await sim.page.evaluate(() => sim.received[0]), { name: 'ảnh.png', size: 700_000, sum: await sim.page.evaluate(() => sim.sumOf(sim.testBytes(700_000))) });
    await see('700 KB, đã gửi');
    // Electron opens a window of the system instead, which no test can answer.
    const down = electron ? null : page.waitForEvent('download');
    await panel.getByRole('button', { name: 'Lấy file từ máy kia' }).click();
    if (down) {
      const d = await down;
      assert.equal(d.suggestedFilename(), 'từ máy kia.bin');
      assert.ok(readFileSync(await d.path()).equals(Buffer.from(data.slice(0, 300_000))));
    }
    await see('300 KB, đã nhận');
    await shot('05b-files');
    await sim.page.evaluate(() => sim.takeFiles(false));
    await see('Máy kia đang tắt gửi và nhận file', { exact: false });
    assert.equal(await panel.getByRole('button', { name: 'Gửi file' }).isDisabled(), true);
    await sim.page.evaluate(() => sim.takeFiles(true));
    await panel.getByRole('button', { name: 'Xoá các dòng đã xong' }).click();
    await until('the list is empty', async () => (await panel.locator('.transfer').count()) === 0);
    await button('File').click();
  });

  await step('a text of 300,000 Vietnamese letters reaches the host whole, and comes back', async () => {
    const text = 'ế ộ ữ '.repeat(50_000);
    await button('Văn bản').click();
    await page.getByLabel('Soạn ở đây').fill(text);
    await button('Đưa vào clipboard').click();
    await until('on the host', async () => (await sim.state()).clip === text, 15_000);
    await see('Đã chép xong đoạn chữ sang máy kia');
    await sim.page.evaluate(() => sim.agent.pushClipboard('ă đ ừ '.repeat(50_000)));
    await until('in the browser', () => page.evaluate(async () => (await navigator.clipboard.readText()) === 'ă đ ừ '.repeat(50_000)), 15_000);
    await sim.page.evaluate(() => sim.agent.pushClipboard('x'.repeat(2_000_001)));
    await see('dài 2.000.001 ký tự', { exact: false });
  });

  await step('switch display, quality and actual size', async () => {
    await page.getByLabel('Màn hình', { exact: true }).selectOption('sim-2');
    await until('green picture', async () => { const p = await pixel(); return p && near(p.rgb, [0x15, 0x80, 0x3d]); });
    await button('Tuỳ chọn').click();
    await shot('15-options');
    await page.getByLabel('Chất lượng hình').selectOption('smooth');
    await page.getByLabel('Cỡ hình').selectOption('actual');
    const target = await until('1920 wide', async () => { const p = await pixel(); const b = await box(); return p?.w === 1920 && Math.abs(b.w - 1920) < 2 && b; });
    await page.mouse.click(target.x + 960, target.y + 540);
    await until('coordinates right at actual size', async () => { const { cursor } = await sim.state(); return Math.abs(cursor.x - 0.5) < 0.01 && Math.abs(cursor.y - 0.5) < 0.01; });
    await button('Tuỳ chọn').click();
    await page.getByLabel('Cỡ hình').selectOption('fit');
    await button('Tuỳ chọn').click();
    const stats = await until('stats', async () => { const t = await page.locator('.stats').textContent(); return /ms/.test(t) && /hình\/giây/.test(t) && /cùng mạng|nối thẳng/.test(t) && t; });
    await shot('03-session');
    return `${stats}; ${await page.locator('.stats').getAttribute('title')}`;
  });

  await step('rests after 5 or 10 minutes without a touch, or never, and is back with the first movement', async () => {
    const pace = () => sim.page.evaluate(() => sim.agent.sessions[0].video.pace);
    // The clock of the page runs ahead instead of the test waiting.
    const idle = (minutes) => page.evaluate((m) => { const now = performance.now.bind(performance); performance.now = () => now() + m * 60_000; }, minutes);
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const picker = page.getByLabel('Giữ đủ hình');
    await button('Tuỳ chọn').click();
    assert.deepEqual(await picker.locator('option').allTextContents(), ['5 phút', '10 phút', 'Vĩnh viễn']);
    await idle(6);
    await until('rests', async () => (await pace()) === 'slow');
    await until('and says so', async () => (await page.locator('.stats').textContent()).startsWith('Đang nghỉ'));
    const b = await box();
    await page.mouse.move(b.x + b.w / 2, b.y + b.h / 2);
    await until('back', async () => (await pace()) === 'full');
    await picker.selectOption('10');
    await idle(6);
    await sleep(1500);
    assert.equal(await pace(), 'full', '10 minutes');
    await picker.selectOption('null');
    await idle(600);
    await sleep(1500);
    assert.equal(await pace(), 'full', 'Vĩnh viễn');
    await picker.selectOption('5');
    await page.mouse.move(b.x + b.w / 3, b.y + b.h / 2);
  });

  await step('full screen: toolbar hides and reopens, mouse stays accurate', async () => {
    await button('Toàn màn hình').click();
    await button('Mở thanh công cụ').waitFor();
    await page.mouse.click(...(await at(0.6, 0.6)));
    await until('click', async () => Math.abs((await sim.state()).cursor.x - 0.6) < 0.01);
    await button('Mở thanh công cụ').click();
    await button('Thu nhỏ').click();
    await button('Toàn màn hình').waitFor();
  });

  await step('ending the session returns to the list and frees the host at once', () => endSession(3000));

  await step('losing the server channel mid-session keeps the session alive', async () => {
    await connect();
    const before = (await sim.state()).clicks;
    const count = await page.evaluate(() => { sockets.at(-1).close(); return sockets.length; });
    await until('/ws reconnected', () => page.evaluate((n) => sockets.length > n && sockets.at(-1).readyState === 1, count));
    await page.mouse.click(...(await at(0.2, 0.2)));
    await until('still clickable', async () => (await sim.state()).clicks === before + 1);
  });

  await step('ending after a channel loss frees the host at once', () => endSession(3000));

  await step('host ends the session: show the reason, allow reconnecting', async () => {
    await connect();
    await sim.page.evaluate(() => sim.agent.stop());
    await see('Người ở máy kia đã ngắt phiên.');
    await shot('06-ended');
    await button('Kết nối lại').click();
    await until('picture', async () => (await page.locator('.cover').count()) === 0 && (await pixel()));
  });

  await step('view-only host, and clipboard write refused by the browser', async () => {
    await sim.page.evaluate(() => { sim.agent.bridge.canInput = async () => false; return sim.agent.refreshInfo(); });
    await see('Chỉ xem được.', { exact: false });
    assert.ok(await button('Phím tắt').isDisabled());
    await page.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(new Error('refused')); });
    await sim.page.evaluate(() => sim.agent.pushClipboard('bị chặn'));
    await button('Chép về máy này').waitFor();
    await shot('11-view-only');
    await sim.page.evaluate(() => { sim.agent.bridge.canInput = async () => true; });
    await page.evaluate(() => { delete navigator.clipboard.writeText; });
  });

  await step('closing the tab mid-session frees the host at once', async () => {
    // Electron shows no beforeunload dialog, so the page cannot be left; fire pagehide directly.
    if (electron) await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    else {
      page.once('dialog', (d) => void d.accept());
      await page.goto('about:blank');
    }
    await until('free', async () => !(await sim.state()).controlled, 5000);
    await page.goto(server.url);
    await button('Điều khiển Host A').waitFor();
  });

  await step('waiting for consent: can cancel; a brief channel loss keeps waiting, then connects', async () => {
    await sim.page.evaluate(() => { sim.asked = 0; sim.yes = sim.agent.bridge.consent; sim.agent.bridge.consent = () => { sim.asked++; return new Promise((ok) => (sim.answer = ok)); }; });
    await button('Điều khiển Host A').click();
    await see('Đang gọi máy kia…');
    await see('đang hiện hộp thoại', { exact: false });
    await until('asked', () => sim.page.evaluate(() => sim.asked === 1));
    await shot('12-waiting');
    await button('Huỷ').click();
    await until('host drops the request', () => sim.page.evaluate(() => !sim.agent.sessions[0]));
    await button('Điều khiển Host A').click();
    await until('asked again', () => sim.page.evaluate(() => sim.asked === 2));
    const count = await page.evaluate(() => { sockets.at(-1).close(); return sockets.length; });
    await until('/ws reconnected', () => page.evaluate((n) => sockets.length > n && sockets.at(-1).readyState === 1, count));
    await see('Đang gọi máy kia…');
    await sim.page.evaluate(() => { sim.agent.bridge.consent = sim.yes; sim.answer('yes'); });
    await until('picture', async () => (await page.locator('.cover').count()) === 0 && (await pixel()));
    await endSession();
  });

  if (!electron) {
    await step('Mac user controls Windows: Cmd+V becomes Ctrl+V', async () => {
      const web = page;
      page = await newPage();
      page.setDefaultTimeout(8000);
      await page.addInitScript(() => Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'MacIntel' }));
      await page.goto(server.url);
      await signIn('Fake Mac');
      await see('Chờ duyệt trình duyệt này');
      await sim.page.evaluate(async () => sim.client.approve((await sim.client.devices()).find((x) => x.status === 'pending'), sim.password));
      await button('Điều khiển Host A').waitFor();
      await connect();
      const log = [];
      const onLog = (m) => m.text().startsWith('SIM input') && log.push(JSON.parse(m.text().slice(10)));
      sim.page.on('console', onLog);
      await page.keyboard.press('Meta+KeyV');
      await until('V key', () => log.some((e) => e.c === 'KeyV' && !e.d));
      sim.page.off('console', onLog);
      const held = new Set();
      for (const e of log) {
        if (e.c === 'KeyV' && e.d) assert.deepEqual([...held], ['ControlLeft'], JSON.stringify(log));
        if (e.d) held.add(e.c); else held.delete(e.c);
      }
      await until('all released', async () => (await sim.state()).keys.length === 0);
      await endSession();
      await page.context().close();
      page = web;
    });
  }

  if (!electron) await touchSteps();

  const modes = [['denied', 'Máy kia đã từ chối.'], ['timeout', 'không ai bấm đồng ý'], ['no-permission', 'chưa cấp quyền ghi màn hình']];
  await Promise.all(modes.map(async ([m]) => (sims[m] = await launchSim(`Host ${m}`, [`--consent=${m}`, ...(m === 'no-permission' ? ['--platform=mac'] : []), '--approve=off']))));

  await step('approve new machines after comparing codes; reject one request', async () => {
    const list = page.locator('.pending li');
    await until('3 pending machines', async () => (await list.count()) === 3);
    await shot('07-devices');
    for (const [m] of modes) {
      await list.filter({ hasText: `Host ${m}` }).getByRole('button').click();
      const shown = await page.locator('dialog .code').textContent();
      assert.match(shown, /^[2-9A-Z]{4}(-[2-9A-Z]{4}){2}$/);
      if (m === 'denied') await shot('08-approve');
      await approve();
      await button(`Điều khiển Host ${m}`).waitFor();
    }
    await sim.page.evaluate(async (serverUrl) => {
      const c = new sim.client.constructor({ store: { load: async () => null, save: async () => {}, clear: async () => {} } });
      await c.login({ serverUrl, email: 'sim@lremote.local', password: 'lremote-sim-2026', name: 'Unknown PC', platform: 'windows', canHost: true });
    }, server.url);
    await list.filter({ hasText: 'Unknown PC' }).getByRole('button').click();
    await button('Từ chối').click();
    await until('nothing pending', async () => (await list.count()) === 0);
  });

  for (const [m, text] of modes) {
    await step(`end reason: ${m}`, async () => {
      await until('button enabled', () => button(`Điều khiển Host ${m}`).isEnabled());
      await button(`Điều khiển Host ${m}`).click();
      await see(text, { exact: false });
      await button('Về danh sách').click();
    });
  }

  await step('a host with as many devices as it takes says so', async () => {
    await sim.page.evaluate(() => { sim.agent.sessions = Array.from({ length: 8 }, (_, i) => ({ id: `other-${i}`, peerId: `other-${i}`, push() {}, end() {}, sendInfo: async () => {}, video: { relayWeight: 0, setRelayShare() {} } })); });
    await button('Điều khiển Host A').click();
    await see('có quá nhiều thiết bị cùng vào', { exact: false });
    await sim.page.evaluate(() => { sim.agent.sessions = []; });
    await button('Về danh sách').click();
  });

  await step('the host asks who is there: password, then a scan, and no second question after a broken link', async () => {
    const before = await sim.page.evaluate(() => { sim.askWho(true); return sim.agent.sessions.length; });
    assert.equal(before, 0);
    // A phone with a face or finger already known to it. The Electron shell of these tests has no such thing.
    const cdp = electron || engine !== 'chromium' ? null : await page.context().newCDPSession(page);
    let authenticator;
    if (cdp) {
      await cdp.send('WebAuthn.enable');
      ({ authenticatorId: authenticator } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } }));
    }
    const cover = page.locator('form.who');
    await button('Điều khiển Host A').click();
    await cover.getByText('Nhập mật khẩu để vào Host A').waitFor();
    assert.equal(await sim.page.evaluate(() => sim.agent.sessions[0].active), false, 'nothing of the screen before the answer');
    await cover.getByLabel('Mật khẩu của tài khoản', { exact: true }).fill('not it');
    await button('Vào bằng mật khẩu').click();
    await see('Email hoặc mật khẩu không đúng').catch(() => see('Mật khẩu không đúng'));
    await shot('09a-who');
    await cover.getByLabel('Mật khẩu của tài khoản', { exact: true }).fill(PASS);
    if (!cdp) { await button('Vào bằng mật khẩu').click(); await until('picture', async () => (await pixel())?.w > 0); await endSession(3000); await sim.page.evaluate(() => sim.askWho(false)); return 'password only'; }
    await cover.getByText('Lần sau quét').waitFor({ timeout: 2000 }).catch(() => undefined);
    await button('Vào bằng mật khẩu').click();
    await until('picture', async () => (await pixel())?.w > 0);
    if (!(await cdp.send('WebAuthn.getCredentials', { authenticatorId: authenticator })).credentials.length) throw new Error('no passkey was made');
    await see('Lần sau chỉ cần quét');
    await endSession(3000);
    await button('Điều khiển Host A').click();
    await until('picture after a scan alone', async () => (await pixel())?.w > 0);
    // The link breaks: the host gives the session up, and the same device returns without a question.
    await sim.page.evaluate(() => { const s = sim.agent.sessions[0]; Object.defineProperty(s, 'lost', { get: () => true }); s.end('link-failed'); });
    await cdp.send('WebAuthn.setUserVerified', { authenticatorId: authenticator, isUserVerified: false });
    await button('Kết nối lại').click({ timeout: 4000 }).catch(() => undefined);
    await until('back without a question', async () => (await pixel())?.w > 0 && sim.page.evaluate(() => sim.agent.sessions[0]?.active));
    await endSession(3000);
    // Somebody else holds the phone.
    await button('Điều khiển Host A').click();
    await button('Quét khuôn mặt, vân tay').waitFor();
    assert.equal(await sim.page.evaluate(() => sim.agent.sessions[0].active), false);
    await shot('09b-who-again');
    assert.equal(await cover.getByLabel('Mật khẩu của tài khoản', { exact: true }).getAttribute('autocomplete'), 'new-password', 'the browser does not answer by itself');
    // A passkey that is gone from the phone is replaced along with the password.
    await cdp.send('WebAuthn.clearCredentials', { authenticatorId: authenticator });
    await cdp.send('WebAuthn.setUserVerified', { authenticatorId: authenticator, isUserVerified: true });
    await cover.getByText('Tạo lại phần quét').click();
    await cover.getByLabel('Mật khẩu của tài khoản', { exact: true }).fill(PASS);
    await button('Vào bằng mật khẩu').click();
    await until('picture', async () => (await pixel())?.w > 0);
    await see('Lần sau chỉ cần quét');
    await endSession(3000);
    await button('Điều khiển Host A').click();
    await until('picture after a scan with the new one', async () => (await pixel())?.w > 0);
    await endSession(3000);
    await cdp.send('WebAuthn.setUserVerified', { authenticatorId: authenticator, isUserVerified: false });
    await button('Điều khiển Host A').click();
    await button('Quét khuôn mặt, vân tay').waitFor();
    await button('Thôi').click();
    await until('the host is free', () => sim.page.evaluate(() => sim.agent.sessions.length === 0));
    await sim.page.evaluate(() => sim.askWho(false));
    await cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId: authenticator });
  });

  await step('rename, history, change password', async () => {
    await button('Chi tiết Host A').click();
    assert.ok(await button('Lưu').isDisabled(), 'nothing to save yet');
    await page.getByLabel('Tên thiết bị').fill('Meeting room PC');
    await button('Lưu').click();
    await button('Điều khiển Meeting room PC').waitFor();
    await button('Lịch sử').click();
    await see('Bắt đầu điều khiển', { exact: false });
    await shot('09-history');
    await button('Đóng').click();
    await button('Tài khoản').click();
    await button('Đổi mật khẩu').click();
    await page.getByLabel('Mật khẩu hiện tại', { exact: true }).fill('sai');
    await page.getByLabel('Mật khẩu mới', { exact: true }).fill('mat-khau-moi-2026');
    await button('Lưu').click();
    await see('Mật khẩu không đúng.');
    await page.getByLabel('Mật khẩu hiện tại', { exact: true }).fill(PASS);
    await button('Lưu').click();
    await see('Đã đổi mật khẩu');
    await button('Đóng').click();
  });

  await step('revoke a machine from the web app', async () => {
    await button('Chi tiết Host denied').click();
    await button('Thu hồi thiết bị').click();
    await confirmWith('mat-khau-moi-2026');
    await page.locator('dialog').getByRole('button', { name: 'Thu hồi', exact: true }).click();
    await until('gone from the list', async () => (await button('Điều khiển Host denied').count()) === 0);
  });

  await step('browser revoked mid-session: end, erase the key, return to sign-in', async () => {
    await connect('Meeting room PC');
    await sim.page.evaluate(async () => {
      const d = (await sim.client.devices()).find((x) => x.platform === 'web' && x.status === 'approved');
      await sim.client.revoke(d.id, 'mat-khau-moi-2026');
    });
    await see('không còn trong tài khoản', { exact: false });
    await until('host is free', async () => !(await sim.state()).controlled, 5000);
    await page.reload();
    await page.getByRole('heading', { name: 'Đăng nhập' }).waitFor();
  });

  await step('server down: show the error, keep the key, allow a retry', async () => {
    const s2 = await serve();
    await page.goto(s2.url);
    await button('Chưa có tài khoản? Tạo mới').click();
    await signIn('First web');
    await see('Lưu mã khôi phục');
    await shot('10-recovery-codes');
    const code = await page.locator('.codes code').first().textContent();
    assert.equal(await page.locator('.codes li').count(), 8);
    assert.ok(await button('Tiếp tục').isDisabled());
    await page.getByLabel('Tôi đã lưu').check();
    await button('Tiếp tục').click();
    await see('Chưa có máy nào để điều khiển.', { exact: false });
    await page.route('**/api/v1/**', (r) => r.abort());
    await page.reload();
    await see('Không nối được tới máy chủ.');
    await page.unroute('**/api/v1/**');
    await button('Thử lại').click();
    await see('Chưa có máy nào để điều khiển.', { exact: false });

    // The simulator signs in and the web app approves it; then the web app signs out and returns with a recovery code.
    const b = await launchSim('Host B', ['--approve=off'], s2.url);
    await button('Xem mã và duyệt Host B').click();
    await approve();
    await button('Điều khiển Host B').waitFor();
    await button('Tài khoản').click();
    await button('Đăng xuất').click();
    await page.locator('dialog').getByRole('button', { name: 'Đăng xuất', exact: true }).click();
    await see('Đã đăng xuất.');
    await signIn('Recovered web');
    await button('Không còn thiết bị nào để duyệt? Dùng mã khôi phục').click();
    await page.getByLabel('Mã khôi phục').fill('SAI-MA');
    await button('Vào bằng mã này').click();
    await see('Mã khôi phục không đúng hoặc đã dùng.');
    await page.getByLabel('Mã khôi phục').fill(code);
    await button('Vào bằng mã này').click();
    await button('Xác minh Host B').click();
    await button('Mã khớp, tin thiết bị').click();
    await button('Điều khiển Host B').click();
    await see('Máy kia chưa tin thiết bị này.', { exact: false });
    await b.app.close();
    await s2.close();
  });

  await step('new device from the internet after too many wrong passwords: refused until an approved device lets one in', async () => {
    const home = await serve({ tunnelPort: 0, strangerTries: 0 });
    const outside = `http://localhost:${home.tunnelPort}`;
    await page.goto(home.url);
    await button('Chưa có tài khoản? Tạo mới').click();
    await signIn('Home browser');
    await page.getByLabel('Tôi đã lưu').check();
    await button('Tiếp tục').click();
    await see('Chưa có máy nào để điều khiển.', { exact: false });

    await page.goto(outside);
    await signIn('Away browser');
    await see('máy chủ tạm không nhận thiết bị mới từ ngoài', { exact: false });
    await shot('13-pairing-closed');

    const openDoor = async () => {
      await button('Thêm thiết bị').click();
      await page.getByText('Thiết bị mới báo máy chủ tạm không nhận?').click();
      await confirmWith(PASS);
      await button('Cho thiết bị mới vào từ internet, 10 phút').click();
      await see('Một thiết bị mới đăng nhập được tới', { exact: false });
    };
    await page.goto(home.url);
    await openDoor();
    await shot('14-add-device');
    await button('Đóng').click();
    await button('Thêm thiết bị').click();
    await see('Một thiết bị mới đăng nhập được tới', { exact: false });
    // The request arrives while the dialog is open: it gives way to the request.
    const { LRemoteClient, MemoryStore } = await import('@lremote/core');
    const phone = new LRemoteClient({ store: new MemoryStore() });
    await phone.login({ serverUrl: outside, email: EMAIL, password: PASS, name: 'Away phone', platform: 'ios', canHost: false });
    await button('Xem mã và duyệt Away phone').waitFor();
    await page.locator('dialog').waitFor({ state: 'detached' });
    await button('Lịch sử').click();
    await see('Mở cho thiết bị mới từ internet');
    await button('Đóng').click();

    // One opening admits one device only.
    await page.goto(outside);
    await signIn('Away browser');
    await see('máy chủ tạm không nhận thiết bị mới từ ngoài', { exact: false });
    await page.goto(home.url);
    await openDoor();
    await page.goto(outside);
    await signIn('Away browser');
    await see('Chờ duyệt trình duyệt này');
    await page.goto(home.url);
    await page.locator('li', { hasText: 'Away browser' }).getByRole('button', { name: 'Xem mã và duyệt Away browser' }).click();
    await approve();
    await page.goto(outside);
    await see('Chưa có máy nào để điều khiển.', { exact: false });
    phone.disconnect();
    await home.close();
  });

  await step('second step, notices, and the password again when the day is over', async () => {
    const s2 = await serve({ webSignInMs: 6000 });
    await page.goto(s2.url);
    await button('Chưa có tài khoản? Tạo mới').click();
    await signIn('Home browser');
    await page.getByLabel('Tôi đã lưu').check();
    await button('Tiếp tục').click();
    await button('Tài khoản').click();
    await button('Xác thực hai bước Đang tắt').click();
    await confirmWith('sai-mat-khau-1');
    await button('Tiếp').click();
    await see('Mật khẩu không đúng.', { exact: false });
    await confirmWith(PASS);
    await button('Tiếp').click();
    const secret = await page.locator('.secret code').textContent();
    // One code is good for one use, so take the one before, this one and the next.
    const now = stepAt(Date.now());
    const [first, second, third] = [now - 1, now, now + 1].map((n) => codeAt(secret, n));
    const read = await page.evaluate(async () => {
      if (!('BarcodeDetector' in window)) return null;
      const svg = new XMLSerializer().serializeToString(document.querySelector('.qr'));
      const img = new Image(300, 300);
      img.src = `data:image/svg+xml,${encodeURIComponent(svg)}`;
      await img.decode();
      return (await new window.BarcodeDetector({ formats: ['qr_code'] }).detect(await createImageBitmap(img)))[0]?.rawValue ?? null;
    }).catch(() => null);
    if (read) assert.match(read, new RegExp(`secret=${secret}`));
    await shot('15-second-step');
    await page.getByLabel('Mã xác thực').fill('000000');
    await button('Bật').click();
    await see('Mã chưa đúng.', { exact: false });
    await page.getByLabel('Mã xác thực').fill(first);
    await button('Bật').click();
    await see('Đã bật.', { exact: false });
    await button('Đóng').click();

    // Someone who knows the password but has no code: refused, and the owner hears about it at once.
    const { LRemoteClient, MemoryStore } = await import('@lremote/core');
    const thief = () => new LRemoteClient({ store: new MemoryStore() }).login({ serverUrl: s2.url, email: EMAIL, password: PASS, name: 'Thief', platform: 'windows', canHost: false, code: '111111' }).then(() => 'in', (e) => e.code);
    for (let i = 0; i < 3; i++) assert.equal(await thief(), 'bad_code');
    await see('Có người biết mật khẩu của bạn');
    await shot('16-notice');
    await button('Đã hiểu').click();
    await button('Lịch sử').click();
    await see('Đúng mật khẩu, sai mã xác thực 3 lần');
    await see('Bật xác thực hai bước');
    await shot('17-history');
    await button('Đóng').click();

    await page.waitForTimeout(6000);
    await page.reload();
    await page.getByRole('heading', { name: 'Đăng nhập lại' }).waitFor();
    assert.equal(await page.getByLabel('Email').inputValue(), EMAIL);
    await page.getByLabel('Mật khẩu', { exact: true }).fill(PASS);
    await button('Đăng nhập').click();
    await page.getByLabel('Mã xác thực').fill(second);
    await shot('18-sign-in-again');
    await button('Đăng nhập').click();
    await see('Chưa có máy nào để điều khiển.', { exact: false });
    await button('Tài khoản').click();
    await button('Xác thực hai bước Đang bật').click();
    await confirmWith(PASS);
    await page.getByLabel('Mã xác thực').fill(third);
    await button('Tắt').click();
    await see('Đã tắt.', { exact: false });
    await button('Đóng').click();
    await s2.close();
    return read ? 'the QR code reads right' : 'QR code not read here';
  });

  await step('no JavaScript or CSP errors on the page', async () => {
    const real = errors.filter((e) => !/Failed to load resource|WebSocket connection|ERR_INTERNET_DISCONNECTED|ERR_FAILED/.test(e));
    assert.deepEqual(real, []);
  });
} finally {
  await Promise.allSettled(closers.map((f) => f()));
  await server.close();
  xvfb?.kill();
  rmSync(tmp, { recursive: true, force: true });
}
console.log(failed ? `\n${failed} step(s) failed` : '\nAll steps passed');
process.exit(failed ? 1 : 0);
