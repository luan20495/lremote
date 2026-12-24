/**
 * Clicks and drags in a real desktop session, with two real apps on one screen: B controls A, and both see the same
 * display. Meant for Windows, where pressing a title bar used to hang the app being controlled; see
 * .github/workflows/windows.yml. Also runs on Linux with E2E_LINUX=1, a display and a window manager, to debug the test itself.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import electronPath from 'electron';
import { _electron } from 'playwright-core';
import { start } from '../apps/server/dist/app.js';
import { loadConfig } from '../apps/server/dist/config.js';

const root = join(import.meta.dirname, '..');
const tmp = mkdtempSync(join(tmpdir(), 'lremote-win-'));
const shots = process.env.E2E_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, fn, ms = 20_000) => {
  const t = Date.now();
  let last;
  while (Date.now() - t < ms) {
    try {
      // A hung app never answers, so do not wait for it forever.
      const v = await Promise.race([fn(), sleep(3000).then(() => { throw new Error('no answer'); })]);
      if (v) return v;
    } catch (e) { last = e; }
    await sleep(100);
  }
  throw new Error(`Timed out: ${what}${last ? ` (${last.message.split('\n')[0]})` : ''}`);
};
let failed = 0;
const step = async (name, fn) => {
  const t = Date.now();
  try {
    const note = await fn();
    console.log(`ok   ${name}${note ? `: ${note}` : ''} (${Date.now() - t} ms)`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n     ${e.message.split('\n')[0]}`);
  }
};

const server = await start({ ...loadConfig({ PORT: '0' }), dataDir: ':memory:', ipLimitScale: 100 });
const apps = [];
const launch = async (name) => {
  const app = await _electron.launch({
    executablePath: electronPath, env: { ...process.env, HTTPS_PROXY: '', https_proxy: '', HTTP_PROXY: '', http_proxy: '' },
    args: [...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), join(root, 'apps/desktop'), `--data=${join(tmp, name)}`],
  });
  apps.push(app);
  app.process().stderr?.on('data', (d) => /input:|SendInput/.test(d) && console.log(`[${name}]`, String(d).trim()));
  const win = (part) => until(`window ${part}`, async () => app.windows().find((w) => w.url().includes(`/${part}.html`) && !w.isClosed()));
  const ui = await win('ui');
  ui.setDefaultTimeout(20_000);
  return { app, win, ui };
};
const account = async ({ ui }, name, create) => {
  if (create) await ui.getByText('Chưa có tài khoản?').click();
  await ui.getByLabel('Máy chủ').fill(server.url);
  await ui.getByLabel('Email').fill('test@example.test');
  await ui.getByLabel('Mật khẩu').fill('a rather long password 2026');
  if (create) await ui.getByLabel('Tên máy này').fill(name);
  await ui.getByRole('button', { name: create ? 'Tạo tài khoản' : 'Đăng nhập' }).click();
};
/** Bounds of one of A's windows, in the 0..1 coordinates of the display that input uses. */
const windowOf = (A, page) => A.app.evaluate(({ BrowserWindow, screen }, page) => {
  const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes(`/${page}.html`));
  const d = screen.getPrimaryDisplay().bounds;
  const [b, c] = [w.getBounds(), w.getContentBounds()];
  // On X11 the window manager draws the title bar outside the bounds.
  if (process.platform === 'linux' && page === 'ui') Object.assign(b, { y: b.y - 20, height: b.height + 20 });
  return { visible: w.isVisible(), min: w.isMinimized(), px: b, x: (b.x - d.x) / d.width, y: (b.y - d.y) / d.height, w: b.width / d.width, title: (c.y - b.y) / d.height, dw: d.width, dh: d.height };
}, page);

const A = await launch('A');
await account(A, 'A', true);
await A.ui.getByRole('button', { name: 'Đã lưu' }).click();
await A.ui.getByRole('button', { name: 'Cho phép', exact: true }).click();
const B = await launch('B');
await account(B, 'B', false);
await A.ui.getByRole('button', { name: 'Mã giống hệt, duyệt' }).click();
await B.ui.getByRole('button', { name: 'Không, chỉ dùng' }).click();
await B.ui.getByRole('button', { name: 'Điều khiển' }).click();
const remote = await B.win('remote');
await until('B controls A', () => remote.evaluate(() => session.state === 'connected' && session.info?.canInput), 40_000);
console.log('B controls A');
// Keep B's windows out of the way: input is sent through its session, not by touching its window.
await B.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.webContents.getURL().includes('/agent.html') || w.hide()));
await A.app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('/ui.html')); w.setBounds({ x: 60, y: 120, width: 740, height: 540 }); w.show(); w.focus(); });
await sleep(1000);
const button = (down, x, y) => remote.evaluate(([d, x, y]) => session.button(0, d, x, y), [down, x, y]);
const move = (x, y) => remote.evaluate(([x, y]) => session.move(x, y), [x, y]);
const click = async (x, y) => {
  await move(x, y);
  await sleep(300);
  await remote.evaluate(([x, y]) => session.click(x, y), [x, y]);
};
const alive = () => until('the main process of A answers', () => A.app.evaluate(() => 1), 6000);
const screenshot = async (name) => { if (shots) await A.app.evaluate(async ({ desktopCapturer }) => (await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1024, height: 768 } }))[0].thumbnail.toPNG().toString('base64')).then(async (b) => (await import('node:fs')).writeFileSync(join(shots, `${name}.png`), Buffer.from(b, 'base64'))).catch(() => undefined); };

await step('a click inside the window of A', async () => {
  const w = await windowOf(A, 'ui');
  const tab = await A.ui.getByRole('button', { name: 'Cài đặt' }).boundingBox();
  await click(w.x + (tab.x + tab.width / 2) / w.dw, w.y + w.title + (tab.y + tab.height / 2) / w.dh);
  await until('settings open', () => A.ui.getByText('Khi thiết bị đã duyệt').isVisible(), 6000);
});
await screenshot('1-settings');

await step('dragging the title bar moves the window, and A keeps answering', async () => {
  const w = await windowOf(A, 'ui');
  const [x, y] = [w.x + w.w / 2, w.y + w.title / 2];
  await move(x, y);
  await sleep(200);
  await button(true, x, y);
  for (let i = 1; i <= 10; i++) { await move(x + (i * 0.01), y + (i * 0.005)); await sleep(30); }
  await button(false, x + 0.1, y + 0.05);
  await alive();
  const after = await windowOf(A, 'ui');
  assert.ok(after.px.x - w.px.x > 40, `moved by ${after.px.x - w.px.x} px`);
  return `moved by ${after.px.x - w.px.x},${after.px.y - w.px.y} px`;
});

await step('holding the button still on the title bar for 2 seconds does not hang A', async () => {
  const w = await windowOf(A, 'ui');
  await move(w.x + w.w / 2, w.y + w.title / 2);
  await button(true, w.x + w.w / 2, w.y + w.title / 2);
  await sleep(2000);
  await button(false, w.x + w.w / 2, w.y + w.title / 2);
  await alive();
});

await step('the sign shrinks to a mark and the freed area is not covered', async () => {
  const b = await until('small sign', async () => { const s = await windowOf(A, 'banner'); return s.visible && s.px.width <= 80 && s.px.height <= 16 && s.px; }, 12_000);
  await screenshot('2-small-sign');
  return `${b.width}×${b.height}`;
});

await step('the close button of A works from B', async () => {
  const w = await windowOf(A, 'ui');
  await click(w.x + w.w - (process.platform === 'win32' ? 24 : 14) / w.dw, w.y + Math.min(w.title / 2, 12 / w.dh));
  await until('the window closes', async () => !(await windowOf(A, 'ui')).visible, 6000);
  await alive();
});
await screenshot('3-closed');

await step('the sign opens under the pointer of B, and its button ends the session', async () => {
  const small = await windowOf(A, 'banner');
  await move(small.x + small.w / 2, small.y + 4 / small.dh);
  await until('open', async () => (await windowOf(A, 'banner')).px.width > 300, 6000);
  await screenshot('4-open-sign');
  const s = await windowOf(A, 'banner');
  const b = await (await A.win('banner')).getByRole('button', { name: 'Ngắt' }).boundingBox();
  await click(s.x + (b.x + b.width / 2) / s.dw, s.y + (b.y + b.height / 2) / s.dh);
  await until('ended', () => remote.evaluate(() => session.state === 'ended'), 6000);
});

console.log(failed ? `${failed} FAILED` : 'All steps passed');
for (const a of apps) a.process().kill();
await sleep(500);
process.exit(failed ? 1 : 0);
