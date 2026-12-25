/**
 * Clicks and drags in a real desktop session, with two real apps on one screen: B controls A, and both see the same
 * display. Meant for Windows, where a remote click on the close button used to hang the app being controlled; see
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
import { approveIn, launchViewer } from './viewer.mjs';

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
/** A hung app never answers: give up on it, or the whole run hangs too. */
const soon = (what, p, ms = 5000) => Promise.race([p, sleep(ms).then(() => { throw new Error(`${what}: no answer within ${ms / 1000} s`); })]);
setTimeout(() => { console.log('FAILED: the whole test took more than 14 minutes'); process.exit(1); }, 840_000).unref();
let failed = 0;
/** E2E_ONLY: part of a name, to repeat some steps without the others. */
const only = process.env.E2E_ONLY && new RegExp(process.env.E2E_ONLY);
const step = async (name, fn) => {
  if (only && !only.test(name)) return;
  const t = Date.now();
  try {
    const note = await fn();
    console.log(`ok   ${name}${note ? `: ${note}` : ''} (${Date.now() - t} ms)`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n     ${e.message.split('\n').filter((l) => l.trim()).slice(0, 8).join(' | ')}`);
  }
};

const server = await start({ ...loadConfig({ PORT: '0' }), dataDir: ':memory:', ipLimitScale: 100 });
const apps = [];
const launch = async (name) => {
  const folder = join(tmp, `files-${name}`);
  (await import('node:fs')).mkdirSync(folder);
  const app = await _electron.launch({
    executablePath: electronPath, env: { ...process.env, LREMOTE_DOWNLOADS: folder, HTTPS_PROXY: '', https_proxy: '', HTTP_PROXY: '', http_proxy: '' },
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
const windowOf = (A, page) => soon(`window ${page}`, A.app.evaluate(({ BrowserWindow, screen }, page) => {
  const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes(`/${page}.html`));
  const d = screen.getPrimaryDisplay().bounds;
  const [b, c] = [w.getBounds(), w.getContentBounds()];
  // On X11 the window manager draws the title bar outside the bounds.
  if (process.platform === 'linux' && page === 'ui') Object.assign(b, { y: b.y - 20, height: b.height + 20 });
  return { visible: w.isVisible(), min: w.isMinimized(), px: b, x: (b.x - d.x) / d.width, y: (b.y - d.y) / d.height, w: b.width / d.width, title: (c.y - b.y) / d.height, dw: d.width, dh: d.height };
}, page));

const A = await launch('A');
await account(A, 'A', true);
await A.ui.getByRole('button', { name: 'Đã lưu' }).click();
await A.ui.getByRole('button', { name: 'Cho phép', exact: true }).click();
await A.ui.evaluate(() => desktop.setSettings({ askWho: false }));
const B = await launch('B');
await account(B, 'B', false);
await approveIn(A.ui, 'a rather long password 2026');
await B.ui.getByRole('button', { name: 'Không, chỉ dùng' }).click();
await B.ui.getByRole('button', { name: 'Điều khiển' }).click();
const remote = await B.win('remote');
remote.on('console', (m) => console.log('[remote]', m.text()));
// B stands on the PC it controls, so its window disappears whenever that PC shows the lock screen, and a hidden window draws nothing.
await B.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('/remote.html')).webContents.setBackgroundThrottling(false));
(await A.win('agent')).on('console', (m) => console.log('[agent]', m.text()));
const again = setInterval(() => void remote.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => x.innerText === 'Kết nối lại'); if (b) { console.log(document.querySelector('.over').innerText); b.click(); } }).catch(() => undefined), 5000);
await until('B controls A', () => remote.evaluate(() => globalThis.session?.state === 'connected' && session.info?.canInput), 60_000).catch(async (e) => {
  console.log('     B shows:', await remote.evaluate(() => document.body.innerText.replace(/\n+/g, ' | ')).catch((x) => x.message));
  throw e;
});
clearInterval(again);
console.log('B controls A');
await remote.evaluate(() => session.on('cursor', (c) => { window.shape = c; }));
// Keep B's windows out of the way: input is sent through its session, not by touching its window.
await B.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.webContents.getURL().includes('/agent.html') || w.hide()));
await A.app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('/ui.html')); w.setBounds({ x: 60, y: 120, width: 740, height: 540 }); w.show(); w.focus(); });
await sleep(1000);
const button = (down, x, y) => soon('B', remote.evaluate(([d, x, y]) => session.button(0, d, x, y), [down, x, y]));
const move = (x, y) => soon('B', remote.evaluate(([x, y]) => session.move(x, y), [x, y]));
const click = async (x, y) => {
  await move(x, y);
  await sleep(300);
  await soon('B', remote.evaluate(([x, y]) => session.click(x, y), [x, y]));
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

/** What is on the screen at these points, as [red, green, blue]. */
const colours = (points) => soon('screenshot', A.app.evaluate(async ({ desktopCapturer, screen }, points) => {
  const d = screen.getPrimaryDisplay();
  const image = (await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor) } }))[0].thumbnail;
  const { width } = image.getSize();
  const px = image.toBitmap();
  return points.map(([x, y]) => { const i = (Math.round(y * d.scaleFactor) * width + Math.round(x * d.scaleFactor)) * 4; return [px[i + 2], px[i + 1], px[i]]; });
}, points), 10_000);

await step('the sign shrinks to a mark, stays visible, and clicks beside it reach the window underneath', async () => {
  // A window under the sign that counts clicks.
  await soon('A', A.app.evaluate(async ({ BrowserWindow, screen }) => {
    const d = screen.getPrimaryDisplay().workArea;
    const w = (globalThis.under = new BrowserWindow({ frame: false, x: Math.round(d.x + d.width / 2 - 300), y: d.y, width: 600, height: 100 }));
    await w.loadURL('data:text/html,<body style="margin:0;height:100vh;background:rgb(0,0,255)" onpointerdown="window.n=(window.n||0)+1">');
  }), 10_000);
  await move(0.5, 0.95);
  const seen = [];
  const small = await until('a smaller window or shape', async () => {
    const s = await windowOf(A, 'banner');
    const at = `${s.px.width}×${s.px.height} at ${s.px.x},${s.px.y}`;
    if (seen.at(-1) !== at) seen.push(at);
    return s.px.height <= 16 && s;
  }, 12_000).catch(() => null);
  console.log(`     window of the sign over time: ${seen.join(' -> ')}`);
  await screenshot('2-small-sign');
  const u = await soon('A', A.app.evaluate(() => under.getBounds()));
  const [cx, top] = [u.x + u.width / 2, u.y];
  if (process.platform === 'win32') {
    const [mark, left, right, below] = await colours([[cx - 25, top + 4], [cx - 50, top + 5], [cx + 50, top + 5], [cx, top + 25]]);
    console.log(`     colours: mark ${mark}, left ${left}, right ${right}, below ${below}`);
    assert.ok(mark[0] > 120 && mark[2] < 120, 'the mark is red');
    for (const c of [left, right, below]) assert.ok(c[2] > 200 && c[0] < 60, 'only the mark covers the window underneath');
  }
  const w = await windowOf(A, 'banner');
  const count = () => soon('A', A.app.evaluate(() => under.webContents.executeJavaScript('window.n || 0')));
  let n = 0;
  for (const [dx, dy] of [[-50, 5], [50, 5], [0, 25], [150, 30]]) {
    await click((cx + dx) / w.dw, (top + dy) / w.dh);
    n++;
    await until(`click ${dx},${dy} from the top centre`, async () => (await count()) === n, 3000);
  }
  await soon('A', A.app.evaluate(() => under.destroy()));
  return small ? `the window is ${small.px.width}×${small.px.height}` : 'the window stayed large and was cut to shape';
});

/** The buttons of the title bar, counted from the right: 0 closes, 1 maximises, 2 minimises. */
const press = async (k) => {
  const w = await windowOf(A, 'ui');
  const [edge, each] = process.platform === 'win32' ? [24, 46] : [14, 16];
  await click(w.x + w.w - (edge + k * each) / w.dw, w.y + Math.min(w.title / 2, 12 / w.dh));
};
const show = () => soon('A', A.app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('/ui.html')); w.restore(); w.show(); w.focus(); }));

await step('minimise and maximise from B', async () => {
  const before = await windowOf(A, 'ui');
  await press(1);
  await until('maximised', async () => (await windowOf(A, 'ui')).px.width > before.px.width + 100, 6000);
  await soon('A', A.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('/ui.html')).unmaximize()));
  await until('back', async () => (await windowOf(A, 'ui')).px.width === before.px.width, 6000);
  await sleep(500);
  await press(2);
  await until('minimised', async () => (await windowOf(A, 'ui')).min, 6000);
  await show();
  await until('restored', async () => !(await windowOf(A, 'ui')).min, 6000);
  await sleep(500);
  await alive();
});

await step('the close button of A works from B', async () => {
  await press(0);
  await until('the window closes', async () => !(await windowOf(A, 'ui')).visible, 6000);
  await alive();
});
await screenshot('3-closed');

if (process.env.E2E_LOWERED === '1') await step('B is told when the window in use has higher rights, and when it no longer does', async () => {
  const { default: koffi } = await import('koffi');
  const user32 = koffi.load('user32.dll');
  const RECT = koffi.struct({ left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' });
  const FindWindowW = user32.func('intptr __stdcall FindWindowW(str16 name, str16 title)');
  const GetWindowRect = user32.func('__stdcall', 'GetWindowRect', 'int', ['intptr', koffi.out(koffi.pointer(RECT))]);
  const r = {};
  const w = FindWindowW('Notepad', null);
  assert.ok(w && GetWindowRect(w, r), 'Notepad is open');
  const [sx, sy] = [user32.func('int __stdcall GetSystemMetrics(int i)')(0), user32.func('int __stdcall GetSystemMetrics(int i)')(1)];
  const refused = () => soon('B', remote.evaluate(() => session.info.refused));
  assert.equal(await refused(), false);
  await click((r.left + r.right) / 2 / sx, (r.top + r.bottom) / 2 / sy);
  await screenshot('3b-higher-rights');
  await until('B is told', async () => (await refused()) === true, 6000);
  await show();
  await sleep(500);
  const own = await windowOf(A, 'ui');
  await click(own.x + own.w / 2, own.y + own.title + 40 / own.dh);
  await until('B is told again', async () => (await refused()) === false, 6000);
});

/** A window of A that writes down what reaches it. */
const probe = {
  async open() {
    await soon('A', A.app.evaluate(async ({ BrowserWindow, screen }) => {
      const d = screen.getPrimaryDisplay().workArea;
      const w = (globalThis.probe = new BrowserWindow({ x: d.x + 20, y: d.y + d.height - 320, width: 420, height: 300 }));
      await w.loadURL('data:text/html,<body style="margin:0;height:100vh;cursor:text">');
      await w.webContents.executeJavaScript('log = []; for (const t of ["mousedown", "mouseup", "wheel", "mousemove", "keydown"]) addEventListener(t, (e) => { e.preventDefault(); log.push([t, e.button, e.wheelDeltaY ?? 0, e.ctrlKey, e.key]); }, { passive: false }); 0');
      w.focus();
    }), 10_000);
    const [b, d] = await soon('A', A.app.evaluate(({ screen }) => [probe.getContentBounds(), screen.getPrimaryDisplay().bounds]));
    this.at = [(b.x + b.width / 2 - d.x) / d.width, (b.y + b.height / 2 - d.y) / d.height];
    await move(...this.at);
    await sleep(500);
  },
  log: (type) => soon('A', A.app.evaluate((_e, t) => probe.webContents.executeJavaScript(`log.filter((e) => e[0] === ${JSON.stringify(t)})`), type)),
  clear: () => soon('A', A.app.evaluate(() => probe.webContents.executeJavaScript('log.length = 0'))),
  close: () => soon('A', A.app.evaluate(() => probe.destroy())),
};
const details = async () => {
  await probe.open();
  await click(...probe.at);
  await sleep(300);
  await probe.clear();
  for (const b of [3, 4]) await remote.evaluate(([b, x, y]) => session.click(x, y, b), [b, ...probe.at]);
  await until('both side buttons', async () => (await probe.log('mousedown')).map((e) => e[1]).join() === '3,4', 3000).catch(async (e) => { throw new Error(`${e.message}, got ${JSON.stringify([await probe.log('mousedown'), await probe.log('mouseup')])}`); });
  await probe.clear();
  // Chromium adds up wheel events that come close together, so do these apart.
  const turn = async (go) => {
    await probe.clear();
    await remote.evaluate(go);
    await sleep(500);
    return (await probe.log('wheel')).reduce((n, e) => n + e[2], 0);
  };
  // With patience: a slow runner may take longer than usual, but nothing may get lost. Not two at the same moment, as no
  // hand can turn a wheel: on a fast runner Chromium then loses some, also when this process sends them itself.
  await probe.clear();
  const wheel = async () => (await probe.log('wheel')).reduce((n, e) => n + e[2], 0);
  for (let i = 0; i < 40; i++) {
    await remote.evaluate(() => session.wheel(0, 100, true));
    await sleep(40);
  }
  await until('forty steps', async () => (await wheel()) === -4800, 5000).catch(() => undefined);
  const steps = await wheel();
  const fine = await turn(() => { return new Promise((ok) => { let i = 0; const t = setInterval(() => { session.wheel(0, -10); if (++i === 5) { clearInterval(t); ok(); } }, 50); }); });
  assert.equal(steps, -4800, 'forty steps of 120');
  // X11 knows only whole steps.
  if (process.platform === 'win32') assert.equal(fine, 60, `a trackpad moves by less than a step: ${fine}`);
  await probe.clear();
  await remote.evaluate(() => session.pinch(-12));
  await until('Ctrl and the wheel', async () => (await probe.log('wheel')).some((e) => e[3] && e[2] > 0), 3000);
  const shape = await until('the text pointer', () => remote.evaluate(() => window.shape?.url.length > 100 && [window.shape.x, window.shape.y, window.shape.scale].join()), 5000);
  await probe.close();
  return `pointer ${shape}`;
};
await step('side buttons, exact wheel steps, pinching and the shape of the pointer', details);

await step('files: one goes to A, and one is chosen from B in the window that opens in front on A', async () => {
  const { existsSync, mkdirSync, readFileSync, writeFileSync } = await import('node:fs');
  mkdirSync(join(tmp, 'here'), { recursive: true });
  const [name, content] = ['báo cáo tháng 12.txt', 'Tiếng Việt '.repeat(100_000)];
  await remote.evaluate(([name, content]) => { const f = new File([content], name); session.files.send({ name, size: f.size, read: async (at, n) => new Uint8Array(await f.slice(at, at + n).arrayBuffer()) }); }, [name, content]);
  await until('on A', () => existsSync(join(tmp, 'files-A', name)) && readFileSync(join(tmp, 'files-A', name), 'utf8') === content, 15_000);
  assert.match(readFileSync(`${join(tmp, 'files-A', name)}:Zone.Identifier`, 'utf8'), /ZoneId=3/, 'Windows knows that it came from elsewhere');
  const path = join(tmp, 'here', 'từ A.txt');
  writeFileSync(path, content);
  await remote.evaluate(() => session.askForFiles());
  await sleep(4000);
  await screenshot('3e-choose-files');
  await remote.evaluate((path) => session.text(path), path);
  await sleep(700);
  await remote.evaluate(() => { session.key('Enter', true); session.key('Enter', false); });
  await until('on B', () => existsSync(join(tmp, 'files-B', 'từ A.txt')) && readFileSync(join(tmp, 'files-B', 'từ A.txt'), 'utf8') === content, 15_000);
  await sleep(1000);
});

if (process.env.E2E_LOWERED === '1') await step('an administrator window in front blocks the mouse over every window: B is told, and told again when it is gone', async () => {
  const { writeFileSync, existsSync } = await import('node:fs');
  const pointer = () => soon('A', A.app.evaluate(({ screen }) => { const p = screen.getCursorScreenPoint(); const d = screen.getPrimaryDisplay().bounds; return [p.x / d.width, p.y / d.height]; }));
  const refused = () => soon('B', remote.evaluate(() => session.info.refused));
  await probe.open();
  await click(...probe.at);
  await sleep(300);
  await probe.clear();
  const [x, y] = probe.at;
  writeFileSync(process.env.E2E_FRONT, '');
  await until('Notepad in front', () => !existsSync(process.env.E2E_FRONT), 5000);
  await sleep(500);
  for (let i = 0; i < 40; i++) { await move(x + i / 1000, y - i / 1000); await sleep(40); }
  const [px, py] = await pointer();
  const moves = Math.hypot(px - x - 0.039, py - y + 0.039) < 0.01;
  await click(x, y);
  await sleep(500);
  const clicks = (await probe.log('mousedown')).length;
  await screenshot('3c-administrator-in-front');
  console.log(`     administrator window in front: the pointer ${moves ? 'moves' : 'does not move'}, a click on an ordinary window ${clicks ? 'arrives' : 'does not arrive'}, B told: ${await refused()}`);
  assert.equal(await refused(), true);
  // Tried on 2026-12-24 and found useless, without higher rights: showing the desktop through the shell in three ways, restoring or focusing an own window.
  const away = `${process.env.E2E_FRONT}-away`;
  writeFileSync(away, '');
  await until('Notepad put away', () => !existsSync(away), 5000);
  await sleep(500);
  for (let i = 0; i < 40; i++) { await move(0.3 + i / 1000, 0.5); await sleep(40); }
  const [qx] = await pointer();
  assert.ok(Math.abs(qx - 0.339) < 0.01, `the pointer moves again: ${qx}`);
  await until('B is told that it is over', async () => (await refused()) === false, 3000);
  await probe.close();
  await show();
  await sleep(500);
});

/** Control of administrator windows, with the real service and helper. */
const { existsSync } = await import('node:fs');
const service = join(root, 'apps/desktop/native/LRemoteService.exe');
if (process.env.E2E_LOWERED === '1' && existsSync(service)) {
  const { readFileSync, rmSync, writeFileSync } = await import('node:fs');
  const { default: koffi } = await import('koffi');
  const { connect } = await import('node:net');
  const asAdministrator = async (...command) => {
    const f = process.env.E2E_FRONT;
    writeFileSync(`${f}-tmp2`, JSON.stringify(command));
    (await import('node:fs')).renameSync(`${f}-tmp2`, `${f}-run`);
    await until(`${command[1]} done`, async () => existsSync(`${f}-done`), 60_000);
    const r = JSON.parse(readFileSync(`${f}-done`, 'utf8'));
    rmSync(`${f}-done`);
    return r;
  };
  const folder = `${process.env.ProgramFiles}\\LRemote Input`;
  const pc = await (await A.win('agent')).evaluate(() => agent.client.identity.publicKey);
  const b = await remote.evaluate(() => session.client.identity.publicKey);
  const stranger = (await (await import('../packages/protocol/dist/index.js')).generateDeviceKey()).publicKey;
  const reaches = () => soon('B', remote.evaluate(() => session.reachesAdministrator));
  const user32 = koffi.load('user32.dll');
  const FindWindowW = user32.func('intptr __stdcall FindWindowW(str16 name, str16 title)');
  const GetWindowTextW = user32.func('int __stdcall GetWindowTextW(intptr window, void *text, int size)');
  const title = () => { const t = Buffer.alloc(400); const n = GetWindowTextW(FindWindowW('Notepad', null), t, 200); return t.toString('utf16le', 0, n * 2); };

  /** From the moment B moves to the moment the pointer of this machine is there. Both run here, so one clock serves both. */
  const delay = async () => {
    const GetCursorPos = user32.func('int __stdcall GetCursorPos(_Out_ int *point)');
    const all = [];
    for (let i = 0; i < 60; i++) {
      const before = [0, 0];
      GetCursorPos(before);
      await sleep(30);
      const sent = remote.evaluate((x) => { const t = performance.timeOrigin + performance.now(); session.move(x, 0.4); return t; }, 0.3 + (i % 2) / 10);
      const now = [0, 0];
      let at = 0;
      for (const end = Date.now() + 500; Date.now() < end; await new Promise((r) => setImmediate(r))) {
        GetCursorPos(now);
        if (now[0] !== before[0]) { at = performance.timeOrigin + performance.now(); break; }
      }
      if (at) all.push(at - (await sent));
    }
    all.sort((a, b) => a - b);
    return `pointer after ${all[all.length >> 1]?.toFixed(1)} ms, 90 % within ${all[Math.floor(all.length * 0.9)]?.toFixed(1)} ms (${all.length} of 60)`;
  };
  await step('turned on for another device only: B is refused and keeps the ordinary way', async () => {
    const r = await asAdministrator(service, 'input-on', pc, stranger);
    const log = `${folder}\\setup.log`;
    if (r.code) throw new Error(`exit code ${r.code} ${r.out} ${existsSync(log) ? readFileSync(log, 'utf8') : ''}`);
    await sleep(6000);
    if (existsSync(log)) console.log(`     setup.log: ${readFileSync(log, 'utf8').trim()}`);
    const all = await asAdministrator('powershell', '-NoProfile', '-Command', 'query session; Get-Process LRemoteInput | Format-Table Id, SessionId, WorkingSet64 -AutoSize | Out-String; whoami /groups | Select-String Label');
    console.log(all.out.split('\n').filter((l) => l.trim()).map((l) => `     ${l.trimEnd()}`).join('\n'));
    assert.equal(await reaches(), false);
    console.log(`     the ordinary way: ${await delay()}`);
    await probe.open();
    await click(...probe.at);
    await until('the click arrives', async () => (await probe.log('mousedown')).length === 1, 3000);
    await probe.close();
  });

  await step('turned on for B: the pointer moves, clicks arrive and text lands while an administrator window is in front', async () => {
    assert.equal((await asAdministrator(service, 'rights', '-', pc, b)).code, 0);
    await until('the helper accepts B', reaches, 15_000).catch((e) => { throw new Error(`${e.message} setup.log: ${existsSync(`${folder}\\setup.log`) ? readFileSync(`${folder}\\setup.log`, 'utf8').replace(/\r?\n/g, '; ') : 'none'}`); });
    await probe.open();
    await click(...probe.at);
    await sleep(300);
    await probe.clear();
    const RECT = koffi.struct({ left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' });
    writeFileSync(process.env.E2E_FRONT, '');
    await until('Notepad in front', async () => !existsSync(process.env.E2E_FRONT), 5000);
    await sleep(500);
    const [x, y] = probe.at;
    for (let i = 0; i < 40; i++) { await move(x + i / 1000, y - i / 1000); await sleep(40); }
    const p = await soon('A', A.app.evaluate(({ screen }) => { const p = screen.getCursorScreenPoint(); const d = screen.getPrimaryDisplay().bounds; return [p.x / d.width, p.y / d.height]; }));
    assert.ok(Math.hypot(p[0] - x - 0.039, p[1] - y + 0.039) < 0.01, `the pointer is at ${p}, not at ${[x + 0.039, y - 0.039]}`);
    await click(x, y);
    await until('the click on the ordinary window', async () => (await probe.log('mousedown')).length === 1, 3000);
    await probe.close();
    const r = {};
    user32.func('__stdcall', 'GetWindowRect', 'int', ['intptr', koffi.out(koffi.pointer(RECT))])(FindWindowW('Notepad', null), r);
    const size = user32.func('int __stdcall GetSystemMetrics(int i)');
    const before = title();
    writeFileSync(process.env.E2E_FRONT, '');
    await until('Notepad in front', async () => !existsSync(process.env.E2E_FRONT), 5000);
    await sleep(500);
    await click((r.left + r.right) / 2 / size(0), (r.top + r.bottom) / 2 / size(1));
    await remote.evaluate(() => { for (const c of ['KeyL', 'KeyR']) { session.key(c, true); session.key(c, false); } session.text(' Tiếng Việt 👍'); });
    await until('Notepad has unsaved text', async () => title() !== before, 5000);
    await screenshot('3d-typed-into-administrator-window');
    writeFileSync(`${process.env.E2E_FRONT}-away`, '');
    await until('Notepad put away', async () => !existsSync(`${process.env.E2E_FRONT}-away`), 5000);
    assert.equal(await soon('B', remote.evaluate(() => session.info.refused)), false);
    return `title of the window: ${title()}`;
  });
  await step('side buttons, wheel and pinching through the helper', async () => { const d = await delay(); return `${await details()}; ${d}`; });

  await step('other programs of the same person cannot use the helper or change it', async () => {
    assert.throws(() => writeFileSync(`${folder}\\devices.txt`, 'x'), /EPERM|EACCES/);
    assert.throws(() => writeFileSync(`${folder}\\LRemoteInput.exe`, 'x'), /EPERM|EACCES|EBUSY/);
    const kernel32 = koffi.load('kernel32.dll');
    const OpenProcess = kernel32.func('intptr __stdcall OpenProcess(uint32 access, int inherit, uint32 pid)');
    const ProcessIdToSessionId = kernel32.func('int __stdcall ProcessIdToSessionId(uint32 pid, _Out_ uint32 *session)');
    const found = (await asAdministrator('powershell', '-NoProfile', '-Command', 'Get-Process LRemoteInput -IncludeUserName | Sort-Object SessionId, UserName | ForEach-Object { "$($_.Id) $($_.SessionId) $($_.UserName)" }')).out.trim().split(/\r?\n/).map((l) => { const [pid, session, ...who] = l.split(' '); return [Number(pid), Number(session), who.join(' ')]; });
    const pids = found.map(([pid]) => pid);
    const helpers = found.filter(([, session]) => session !== 0).map(([pid]) => pid);
    assert.ok(pids.length === 3 && helpers.length === 2, `service, gatekeeper and hands: ${found.join(' | ')}`);
    assert.deepEqual(found.map(([, , who]) => who), ['NT AUTHORITY\\SYSTEM', 'NT AUTHORITY\\LOCAL SERVICE', 'NT AUTHORITY\\SYSTEM']);
    // What Windows wrote on the two processes, for the log.
    const read = `$c = '[DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(int a, bool b, int c); [DllImport("advapi32.dll")] public static extern int GetSecurityInfo(IntPtr h, int t, int w, IntPtr a, IntPtr b, IntPtr c, IntPtr d, out IntPtr sd); [DllImport("advapi32.dll", CharSet = CharSet.Unicode)] public static extern bool ConvertSecurityDescriptorToStringSecurityDescriptorW(IntPtr sd, int r, int w, out string t, IntPtr n);'; $k = Add-Type -MemberDefinition $c -Name K -Namespace N -PassThru; foreach ($p in ${pids.join()}) { $h = $k::OpenProcess(0x20000, $false, $p); $e = [Runtime.InteropServices.Marshal]::GetLastWin32Error(); $sd = [IntPtr]::Zero; $t = ''; [void]$k::GetSecurityInfo($h, 6, 0x15, 0, 0, 0, 0, [ref]$sd); [void]$k::ConvertSecurityDescriptorToStringSecurityDescriptorW($sd, 1, 0x15, [ref]$t, 0); "$p $h $e $t" }`;
    console.log((await asAdministrator('powershell', '-NoProfile', '-Command', read)).out.trim().split('\n').map((l) => `     ${l.trimEnd()}`).join('\n'));
    // Stop it, write to its memory, start a thread in it, copy its handles, read its memory, change its permissions.
    // Administrators may stop a service, and this account's administrator group is always on, unlike on a PC. So for the service, leave that one out.
    const open = pids.flatMap((pid) => [...(helpers.includes(pid) ? [0x1] : []), 0x20, 0x2, 0x40, 0x10, 0x40000].filter((access) => OpenProcess(access, 0, pid)).map((access) => `access ${access.toString(16)} to ${pid}`));
    assert.equal(open.join(), '', open.join());
    // Speaks to the pipe itself, without B's key.
    const session = [0];
    ProcessIdToSessionId(process.pid, session);
    // Cannot put an end of its own on the pipe, with or without asking to be the first.
    const make = kernel32.func('intptr __stdcall CreateNamedPipeW(str16 name, uint32 open, uint32 mode, uint32 max, uint32 out, uint32 in, uint32 wait, void *security)');
    for (const first of [0, 0x80000]) assert.equal(make(`\\\\.\\pipe\\LRemoteInput.${session[0]}`, 3 | first, 0, 4, 512, 512, 0, null), -1);
    const P = await import('../packages/protocol/dist/index.js');
    const mine = await P.generateDeviceKey();
    const s = connect(`\\\\.\\pipe\\LRemoteInput.${session[0]}`);
    let data = Buffer.alloc(0);
    s.on('data', (d) => { data = Buffer.concat([data, d]); });
    await until('greeting', async () => data.length >= 176, 5000);
    const g = await P.GuardedInput.create(mine.privateKey, pc, data.toString('latin1', 3, 90));
    const say = (kind, body) => { const o = Buffer.alloc(3 + body.length); o.writeUInt16LE(body.length + 1, 0); o[2] = kind; Buffer.from(body).copy(o, 3); s.write(o); };
    const where = () => soon('A', A.app.evaluate(({ screen }) => JSON.stringify(screen.getCursorScreenPoint())));
    await move(0.5, 0.5);
    await sleep(300);
    const at = await where();
    say(2, Buffer.from(new Int32Array([0, 0, 1000, 700]).buffer));
    say(1, Buffer.from(`${mine.publicKey}\n${g.grant.key}\n${g.grant.sig}`));
    say(1, Buffer.from(`${b}\n${g.grant.key}\n${g.grant.sig}`));
    say(3, new Uint8Array(await g.seal({ t: 'm', n: 1, x: 0.1, y: 0.1 })));
    await until('two refusals', async () => data.length >= 184, 3000);
    await sleep(300);
    assert.deepEqual([...data.subarray(176)], [2, 0, 2, 0, 2, 0, 2, 0]);
    assert.equal(await where(), at);
    s.destroy();
    assert.equal(await reaches(), true, 'the session of B is not disturbed');
  });

  const HKLM = 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System';
  const setting = (name, value) => asAdministrator('reg', 'add', HKLM, '/v', name, '/t', 'REG_DWORD', '/d', String(value), '/f');
  const OpenInputDesktop = user32.func('intptr __stdcall OpenInputDesktop(uint32 flags, int inherit, uint32 access)');
  const CloseDesktop = user32.func('int __stdcall CloseDesktop(intptr desktop)');
  /** Ordinary programs may open the ordinary desktop and no other. */
  const ordinary = () => { const d = OpenInputDesktop(0, 0, 1); if (d) CloseDesktop(d); return !!d; };
  /** A pixel of what B sees, in 0..1. The sign on the secure desktop is at the top, in the middle. */
  const pixel = (x, y) => soon('B', remote.evaluate(([x, y]) => { const v = document.querySelector('video'); const c = new OffscreenCanvas(v.videoWidth, v.videoHeight).getContext('2d'); c.drawImage(v, 0, 0); return [...c.getImageData(Math.floor(x * (v.videoWidth - 1)), Math.floor(y * (v.videoHeight - 1)), 1, 1).data].slice(0, 3); }, [x, y]));
  const signShown = async () => { const [r, g, b] = await pixel(0.25, 0.006); return r > 140 && g < 80 && b < 80; };
  /** In the log, because that can be read from everywhere. */
  const picture = async (name) => console.log(`PICTURE ${name} ${await soon('B', remote.evaluate(async () => { const v = document.querySelector('video'); const c = new OffscreenCanvas(640, 480); c.getContext('2d').drawImage(v, 0, 0, 640, 480); const b = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.6 })).arrayBuffer()); return btoa(Array.from(b, (x) => String.fromCharCode(x)).join('')); }))}`);
  const arrives = async () => {
    await probe.open();
    await click(...probe.at);
    await until('a click on the ordinary desktop', async () => (await probe.log('mousedown')).length === 1, 5000);
    await probe.close();
  };

  /** Both sides, for the log of a failure. */
  const state = async () => {
    const host = await soon('A', (await A.win('agent')).evaluate(async () => { const c = agent.sessions[0]; const t = c?.video.stream?.getVideoTracks()[0]; return JSON.stringify(c && { ended: c.ended, secure: c.secure, guarded: c.guarded, key: !!c.guardKey, size: t?.getSettings().height, track: t?.readyState, pictures: c.video.feed?.pictures, locked: await window.host.locked() }); })).catch((e) => e.message);
    const viewer = await soon('B', remote.evaluate(() => JSON.stringify([session.state, session.reachesAdministrator, session.info]))).catch((e) => e.message);
    return `ordinary: ${ordinary()}; A: ${host}; B: ${viewer}; setup.log: ${existsSync(`${folder}\\setup.log`) ? readFileSync(`${folder}\\setup.log`, 'utf8').slice(-600) : 'none'}`;
  };
  const password = `Lr-${crypto.randomUUID()}`;
  /** Lifts the lock picture, types, and presses Enter. */
  const unlock = async (between = async () => {}, who = remote) => {
    const enter = (code) => who.evaluate((c) => { session.key(c, true); session.key(c, false); }, code);
    await enter('Space');
    await sleep(2500);
    await between('before');
    await who.evaluate((p) => session.text(p), password);
    await sleep(700);
    await between('typed');
    await enter('Enter');
    await until('unlocked', async () => ordinary(), 15_000).catch(async (e) => { await picture('lock-stuck'); throw e; });
    await until('B sees the ordinary desktop', async () => !(await signShown()), 8000);
    await arrives();
  };
  await step('secure desktop: B sees the lock screen with the sign on it, types the password and is back', async () => {
    assert.equal((await asAdministrator('net', 'user', process.env.USERNAME, password)).code, 0);
    await setting('disablecad', 1); // As on a PC, unlike on a server.
    assert.ok(user32.func('int __stdcall LockWorkStation()')());
    await until('locked', async () => !ordinary(), 10_000);
    await until('B sees the sign', signShown, 10_000).catch(async (e) => { await picture('lock-nosign'); throw e; });
    await picture('lock-1');
    assert.equal(await soon('B', remote.evaluate(() => session.info.locked)), false, 'nothing to warn about');
    await unlock((when) => picture(`lock-${when}`));
    assert.equal(await soon('B', remote.evaluate(() => session.state)), 'connected');
  });

  await step('secure desktop: B answers an administrator prompt', async () => {
    await setting('ConsentPromptBehaviorAdmin', 2);
    const proof = 'C:\\Users\\Public\\lremote-uac.txt';
    // The runner's own account never gets a prompt, so ask as another administrator, whose programs start with ordinary
    // rights like anybody's. The program waits until its window is in front: in the background it only gets a flashing
    // button instead of the prompt.
    const script = 'C:\\Users\\Public\\lremote-uac.ps1';
    writeFileSync(script, `$host.UI.RawUI.WindowTitle = 'lremote-uac'\nwhoami /groups > ${proof}.before\nStart-Sleep 6\nStart-Process cmd -Verb RunAs -ArgumentList '/c whoami /groups > ${proof}'\n`);
    // Started through a program of its own, without the pipes of this one: a console that finds pipes opens no window.
    const launcher = 'C:\\Users\\Public\\lremote-uac-start.ps1';
    writeFileSync(launcher, `$ErrorActionPreference = 'Stop'\n$s = ConvertTo-SecureString '${password}' -AsPlainText -Force\nStart-Process conhost.exe -Credential (New-Object PSCredential('lremote-test', $s)) -WorkingDirectory C:\\Users\\Public -ArgumentList 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File ${script}'\n`);
    const made = await asAdministrator('powershell', '-NoProfile', '-Command', `$ErrorActionPreference = 'Stop'; $env:PSModulePath = [Environment]::GetEnvironmentVariable('PSModulePath', 'Machine'); $s = ConvertTo-SecureString '${password}' -AsPlainText -Force; [void](New-LocalUser lremote-test -Password $s); Add-LocalGroupMember Administrators lremote-test; Start-Process powershell.exe -WindowStyle Hidden -ArgumentList '-NoProfile -ExecutionPolicy Bypass -File ${launcher}'`);
    const said = `${made.code} ${made.out}`;
    const window = await until('the window that asks', async () => FindWindowW(null, 'lremote-uac'), 60_000).catch(async (e) => { await picture('uac-window'); throw new Error(`${e.message} ${existsSync(`${proof}.before`)} ${said}`); });
    const r = {};
    const RECT = koffi.struct({ left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' });
    user32.func('__stdcall', 'GetWindowRect', 'int', ['intptr', koffi.out(koffi.pointer(RECT))])(window, r);
    const size = user32.func('int __stdcall GetSystemMetrics(int i)');
    await click((r.left + 200) / size(0), (r.top + 12) / size(1));
    await until('the prompt', async () => !ordinary(), 20_000).catch(async (e) => { await picture('uac-none'); const label = (f) => (existsSync(f) ? readFileSync(f, 'utf8').replaceAll('\0', '').match(/S-1-16-\d+/)?.[0] : 'no file'); throw new Error(`${e.message} before: ${label(`${proof}.before`)}, after: ${label(proof)}, ${(await asAdministrator('reg', 'query', HKLM, '/v', 'ConsentPromptBehaviorAdmin')).out.trim().split(/\s+/).pop()}`); });
    await until('B sees the sign', signShown, 10_000).catch(async (e) => { await picture('uac-nosign'); throw e; });
    await sleep(1500);
    await picture('uac');
    await remote.evaluate(() => session.combo('AltLeft', 'KeyY'));
    await until('answered', async () => ordinary(), 8000);
    await until('it ran with administrator rights', async () => existsSync(proof) && /S-1-16-12288/.test(readFileSync(proof, 'utf8').replaceAll('\0', '')), 10_000);
    await until('B sees the ordinary desktop', async () => !(await signShown()), 8000);
    await arrives();
    rmSync(launcher, { force: true });
    await setting('ConsentPromptBehaviorAdmin', 0);
  });

  await step('secure desktop: a session that starts while the PC is locked', async () => {
    assert.ok(user32.func('int __stdcall LockWorkStation()')());
    await until('B sees the sign', signShown, 10_000).catch(async (e) => { await picture('second-lock'); throw new Error(`${e.message} ${await state()}`); });
    await remote.evaluate(() => session.end());
    await sleep(1500);
    await remote.getByRole('button', { name: 'Kết nối lại' }).click();
    await until('connected', async () => await remote.evaluate(() => session.state === 'connected'), 20_000).catch(async (e) => { throw new Error(`${e.message}: ${await remote.evaluate(() => document.body.innerText.replace(/\n+/g, ' | '))}`); });
    await until('B sees the sign again', signShown, 15_000).catch(async (e) => { await picture('late'); throw new Error(`${e.message} ${await state()}`); });
    await unlock();
  });

  let C;
  await step('two devices through the helper: Shift of one does not reach the letters of the other, and a drag is not disturbed', async () => {
    C = await launchViewer({ data: join(tmp, 'C'), serverUrl: server.url, email: 'test@example.test', password: 'a rather long password 2026', name: 'Phone' });
    apps.push(C.app);
    // B is on the list and approves C, so the helper takes C as well, and nobody has to ask Windows again.
    await remote.evaluate(async (id) => session.client.approve((await session.client.devices()).find((d) => d.id === id), 'a rather long password 2026'), C.id);
    await C.open();
    await until('C controls A too', () => C.connected(), 30_000);
    assert.ok(!readFileSync(`${folder}\\devices.txt`, 'utf8').includes(await C.key()));
    await until('the helper accepts both', async () => (await reaches()) && (await C.page.evaluate(() => session.reachesAdministrator)), 20_000);
    await probe.open();
    await click(...probe.at);
    await sleep(300);
    await probe.clear();
    await remote.evaluate(() => session.key('ShiftLeft', true));
    await sleep(200);
    await C.tap('KeyQ');
    await sleep(200);
    await remote.evaluate(() => { session.key('KeyW', true); session.key('KeyW', false); session.key('ShiftLeft', false); });
    await sleep(200);
    await C.tap('KeyE');
    await until('three letters', async () => (await probe.log('keydown')).filter((e) => e[4].length === 1).length === 3, 4000).catch(() => undefined);
    assert.equal((await probe.log('keydown')).filter((e) => e[4].length === 1).map((e) => e[4]).join(''), 'qWe');
    const downs = async () => (await probe.log('mousedown')).length;
    await button(true, ...probe.at);
    await until('B presses', async () => (await downs()) === 1, 3000);
    await C.click(probe.at[0] + 0.05, probe.at[1]);
    await sleep(400);
    assert.equal(await downs(), 1, 'C waits while B holds the button');
    await button(false, ...probe.at);
    await sleep(200);
    await C.click(probe.at[0] + 0.05, probe.at[1]);
    await until('C clicks', async () => (await downs()) === 2, 3000);
    await probe.close();
  });

  await step('secure desktop: two devices see it at once, and either of them can unlock', async () => {
    assert.ok(user32.func('int __stdcall LockWorkStation()')());
    const sign = async () => { const [r, g, b] = await C.pixel(0.25, 0.006); return r > 140 && g < 80 && b < 80; };
    await until('both see the sign', async () => (await signShown()) && (await sign()), 15_000).catch(async (e) => { await picture('two-lock'); throw new Error(`${e.message} ${await state()}`); });
    await picture('two-names');
    await unlock(undefined, C.page);
    await until('C sees the ordinary desktop', async () => !(await sign()), 8000);
    assert.deepEqual([await remote.evaluate(() => session.state), await C.page.evaluate(() => session.state)], ['connected', 'connected']);
    await C.end();
    await sleep(500);
    await arrives();
  });

  await step('turned off: everything is removed, and B goes on the ordinary way', async () => {
    assert.equal((await asAdministrator(service, 'input-off')).code, 0);
    await until('B knows', async () => !(await reaches()), 5000);
    assert.equal(existsSync(folder), false);
    assert.equal((await asAdministrator(service, 'input-state')).code, 11);
    await probe.open();
    await click(...probe.at);
    await until('the click arrives', async () => (await probe.log('mousedown')).length === 1, 3000);
    await probe.close();
    await show();
    await sleep(500);
  });
}

/** Mostly numbers from a real Windows, to compare builds. The runner has no graphics card, so expect the software encoder. */
await step('picture rate and encoder', async () => {
  const open = (page) => A.app.evaluate(async ({ BrowserWindow, screen }, page) => { const d = screen.getPrimaryDisplay().workArea; globalThis.film = new BrowserWindow({ x: d.x, y: d.y, width: 800, height: 600 }); await film.loadURL(`data:text/html,${encodeURIComponent(page)}`); }, page);
  const out = [];
  for (const [name, page] of [
    ['video', '<canvas id=c width=800 height=600></canvas><script>const g=c.getContext("2d");let n=0;(function f(){n++;for(let i=0;i<40;i++){g.fillStyle=`hsl(${(n*3+i*9)%360},80%,50%)`;g.fillRect((n*4+i*20)%800,i*15,60,15)}requestAnimationFrame(f)})()</script>'],
    ['one new line a second', '<body style="font:16px monospace"><script>setInterval(()=>document.body.prepend(document.createElement("br"),new Date().toISOString().repeat(4)),1000)</script>'],
  ]) {
    await open(page);
    await sleep(3000);
    const seen = await remote.evaluate(() => new Promise((ok) => { const all = []; const off = session.on('stats', (s) => { all.push(s); if (all.length === 5) { off(); ok(all); } }); }));
    const avg = (k) => Math.round((seen.reduce((n, s) => n + (s[k] ?? 0), 0) / seen.length) * 10) / 10;
    const sent = await (await A.win('agent')).evaluate(async () => { const c = agent.sessions[0]; const f = async () => { const o = [...(await c.pc.getStats()).values()]; const v = o.find((x) => x.type === 'outbound-rtp'); const m = o.find((x) => x.type === 'media-source'); return [c.video.feed.pictures, c.video.feed.sent, m.frames ?? 0, v.framesEncoded, v.framesSent, v.hugeFramesSent, performance.now()]; }; const a = await f(); await new Promise((r) => setTimeout(r, 3000)); const b = await f(); const s = (b[6] - a[6]) / 1000; globalThis.steadyRate = (b[2] - a[2]) / s; return `a second: ${['captured', 'handed on', 'source', 'encoded', 'sent'].map((n, i) => `${n} ${((b[i] - a[i]) / s).toFixed(1)}`).join(', ')}; ${JSON.stringify(c.video.stream.getVideoTracks()[0].getSettings())}`; });
    out.push(`${name}: ${sent}; ${avg('fps')} fps, ${avg('kbps')} kb/s, ${avg('kbPerPicture')} KB a picture, encode ${avg('encodeMs')} ms, receive ${avg('receiveMs')} ms, ${seen.at(-1).encoder} (hardware: ${seen.at(-1).hardware})`);
    const rate = await (await A.win('agent')).evaluate(() => steadyRate);
    assert.ok(rate > 25, `${name}: only ${rate.toFixed(1)} pictures a second reach the encoder`);
    await A.app.evaluate(() => film.destroy());
  }
  // As on a weak network: half the size, and back by itself.
  const lines = () => remote.evaluate(() => document.querySelector('video').videoHeight);
  const full = await lines();
  await (await A.win('agent')).evaluate(() => { const v = agent.sessions[0].video; v.sharpness.factor = 2; void v.apply(); });
  await until('half the lines', async () => (await lines()) === full / 2);
  await until('all lines again', async () => (await lines()) === full, 30_000);
  return `\n     ${out.join('\n     ')}`;
});

await step('the sign opens under the pointer of B, and its button ends the session', async () => {
  // The window may be wider than the mark at its left end.
  const small = await windowOf(A, 'banner');
  await move(small.x + 36 / small.dw, small.y + 4 / small.dh);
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
