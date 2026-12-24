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
setTimeout(() => { console.log('FAILED: the whole test took more than 5 minutes'); process.exit(1); }, 300_000).unref();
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
const B = await launch('B');
await account(B, 'B', false);
await A.ui.getByRole('button', { name: 'Mã giống hệt, duyệt' }).click();
await B.ui.getByRole('button', { name: 'Không, chỉ dùng' }).click();
await B.ui.getByRole('button', { name: 'Điều khiển' }).click();
const remote = await B.win('remote');
remote.on('console', (m) => console.log('[remote]', m.text()));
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
/** Small pictures in the log, for whoever cannot download the artifacts. */
const inLog = async (name) => {
  const b = await A.app.evaluate(async ({ desktopCapturer }) => (await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 640, height: 480 } }))[0].thumbnail.toJPEG(45).toString('base64')).catch(() => '');
  console.log(`PICTURE ${name} ${b}`);
};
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
      await w.webContents.executeJavaScript('log = []; for (const t of ["mousedown", "mouseup", "wheel", "mousemove"]) addEventListener(t, (e) => { e.preventDefault(); log.push([t, e.button, e.wheelDeltaY ?? 0, e.ctrlKey]); }, { passive: false }); 0');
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
await step('side buttons, exact wheel steps, pinching and the shape of the pointer', async () => {
  await probe.open();
  await click(...probe.at);
  await sleep(300);
  await probe.clear();
  for (const b of [3, 4]) await remote.evaluate(([b, x, y]) => session.click(x, y, b), [b, ...probe.at]);
  await until('both side buttons', async () => (await probe.log('mousedown')).map((e) => e[1]).join() === '3,4', 3000).catch(async (e) => { throw new Error(`${e.message}, got ${JSON.stringify([await probe.log('mousedown'), await probe.log('mouseup')])}`); });
  await probe.clear();
  await remote.evaluate(() => { session.wheel(0, 100, true); session.wheel(0, 100, true); for (let i = 0; i < 12; i++) session.wheel(0, -10); });
  await sleep(700);
  const turned = await probe.log('wheel');
  // X11 knows only whole steps.
  if (process.platform === 'win32') {
    assert.equal(turned.filter((e) => e[2] < 0).reduce((n, e) => n + e[2], 0), -240, 'two steps of 120');
    assert.ok(turned.some((e) => e[2] > 0 && e[2] < 120), 'a trackpad moves by less than a step');
  } else assert.ok(turned.length);
  await probe.clear();
  await remote.evaluate(() => session.pinch(-12));
  await until('Ctrl and the wheel', async () => (await probe.log('wheel')).some((e) => e[3] && e[2] > 0), 3000);
  const shape = await until('the text pointer', () => remote.evaluate(() => window.shape?.url.length > 100 && [window.shape.x, window.shape.y, window.shape.scale].join()), 5000);
  await probe.close();
  return `pointer ${shape}`;
});

if (process.env.E2E_LOWERED === '1') await step('with an administrator window in front, B is told, and can show the desktop and go on', async () => {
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
  if (!moves || !clicks) await until('B is told', async () => (await refused()) === true, 6000);
  await inLog('front');
  const works = async () => {
    for (let i = 0; i < 25; i++) { await move(0.3 + i / 1000, 0.5); await sleep(30); }
    const [qx] = await pointer();
    await move(0.6, 0.4);
    await sleep(200);
    return Math.abs(qx - 0.324) < 0.01;
  };
  const front = async () => { writeFileSync(process.env.E2E_FRONT, ''); await until('Notepad in front', () => !existsSync(process.env.E2E_FRONT), 5000); await sleep(500); };
  const { execFile } = await import('node:child_process');
  const ways = {
    'nothing': () => undefined,
    'showDesktop': () => remote.evaluate(() => session.showDesktop()),
    'ToggleDesktop': () => execFile('powershell.exe', ['-NoProfile', '-Command', '(New-Object -ComObject Shell.Application).ToggleDesktop()'], () => undefined),
    'MinimizeAll': () => execFile('powershell.exe', ['-NoProfile', '-Command', '(New-Object -ComObject Shell.Application).MinimizeAll()'], () => undefined),
    'minimise and restore own window': () => A.app.evaluate(({ BrowserWindow }) => { const x = new BrowserWindow({ width: 300, height: 200 }); x.minimize(); setTimeout(() => { x.restore(); x.focus(); }, 300); setTimeout(() => x.destroy(), 2500); }),
    'steal focus': () => A.app.evaluate(({ app, BrowserWindow }) => { const x = new BrowserWindow({ width: 300, height: 200 }); app.focus({ steal: true }); x.moveTop(); x.focus(); setTimeout(() => x.destroy(), 2500); }),
  };
  const attempt = async (name) => {
    await front();
    await ways[name]();
    await sleep(2000);
    console.log(`     ${name}: the pointer ${await works() ? 'moves again' : 'stays'}, B told: ${await refused()}`);
    await sleep(700);
  };
  globalThis.escape = attempt;
  for (const name of ['nothing', 'minimise and restore own window', 'steal focus']) await attempt(name);
  // Leave Notepad out of the way for the steps that follow.
  await A.app.evaluate(({ app }) => app.focus({ steal: true }));
  await probe.close();
  await show();
  await sleep(500);
});

/** Not a check: numbers from a real Windows, to compare builds. The runner has no graphics card, so expect the software encoder. */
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
    const sent = await (await A.win('agent')).evaluate(async () => { const c = agent.current; const f = async () => { const o = [...(await c.pc.getStats()).values()]; const v = o.find((x) => x.type === 'outbound-rtp'); const m = o.find((x) => x.type === 'media-source'); return [c.feed.pictures, c.feed.sent, m.frames ?? 0, v.framesEncoded, v.framesSent, v.hugeFramesSent, performance.now()]; }; const a = await f(); await new Promise((r) => setTimeout(r, 3000)); const b = await f(); const s = (b[6] - a[6]) / 1000; return `a second: ${['captured', 'handed on', 'source', 'encoded', 'sent'].map((n, i) => `${n} ${((b[i] - a[i]) / s).toFixed(1)}`).join(', ')}; ${JSON.stringify(c.stream.getVideoTracks()[0].getSettings())}`; });
    out.push(`${name}: ${sent}; ${avg('fps')} fps, ${avg('kbps')} kb/s, ${avg('kbPerPicture')} KB a picture, encode ${avg('encodeMs')} ms, receive ${avg('receiveMs')} ms, ${seen.at(-1).encoder} (hardware: ${seen.at(-1).hardware})`);
    await A.app.evaluate(() => film.destroy());
  }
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

if (process.env.E2E_LOWERED === '1') await step('past an administrator window with a shell of ordinary rights', async () => {
  const { writeFileSync, existsSync } = await import('node:fs');
  await remote.evaluate(() => document.querySelector('.over button')?.click());
  await until('connected again', () => remote.evaluate(() => session.state === 'connected'));
  writeFileSync(`${process.env.E2E_FRONT}-shell`, '');
  await until('the shell stopped', async () => !existsSync(`${process.env.E2E_FRONT}-shell`), 8000);
  await A.app.evaluate(() => void process.getBuiltinModule('node:child_process').spawn('explorer.exe', { detached: true, stdio: 'ignore' }).unref());
  await sleep(7000);
  await inLog('new-shell');
  for (const name of ['showDesktop', 'ToggleDesktop', 'MinimizeAll']) { await escape(name); await inLog(name); }
});

console.log(failed ? `${failed} FAILED` : 'All steps passed');
for (const a of apps) a.process().kill();
await sleep(500);
process.exit(failed ? 1 : 0);
