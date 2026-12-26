/**
 * End-to-end test of the desktop app on Linux/X11: two real apps, each on its own virtual display.
 * App A is controlled: it captures a real screen and injects real mouse and keys into an xterm. App B controls it.
 * Needs: Xvfb, openbox, xterm. Run: npm run e2e:desktop
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import electronPath from 'electron';
import { _electron } from 'playwright-core';
import { generateDeviceKey, GuardTwin, sign } from '../packages/protocol/dist/index.js';
import { codeAt, stepAt } from '../apps/server/dist/second.js';
import { approveIn, launchViewer, openDoorIn } from './viewer.mjs';
import { start } from '../apps/server/dist/app.js';
import { loadConfig } from '../apps/server/dist/config.js';

/** First virtual display, so several runs can go side by side. */
const BASE = Number(process.env.E2E_DISPLAY ?? 81);
const [DA, DB] = [`:${BASE}`, `:${BASE + 1}`];
const root = join(import.meta.dirname, '..');
const tmp = mkdtempSync(join(tmpdir(), 'lremote-desk-'));
const shots = process.env.E2E_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const procs = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args, display) => {
  const p = spawn(cmd, args, { stdio: 'ignore', env: { ...process.env, DISPLAY: display, LC_ALL: 'C.UTF-8' } });
  procs.push(p);
  return p;
};
for (const d of [DA, DB]) run('Xvfb', [d, '-screen', '0', '1280x800x24'], d);
await sleep(700);
for (const d of [DA, DB]) run('openbox', [], d);
const typed = join(tmp, 'typed.txt');
run('xterm', ['-u8', '-geometry', '70x14+40+420', '-fa', 'DejaVu Sans Mono', '-fs', '12', '-e', `cat > ${typed}`], DA);
/** A window that writes down every mouse button it receives. It lies partly under the full-size sign. */
const clicked = join(tmp, 'clicks.txt');
run('xterm', ['-geometry', '50x8+740+0', '-e', `printf '\\033[?1000h'; stty raw -echo; cat > ${clicked}`], DA);

/** E2E_LOCAL=1: no separate server; press the "use this machine as the server" button like a real person. */
const LOCAL = process.env.E2E_LOCAL === '1';
const PORT = String(20000 + (process.pid % 20000));
/** How long the server waits for a lost side. E2E_GRACE=45000 tests the real length. */
const GRACE = LOCAL ? 45_000 : Number(process.env.E2E_GRACE ?? 1500);
const server = LOCAL ? { url: '', close: async () => undefined } : await start({ ...loadConfig({ PORT: '0' }), dataDir: ':memory:', ipLimitScale: 100, sessionGraceMs: GRACE });
const apps = [];
// Files of the stand-in for the Windows service, only for A.
const windows = { ProgramFiles: join(tmp, 'pf'), ProgramData: join(tmp, 'pd'), LREMOTE_SERVICE_HELPER: join(root, 'e2e/fake-service.mjs') };
/** Where each app puts the files it gets. */
const folder = (name) => {
  const f = join(tmp, `downloads-${name}`);
  mkdirSync(f, { recursive: true });
  return f;
};
const launch = async (name, display, extra = []) => {
  const app = await _electron.launch({
    executablePath: electronPath, env: { ...process.env, ...(name === 'A' ? windows : {}), DISPLAY: display, LREMOTE_DOWNLOADS: folder(name), ...(name === 'A' ? { LREMOTE_CHOOSE: join(tmp, 'báo cáo.pdf') } : {}), LREMOTE_LOCAL_PORT: PORT, LREMOTE_AWAY_MS: '15000', LREMOTE_GUARD_PIPE: join(tmp, 'guard.sock'), HTTPS_PROXY: '', https_proxy: '', HTTP_PROXY: '', http_proxy: '' },
    args: [...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), join(root, 'apps/desktop'), `--data=${join(tmp, name)}`, ...extra],
  });
  apps.push(app);
  if (process.env.E2E_LOG) app.on('window', (w) => w.on('console', (m) => console.log(`[${name}]`, m.text())));
  const win = async (part) => until(`window ${part}`, () => app.windows().find((w) => w.url().includes(`/${part}.html`)));
  return { app, win, ui: await win('ui') };
};
const until = async (what, fn, ms = 15_000) => {
  const t = Date.now();
  let last;
  while (Date.now() - t < ms) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) { last = e; }
    await sleep(50);
  }
  throw new Error(`Timed out: ${what}${last ? ` (${last.message})` : ''}`);
};
const shot = (page, name) => shots && page.screenshot({ path: join(shots, `${name}.png`) });
const screenShot = (display, name) => shots && new Promise((ok) => spawn('import', ['-window', 'root', join(shots, `${name}.png`)], { env: { ...process.env, DISPLAY: display } }).on('exit', ok));
let failed = 0;
const step = async (name, fn) => {
  const t = Date.now();
  try {
    const note = await fn();
    console.log(`ok   ${name}${note ? `: ${note}` : ''} (${Date.now() - t} ms)`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n     ${e.stack}`);
    throw e;
  }
};
const EMAIL = 'minh@example.test';
const PASS = 'a rather long password 2026';

try {
  let A = await launch('A', DA);
  let B;
  let serverCode;
  await step('A creates the account, saves recovery codes and allows control', async () => {
    const { ui } = A;
    ui.setDefaultTimeout(8000);
    if (LOCAL) {
      await ui.getByRole('button', { name: 'Dùng máy này làm máy chủ' }).click();
      serverCode = await ui.locator('.card b.code').textContent({ timeout: 20_000 });
      const ip = (await ui.locator('.card p.code').first().textContent()).trim();
      server.url = ip;
      await until('address filled in', () => ui.getByLabel('Máy chủ').inputValue().then((v) => v === `https://localhost:${PORT}`));
    } else {
      await ui.getByText('Chưa có tài khoản?').click();
      await ui.getByLabel('Máy chủ').fill(server.url);
    }
    await ui.getByLabel('Email').fill('minh');
    await ui.getByRole('button', { name: 'Tạo tài khoản' }).click();
    await ui.getByText('Email cần có dạng').waitFor();
    assert.equal(await ui.getByText('Email cần có dạng').count(), 1);
    await ui.getByLabel('Email').fill('test@gamil.com');
    assert.equal(await ui.getByText('Email cần có dạng').count(), 0, 'correcting a field clears the error');
    await ui.getByRole('button', { name: 'test@gmail.com' }).click();
    assert.equal(await ui.getByLabel('Email').inputValue(), 'test@gmail.com');
    await ui.getByLabel('Email').fill(EMAIL);
    await ui.getByLabel('Mật khẩu').fill('ab12x');
    await ui.getByRole('button', { name: 'Tạo tài khoản' }).click();
    await ui.getByText('ít nhất 6 ký tự, bạn mới nhập 5').waitFor();
    await ui.getByLabel('Mật khẩu').fill('123456');
    await ui.getByRole('button', { name: 'Tạo tài khoản' }).click();
    await ui.getByText('quá dễ đoán').waitFor();
    await ui.getByLabel('Mật khẩu').fill('mât khâu rât dai 2026');
    await ui.getByText('chữ có dấu').waitFor();
    await ui.getByRole('button', { name: 'Hiện' }).click();
    assert.equal(await ui.getByLabel('Mật khẩu').getAttribute('type'), 'text');
    await shot(ui, '01a-accent-warning');
    await ui.getByRole('button', { name: 'Ẩn' }).click();
    // LOCAL: create with another password, then reset it on the server in the next step.
    await ui.getByLabel('Mật khẩu').fill(LOCAL ? 'forgotten password 1' : PASS);
    assert.equal(await ui.getByText('chữ có dấu').count(), 0);
    await ui.getByLabel('Tên máy này').fill('Máy văn phòng');
    await shot(ui, '01-sign-up');
    await ui.getByRole('button', { name: 'Tạo tài khoản' }).click();
    assert.equal(await ui.locator('.codes span').count().then(async (n) => n || (await ui.locator('.codes span').first().waitFor(), ui.locator('.codes span').count())), 8);
    await ui.getByRole('button', { name: 'Đã lưu' }).click();
    await shot(ui, '02-allow-control');
    await ui.getByRole('button', { name: 'Cho phép', exact: true }).click();
    await until('A ready', () => ui.getByText('Máy này').first().isVisible());
    assert.equal(await ui.evaluate(async () => (await desktop.status()).settings.access), 'direct', 'new install: devices of the account connect directly');
    assert.equal(await ui.evaluate(async () => (await desktop.status()).settings.askWho), true, 'and whoever comes shows who they are');
    // A step of its own tests that. The first part tests asking the person here every time, the later part direct mode.
    await ui.evaluate(() => desktop.setSettings({ askWho: false }));
    await ui.getByRole('button', { name: 'Cài đặt' }).click();
    await ui.getByLabel('Hỏi mỗi lần').click();
    await until('switched to asking', () => ui.evaluate(async () => (await desktop.status()).settings.access === 'ask'));
    await ui.getByRole('button', { name: 'Thiết bị', exact: true }).click();
  });

  if (LOCAL) await step('forgotten password: reset on the server machine, with a confirmation', async () => {
    const { ui, app } = A;
    const answer = (response) => app.evaluate(({ dialog }, response) => { dialog.showMessageBox = async (_w, o) => ((globalThis.asked = o.message), { response }); }, response);
    await ui.getByRole('button', { name: 'Cài đặt' }).click();
    await ui.getByRole('button', { name: 'Quên mật khẩu hiện tại' }).click();
    const box = ui.locator('dialog');
    await until('email', () => box.getByLabel('Tài khoản').inputValue().then((v) => v === EMAIL));
    await box.getByLabel('Mật khẩu mới').fill('ngan');
    await box.getByRole('button', { name: 'Đặt lại mật khẩu' }).click();
    await box.getByText('bạn mới nhập 4').waitFor();
    await box.getByLabel('Mật khẩu mới').fill('aaaaaaaaaaaaaa');
    await answer(0);
    await box.getByRole('button', { name: 'Đặt lại mật khẩu' }).click();
    await box.getByText('quá dễ đoán').waitFor();
    await box.getByLabel('Mật khẩu mới').fill(PASS);
    await answer(1);
    await box.getByRole('button', { name: 'Đặt lại mật khẩu' }).click();
    await sleep(300);
    assert.ok(await box.isVisible(), 'Cancel changes nothing');
    await shot(ui, '02a-reset-password');
    await answer(0);
    await box.getByRole('button', { name: 'Đặt lại mật khẩu' }).click();
    await ui.getByText(`Đã đặt lại mật khẩu của ${EMAIL}`).waitFor();
    assert.match(await app.evaluate(() => globalThis.asked), new RegExp(EMAIL));
    await ui.getByRole('button', { name: 'Thiết bị', exact: true }).click();
  });

  await step('B signs in, A compares the code and approves', async () => {
    B = await launch('B', DB);
    const { ui } = B;
    ui.setDefaultTimeout(8000);
    await ui.getByLabel('Máy chủ').fill(server.url);
    await ui.getByLabel('Email').fill(EMAIL);
    await ui.getByLabel('Mật khẩu').fill(PASS);
    await ui.getByLabel('Tên máy này').fill('Laptop ở nhà');
    await ui.getByRole('button', { name: 'Đăng nhập' }).click();
    if (LOCAL) {
      assert.equal(await ui.locator('dialog b.code').textContent(), serverCode);
      await shot(ui, '03a-server-code');
      await ui.getByRole('button', { name: 'Giống hệt, tin máy chủ này' }).click();
    }
    // On a machine whose own address is not private, the server takes B for an outsider: open the door on A first.
    const locked = ui.getByText('đang khoá thiết bị mới từ internet');
    await ui.getByText('Chờ duyệt thiết bị này').or(locked).waitFor();
    if (await locked.count()) {
      await shot(ui, '03c-locked-out');
      await openDoorIn(A.ui, PASS);
      await A.ui.getByText('Một thiết bị mới đăng nhập được tới').waitFor();
      await shot(A.ui, '03d-door-open');
      console.log('      locked out, then let in from A');
      await ui.getByRole('button', { name: 'Đăng nhập' }).click();
    }
    await ui.getByText('Chờ duyệt thiết bị này').waitFor();
    assert.equal(await ui.getByLabel(/Mã khôi phục/).count(), 0, 'nothing to type the device code into by mistake');
    const code = await until('code on B', async () => (await ui.locator('b.code').textContent()) || null);
    const seen = await until('code on A', async () => (await A.ui.locator('.card.warn b.code').textContent({ timeout: 500 })) || null);
    assert.equal(seen, code);
    await shot(A.ui, '03-approve-device');
    await approveIn(A.ui, PASS);
    await ui.getByRole('button', { name: 'Không, chỉ dùng' }).click();
    await until('B sees A ready', () => ui.getByRole('button', { name: 'Điều khiển' }).isEnabled());
    await shot(ui, '04-device-list');
    return code;
  });

  await step('full control: asked for once along with the approval, again only for what is new, and it can be turned off', async () => {
    const { ui } = A;
    const list = join(windows.ProgramFiles, 'LRemote Input', 'devices.txt');
    const refuse = join(windows.ProgramData, 'refuse');
    mkdirSync(windows.ProgramData, { recursive: true });
    const read = () => readFileSync(list, 'utf8').trim().split('\n');
    const dialog = ui.getByRole('dialog');
    const idle = () => until('done', () => ui.evaluate(() => desktop.status().then((s) => !s.admin.busy)));
    await until('on, without another press', () => existsSync(list));
    const [, host, ...devices] = read();
    const pcKey = await (await A.win('agent')).evaluate(() => agent.client.identity.publicKey);
    const macKey = await (await B.win('ui')).evaluate(() => new Promise((ok) => { const r = indexedDB.open('lremote'); r.onsuccess = () => { const db = r.result, t = db.transaction([...db.objectStoreNames]); const all = [...db.objectStoreNames].map((n) => t.objectStore(n).getAll()); t.oncomplete = () => ok(JSON.stringify(all.map((x) => x.result)).match(/"publicKey":"([^"]+)"/)[1]); }; }));
    assert.deepEqual([host, ...devices], [pcKey, macKey]);
    await until('the question is gone', async () => !(await dialog.isVisible()));
    await ui.getByRole('button', { name: 'Cài đặt' }).click();
    await ui.getByText('màn hình khoá: Laptop ở nhà.').waitFor();
    await ui.getByText('Điều khiển đầy đủ').first().scrollIntoViewIfNeeded();
    await shot(ui, '04b-full-control');
    // A list without B, as after an approval that nobody answered Windows for.
    await ui.evaluate(([host, key]) => desktop.adminInput({ host, devices: [key] }), [host, host]);
    await dialog.getByText('Cho Laptop ở nhà điều khiển đầy đủ').waitFor();
    writeFileSync(refuse, '3');
    await dialog.getByRole('button', { name: 'Tiếp tục' }).click();
    await dialog.getByText('Chưa có quyền quản trị, nên không đổi gì.').waitFor();
    await shot(ui, '04c-full-control-refused');
    rmSync(refuse);
    await dialog.getByRole('button', { name: 'Để sau' }).click();
    await ui.getByText('Chưa dùng được: Laptop ở nhà').waitFor();
    assert.equal(await dialog.isVisible(), false, 'does not ask twice');
    await ui.getByRole('button', { name: 'Cập nhật', exact: true }).click();
    await until('the right device again', () => read()[2] === macKey);
    await idle();
    await ui.getByRole('button', { name: 'Tắt', exact: true }).click();
    await until('off', () => !existsSync(list));
    await idle();
    await ui.reload();
    await ui.getByRole('button', { name: 'Cài đặt' }).click();
    await ui.getByRole('button', { name: 'Bật', exact: true }).waitFor();
    await sleep(500);
    assert.equal(await dialog.isVisible(), false, 'off stays off');
    await ui.getByRole('button', { name: 'Bật', exact: true }).click();
    await dialog.getByText('Laptop ở nhà').waitFor();
    await shot(ui, '04d-ask-for-full-control');
    await dialog.getByRole('button', { name: 'Để sau' }).click();
    await ui.getByRole('button', { name: 'Thiết bị', exact: true }).click();
  });

  await step('second step: turned on in Settings with an authenticator app, and off again', async () => {
    const { ui } = A;
    await ui.getByRole('button', { name: 'Cài đặt' }).click();
    await ui.getByRole('button', { name: 'Bật xác thực hai bước' }).click();
    const box = ui.getByRole('dialog');
    await box.getByLabel('Mật khẩu của tài khoản').fill(PASS);
    await box.getByRole('button', { name: 'Tiếp tục' }).click();
    const secret = (await box.locator('.code').textContent()).replace(/\s/g, '');
    await shot(ui, '04e-second-step');
    const now = stepAt(Date.now());
    await box.getByLabel('Mã xác thực').fill(codeAt(secret, now - 1));
    await box.getByRole('button', { name: 'Bật', exact: true }).click();
    await ui.getByText('Đang bật. Thiết bị mới phải có').waitFor();
    await shot(ui, '04f-settings');
    await ui.getByRole('button', { name: 'Tắt xác thực hai bước' }).click();
    await box.getByLabel('Mật khẩu của tài khoản').fill(PASS);
    await box.getByLabel('Mã xác thực').fill(codeAt(secret, now));
    await box.getByRole('button', { name: 'Tắt', exact: true }).click();
    await ui.getByRole('button', { name: 'Bật xác thực hai bước' }).waitFor();
    await ui.getByRole('button', { name: 'Lịch sử' }).click();
    await ui.getByText('Tắt xác thực hai bước').waitFor();
    await ui.getByRole('button', { name: 'Thiết bị', exact: true }).click();
  });

  // Hide A's window to reveal the xterm behind it.
  await A.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('/ui.html')).hide());

  let remote;
  const connect = async () => {
    await B.ui.getByRole('button', { name: 'Điều khiển' }).click();
    remote = await B.win('remote');
    remote.setDefaultTimeout(8000);
  };
  await step('A refuses and B is told', async () => {
    await connect();
    const ask = await A.win('consent');
    await until('button enabled', () => ask.getByRole('button', { name: 'Cho phép' }).isEnabled());
    assert.match(await ask.locator('h1').textContent(), /Laptop ở nhà muốn điều khiển máy này/);
    await shot(ask, '05-consent');
    await ask.getByRole('button', { name: 'Từ chối' }).click().catch(() => undefined);
    await until('B sees the refusal', () => remote.getByText('Máy kia đã từ chối.').isVisible());
  });

  await step('A accepts, the picture shows on B and the sign on A', async () => {
    await remote.getByRole('button', { name: 'Kết nối lại' }).click();
    const ask = await until('consent window', () => A.app.windows().find((w) => w.url().includes('/consent.html') && !w.isClosed()));
    await until('button enabled', () => ask.getByRole('button', { name: 'Cho phép' }).isEnabled());
    await ask.getByRole('button', { name: 'Cho phép' }).click().catch(() => undefined);
    const size = await until('picture', () => remote.evaluate(() => { const v = document.querySelector('video'); return v.videoWidth && `${v.videoWidth}×${v.videoHeight}`; }));
    const banner = await A.win('banner');
    assert.match(await banner.locator('span').textContent(), /Laptop ở nhà đang điều khiển máy này/);
    assert.equal(size, '1280×800');
    return size;
  });

  /** A point on A's screen, as a point in B's window. */
  const at = (x, y) => remote.evaluate(([x, y]) => {
      const v = document.querySelector('video');
      const r = v.getBoundingClientRect();
      const k = Math.min(r.width / v.videoWidth, r.height / v.videoHeight);
      return [r.x + (r.width - v.videoWidth * k) / 2 + x * k, r.y + (r.height - v.videoHeight * k) / 2 + y * k];
  }, [x, y]);
  // Press and release are 6 bytes each. Other reports before may be shorter, and sixths do not add up exactly.
  const clicks = () => (existsSync(clicked) ? Math.round(readFileSync(clicked, 'latin1').length / 6) : 0);
  await step('B clicks into the xterm on A and types', async () => {
    await until('connected', () => remote.evaluate(() => session.state === 'connected' && session.info?.canInput));
    await remote.mouse.click(...(await at(300, 560)));
    await sleep(200);
    // Playwright types capitals without Shift, so press the combination like a real keyboard.
    await remote.keyboard.press('Shift+KeyX');
    await remote.keyboard.type('in chao tu xa 123');
    await remote.keyboard.press('Shift+Digit1');
    await remote.evaluate(() => session.text(' Tiếng Việt'));
    await sleep(700);
    await remote.keyboard.press('Enter');
    const text = await until('text in the file', () => existsSync(typed) && readFileSync(typed, 'utf8'));
    assert.equal(text, 'Xin chao tu xa 123! Tiếng Việt\n');
    await sleep(400);
    await screenShot(DB, '06-controlling');
    await screenShot(DA, '07-controlled');
    return JSON.stringify(text);
  });

  await step('the picture shrinks when the network is weak and grows back by itself', async () => {
    const lines = () => remote.evaluate(() => document.querySelector('video').videoHeight);
    const full = await lines();
    await (await A.win('agent')).evaluate(() => { const v = agent.sessions[0].video; v.sharpness.factor = 2; v.sharpness.second = () => false; void v.apply(); });
    await until('half the lines', async () => (await lines()) === full / 2);
    await until('says so', () => remote.getByText('Đang giảm nét vì mạng yếu').isVisible());
    await (await A.win('agent')).evaluate(() => { delete agent.sessions[0].video.sharpness.second; });
    await until('all lines again', async () => (await lines()) === full, 6000);
    await until('no longer says so', async () => !(await remote.getByText('Đang giảm nét vì mạng yếu').isVisible()));
  });
  await step('files go both ways, keep their names, never replace one, and can be cancelled or switched off', async () => {
    const agent = await A.win('agent');
    const data = Buffer.from(Array.from({ length: 3_000_000 }, (_, i) => (i * 7 + (i >> 9)) & 255));
    writeFileSync(join(tmp, 'báo cáo.pdf'), data.subarray(5));
    await remote.getByRole('button', { name: 'File', exact: true }).click();
    const panel = remote.getByRole('dialog', { name: 'Gửi và nhận file' });
    // Paths do not work here: Electron ignores them in a sandboxed window.
    const send = () => panel.locator('input[type=file]').setInputFiles({ name: 'ảnh chụp.png', mimeType: 'image/png', buffer: data });
    await send();
    await until('there', () => existsSync(join(folder('A'), 'ảnh chụp.png')));
    await until('says so', () => panel.getByText('đã gửi').isVisible());
    await send();
    await until('beside the first', () => existsSync(join(folder('A'), 'ảnh chụp (2).png')));
    for (const f of ['ảnh chụp.png', 'ảnh chụp (2).png']) assert.ok(readFileSync(join(folder('A'), f)).equals(data), f);
    await panel.getByRole('button', { name: 'Lấy file từ máy kia' }).click();
    // The name is there a moment before what is in it.
    await until('here', () => readFileSync(join(folder('B'), 'báo cáo.pdf')).equals(data.subarray(5)));
    await shot(remote, '06b-files');
    // Dropped on the window, large and slow enough to be stopped half way.
    await remote.evaluate(() => {
      session.files.setLimit(400_000);
      const t = new DataTransfer();
      t.items.add(new File([new Uint8Array(20_000_000)], 'big.bin'));
      for (const type of ['dragover', 'drop']) dispatchEvent(new DragEvent(type, { dataTransfer: t, bubbles: true, cancelable: true }));
    });
    // An offer from the other side that nobody here asked for.
    await agent.evaluate(() => agent.sessions[0].files.send({ name: 'unwanted.txt', size: 3, read: async () => new Uint8Array(3) }));
    await until('refused', () => agent.evaluate(() => agent.sessions[0].files.transfers.some((t) => t.name === 'unwanted.txt' && t.why === 'unwanted')));
    // The same from a machine that claims it was asked.
    await agent.evaluate(() => { const { files } = agent.sessions[0]; files.clear(); files.answer(1000); files.send({ name: 'unwanted 2.txt', size: 3, read: async () => new Uint8Array(3) }); });
    await until('refused again', () => agent.evaluate(() => agent.sessions[0].files.transfers.some((t) => t.name === 'unwanted 2.txt' && t.why === 'unwanted')));
    const part = () => readdirSync(folder('A')).filter((f) => f.endsWith('.lremote-part')).length;
    await until('on its way', () => part() === 1);
    await panel.getByRole('button', { name: 'Huỷ' }).click();
    await until('nothing left behind', () => part() === 0);
    assert.deepEqual(readdirSync(folder('A')).sort(), ['ảnh chụp (2).png', 'ảnh chụp.png'].sort());
    assert.deepEqual(readdirSync(folder('B')), ['báo cáo.pdf']);
    await remote.evaluate(() => session.files.setLimit(null));
    await A.ui.evaluate(() => desktop.setSettings({ files: false }));
    await until('switched off', () => panel.getByText('Máy kia đang tắt gửi và nhận file').isVisible());
    assert.equal(await panel.getByRole('button', { name: 'Gửi file' }).isDisabled(), true);
    await A.ui.evaluate(() => desktop.setSettings({ files: true }));
    await until('on again', () => panel.getByRole('button', { name: 'Gửi file' }).isEnabled());
    await panel.getByRole('button', { name: 'Đóng' }).click();
  });
  await step('a copied text of 300,000 Vietnamese letters arrives whole, both ways, and a far too long one is announced', async () => {
    const clip = (X) => X.app.evaluate(({ clipboard }) => clipboard.readText());
    const copy = (X, unit, times) => X.app.evaluate(({ clipboard }, [unit, times]) => clipboard.writeText(unit.repeat(times)), [unit, times]);
    const focus = () => remote.evaluate(() => dispatchEvent(new Event('focus')));
    const there = 'ế ộ ữ '.repeat(50_000);
    await copy(B, 'ế ộ ữ ', 50_000);
    await focus();
    await until('on A', async () => (await clip(A)) === there);
    await until('says when it may be pasted', () => remote.getByText('Đã chép xong đoạn chữ').isVisible());
    await copy(A, 'ă đ ừ ', 50_000);
    await until('on B', async () => (await clip(B)) === 'ă đ ừ '.repeat(50_000));
    await copy(A, 'x', 2_000_001);
    await until('too long over there', () => remote.getByText('ở máy kia dài 2.000.001 ký tự').isVisible());
    await copy(B, 'y', 2_000_001);
    await focus();
    await until('too long here', () => remote.getByText('Đoạn chữ vừa chép dài 2.000.001 ký tự').isVisible());
    await copy(B, 'ngắn', 1);
    await focus();
    await until('a short one still works', async () => (await clip(A)) === 'ngắn');
    // The switch on the controlling machine keeps its clipboard at home, and the other one out.
    await B.ui.evaluate(() => desktop.setSettings({ clipboard: false }));
    await copy(B, 'mật khẩu', 1);
    await focus();
    await copy(A, 'từ máy kia', 1);
    await sleep(1500);
    assert.deepEqual([await clip(A), await clip(B)], ['từ máy kia', 'mật khẩu']);
    await B.ui.evaluate(() => desktop.setSettings({ clipboard: true }));
  });
  await step('rests while nobody uses it, sends nothing while its window is hidden, and is back with the first movement', async () => {
    // Playwright tells every page that it is in front, so say it here. Electron tells the page itself, but only with throttling on.
    const window = (show) => remote.evaluate((show) => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => !show }); document.dispatchEvent(new Event('visibilitychange')); }, show);
    assert.equal(await B.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('/remote.html')).webContents.getBackgroundThrottling()), true);
    const agent = await A.win('agent');
    /** Pictures the encoder made in a second and a half. */
    const made = async () => {
      const count = () => agent.evaluate(async () => [...(await agent.sessions[0].pc.getStats()).values()].find((x) => x.type === 'outbound-rtp').framesEncoded);
      const n = await count();
      await sleep(1500);
      return (await count()) - n;
    };
    assert.ok((await made()) >= 20, 'in use');
    // Someone who types 5 minutes does not wait for them here.
    await remote.evaluate(() => { session.usedAt -= 6 * 60_000; });
    await until('says that it rests', async () => (await remote.locator('.stats').textContent()).startsWith('Đang nghỉ'));
    const resting = await made();
    assert.ok(resting <= 6, `${resting} pictures while resting`);
    await remote.mouse.move(...(await at(700, 500)));
    await until('no longer rests', async () => !(await remote.locator('.stats').textContent()).startsWith('Đang nghỉ'));
    assert.ok((await made()) >= 20, 'after a movement');
    await window(false);
    await sleep(1500);
    assert.equal(await made(), 0, 'while hidden');
    await window(true);
    await until('pictures again', async () => (await made()) >= 20);
    await remote.getByLabel('Tiết kiệm khi không dùng').selectOption('null');
    await remote.evaluate(() => { session.usedAt -= 60 * 60_000; });
    await window(false);
    await sleep(1500);
    assert.ok((await made()) >= 20, 'Vĩnh viễn: not even while hidden');
    await window(true);
    assert.equal(await remote.evaluate(() => localStorage.getItem('lremote-rest')), 'never');
    await remote.getByLabel('Tiết kiệm khi không dùng').selectOption('5');
    return `${resting} pictures in 1.5 s while resting`;
  });
  await step('the pointer on B takes the shape of the one on A, and side buttons, pinching and input methods work', async () => {
    const pointer = () => remote.evaluate(() => getComputedStyle(document.querySelector('.stage')).cursor);
    await remote.mouse.move(...(await at(300, 560)));
    await sleep(500); // The shape from before is still there for a moment.
    const text = await until('the text pointer of xterm', async () => { const c = await pointer(); return /^image-set\(url\("data:image\/png/.test(c) && c; });
    const size = await remote.evaluate((c) => new Promise((ok) => { const i = new Image(); i.onload = () => ok(`${i.width}×${i.height}`); i.onerror = () => ok('broken'); i.src = /url\("([^"]+)"/.exec(c)[1]; }), text);
    assert.match(size, /^\d+×\d+$/);
    await remote.mouse.move(...(await at(900, 700)));
    await until('another shape over the desktop', async () => (await pointer()) !== text);
    await remote.mouse.move(...(await at(300, 560)));
    await until('the text pointer again, from memory', async () => (await pointer()) === text);
    const seen = () => readFileSync(clicked, 'latin1').match(/.{6}/gs)?.map((m) => m.charCodeAt(3) - 32) ?? [];
    const [x, y] = await at(800, 60);
    const cdp = await remote.context().newCDPSession(remote);
    await remote.mouse.move(x, y);
    const n = seen().length;
    // xterm names the side buttons 128 and 129, and a release 3.
    for (const button of ['back', 'forward']) for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type, x, y, button, clickCount: 1 });
    await until('both side buttons', () => seen().length === n + 4, 3000);
    assert.deepEqual([seen()[n], seen()[n + 2]], [128, 129]);
    // A pinch arrives as the wheel with ctrlKey, though no key is down. Over there it is Ctrl (16) with the wheel up (64).
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: -10, modifiers: 2 });
    await until('zoom', () => seen().at(-1) === 80, 3000);
    await remote.mouse.wheel(0, 120);
    await until('plain scrolling, Ctrl let go', () => seen().at(-1) === 65, 3000);
    // UniKey on this machine replaces a letter: Backspace and the finished character, both without a key position.
    await remote.mouse.click(...(await at(300, 560)));
    const before = readFileSync(typed, 'utf8').length;
    await remote.keyboard.type('u');
    await remote.evaluate(() => { for (const key of ['Backspace', 'ư']) for (const type of ['keydown', 'keyup']) document.querySelector('.stage').dispatchEvent(new KeyboardEvent(type, { key, code: '', bubbles: true, cancelable: true })); });
    await sleep(400);
    await remote.keyboard.press('Enter');
    assert.equal(await until('text', () => readFileSync(typed, 'utf8').slice(before)), 'ư\n');
    return `text pointer ${size}`;
  });

  await step('the sign shrinks to a mark and frees the area, opens again when pointed at, and stays for the whole session', async () => {
    const size = () => A.app.evaluate(({ BrowserWindow }) => { const b = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('/banner.html')).getBounds(); return `${b.width}×${b.height}`; });
    await until('small', async () => (await size()) === '72×10', 9000);
    const banner = await A.win('banner');
    assert.equal(await banner.getByRole('button', { name: 'Ngắt' }).isVisible(), false);
    assert.equal(await A.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('/banner.html')).isVisible()), true);
    await shot(banner, '07b-small-sign');
    const n = clicks();
    await remote.mouse.click(...(await at(800, 40)));
    await until('the click lands where the sign used to be', () => clicks() === n + 2);
    await remote.mouse.move(...(await at(640, 300)));
    await remote.mouse.move(...(await at(640, 4)));
    await until('opens under the pointer', async () => (await size()) === '460×44');
    await until('name and button', () => banner.getByRole('button', { name: 'Ngắt' }).isVisible());
    await shot(banner, '07c-open-sign');
    await remote.mouse.move(...(await at(640, 500)));
    await until('small again', async () => (await size()) === '72×10', 6000);
  });

  await step('clicks and keys keep arriving while the main process of A is stuck, as it is while Windows handles a title bar', async () => {
    const n = clicks();
    const before = readFileSync(typed, 'utf8').length;
    let stuck = true;
    const block = A.app.evaluate(() => { const t = Date.now(); while (Date.now() - t < 3000); }).then(() => (stuck = false));
    await sleep(200);
    await remote.mouse.click(...(await at(800, 60)));
    await until('press and release', () => clicks() === n + 2, 2000);
    await remote.mouse.click(...(await at(300, 560)));
    await remote.keyboard.type('still here');
    await remote.keyboard.press('Enter');
    await until('text', () => readFileSync(typed, 'utf8').length > before, 2000);
    assert.ok(stuck, 'the main process was still stuck');
    await block;
  });

  let C;
  /** The picture of C is of the same size as A's display. */
  const spot = (x, y) => [x / 1279, y / 799];
  const joinC = async () => {
    await C.open();
    const ask = await until('consent window', () => A.app.windows().find((w) => w.url().includes('/consent.html') && !w.isClosed()));
    await until('button enabled', () => ask.getByRole('button', { name: 'Cho phép' }).isEnabled());
    await ask.getByRole('button', { name: 'Cho phép' }).click().catch(() => undefined);
    await until('C controls A too', () => C.connected());
  };
  await step('a third device comes in beside B: one sign with both names, and its picture', async () => {
    C = await launchViewer({ data: join(tmp, 'C'), env: { DISPLAY: DB }, serverUrl: server.url, email: EMAIL, password: PASS, name: 'Điện thoại' });
    apps.push(C.app);
    await (await A.win('agent')).evaluate(async ([id, password]) => agent.client.approve((await agent.client.devices()).find((d) => d.id === id), password), [C.id, PASS]);
    await joinC();
    assert.equal(await remote.evaluate(() => session.state), 'connected', 'B is not pushed out');
    const signs = A.app.windows().filter((w) => w.url().includes('/banner.html') && !w.isClosed());
    assert.equal(signs.length, 1);
    await until('both names', async () => (await signs[0].locator('span').textContent()) === 'Laptop ở nhà và Điện thoại đang điều khiển máy này');
    await until('the sign opens for the newcomer', () => signs[0].getByRole('button', { name: 'Ngắt' }).isVisible());
    await shot(signs[0], '07e-two-names');
    const sizes = await (await A.win('agent')).evaluate(() => agent.sessions.map((s) => s.video.stream.getVideoTracks()[0].label));
    assert.equal(new Set(sizes).size, 1);
    await until('small again', async () => !(await signs[0].getByRole('button', { name: 'Ngắt' }).isVisible()), 9000);
  });

  await step('two devices: Shift of one does not reach the letters of the other, a drag is not disturbed, both can click', async () => {
    const before = readFileSync(typed, 'utf8');
    await remote.mouse.click(...(await at(300, 560)));
    await remote.keyboard.down('Shift');
    await C.tap('KeyQ');
    await sleep(150);
    await remote.keyboard.press('KeyW');
    await sleep(150);
    await C.keys('+ControlLeft');
    await sleep(100);
    await remote.keyboard.press('KeyE');
    await remote.keyboard.up('Shift');
    await sleep(100);
    await C.keys('-ControlLeft');
    await C.tap('KeyR', 'Enter');
    const text = await until('text', () => readFileSync(typed, 'utf8').slice(before.length));
    assert.equal(text, 'qWEr\n');
    const n = clicks();
    await C.click(...spot(800, 60));
    await until('a click of C', () => clicks() === n + 2, 2000);
    await remote.mouse.move(...(await at(820, 64)));
    await remote.mouse.down();
    await until('B presses', () => clicks() === n + 3, 2000);
    await C.click(...spot(800, 60));
    await C.move(...spot(100, 100));
    await sleep(300);
    assert.equal(clicks(), n + 3, 'C waits while B holds the button');
    await remote.mouse.up();
    await until('B lets go', () => clicks() === n + 4, 2000);
    await sleep(100);
    await C.click(...spot(800, 60));
    await until('C again', () => clicks() === n + 6, 2000).catch(async (e) => { await screenShot(DA, 'c-again'); throw new Error(`${e.message}: ${clicks() - n} of 6`); });
  });

  await step('one of two leaves: its keys go up, the other goes on, and the sign has one name again', async () => {
    const banner = await A.win('banner');
    await C.end();
    await until('one name', async () => (await banner.locator('span').textContent()) === 'Laptop ở nhà đang điều khiển máy này');
    const n = clicks();
    await remote.mouse.click(...(await at(800, 60)));
    await until('B still clicks', () => clicks() === n + 2, 2000);
  });

  await step('with the helper for administrator windows, input goes to it encrypted, and only from devices it knows', async () => {
    const pcKey = await (await A.win('agent')).evaluate(() => agent.client.identity.publicKey);
    const macKey = await remote.evaluate(() => session.client.identity.publicKey);
    const got = [];
    const [real, false_] = [await generateDeviceKey(), await generateDeviceKey()];
    writeFileSync(join(tmp, 'guard.sock.txt'), real.publicKey);
    let talk;
    let sendPicture = null;
    /** Stands in for the service of input.c. */
    const helper = async (allowed, who = real) => {
      const sockets = new Set();
      const s = createServer(async (c) => {
        sockets.add(c);
        c.on('error', () => undefined).on('close', () => got.push('closed'));
        const say = (kind, body = []) => { const b = Buffer.alloc(3 + body.length); b.writeUInt16LE(body.length + 1, 0); b[2] = kind; Buffer.from(body).copy(b, 3); c.write(b); };
        const twin = await GuardTwin.create(pcKey, allowed);
        let rest = Buffer.alloc(0), chain = Promise.resolve();
        c.on('data', (d) => {
          rest = Buffer.concat([rest, d]);
          while (rest.length >= 2 && rest.length >= 2 + rest.readUInt16LE(0)) {
            const b = rest.subarray(2, 2 + rest.readUInt16LE(0));
            rest = rest.subarray(2 + b.length);
            chain = chain.then(async () => {
              if (b[0] === 2) got.push(`rect ${b.readInt32LE(9)}×${b.readInt32LE(13)}`);
              else if (b[0] === 1) { const [device, key, sig] = b.toString('latin1', 1).split('\n'); const yes = await twin.accept(device, { key, sig }); got.push(`known ${yes}`); say(2, [yes ? 1 : 0]); }
              else if (b[0] === 5) got.push(`viewer ${b.toString('utf16le', 1)}`);
              else if (b[0] === 4) { got.push('want'); sendPicture?.(say); }
              else { const e = await twin.open(new Uint8Array(b.subarray(1)).buffer); got.push(e ? String.fromCharCode(e.event[0]) : 'unreadable'); }
            });
          }
        });
        talk = say;
        say(1, Buffer.from(twin.helperKey + (await sign(who.privateKey, `lremote-gatekeeper-v1\n${twin.helperKey}`)), 'latin1'));
      });
      await new Promise((ok) => s.listen(join(tmp, 'guard.sock'), ok));
      return () => new Promise((ok) => { for (const c of sockets) c.destroy(); s.close(ok); });
    };
    const before = clicks();
    let stop = await helper([macKey], false_);
    await until('a stranger on the pipe is left alone', () => got.includes('closed'), 8000);
    assert.equal(got.join(), 'closed', 'and hears nothing');
    await stop();
    got.length = 0;
    stop = await helper([]);
    await until('refused', () => got.includes('known false'), 8000);
    await remote.mouse.click(...(await at(800, 60)));
    await until('the ordinary way', () => clicks() === before + 2, 3000);
    assert.ok(!got.includes('b'), 'nothing reaches a helper that does not know B');
    await stop();
    got.length = 0;
    stop = await helper([macKey]);
    await until('accepted', () => remote.evaluate(() => session.reachesAdministrator), 8000);
    await remote.mouse.click(...(await at(800, 60)));
    const { size: bytes } = statSync(clicked);
    await remote.keyboard.type('ab');
    await until('events', () => got.filter((e) => e === 'k').length === 4 && got.filter((e) => e === 'b').length === 2, 3000);
    await sleep(300);
    assert.equal(clicks(), before + 2, 'the app no longer presses anything itself');
    assert.equal(statSync(clicked).size, bytes, 'nor types');
    assert.ok(got.includes('rect 1280×800') && got.includes('viewer Laptop ở nhà') && !got.includes('unreadable'), got.join());
    // The secure desktop: first a whole picture in red, then its lower half in blue.
    const seen = (y) => remote.evaluate((y) => { const v = document.querySelector('video'); const c = new OffscreenCanvas(v.videoWidth, v.videoHeight).getContext('2d'); c.drawImage(v, 0, 0); const [r, g, b] = c.getImageData(600, y, 1, 1).data; return r > 200 && b < 60 ? 'red' : b > 200 && r < 60 ? 'blue' : `${r},${g},${b}`; }, y);
    const band = (say, top, rows, colour) => {
      say(4, Buffer.from(new Uint32Array([1280, 800, top, rows]).buffer));
      const px = Buffer.from(new Uint32Array(1280 * rows).fill(colour).buffer);
      for (let i = 0; i < px.length; i += 60_000) say(5, px.subarray(i, i + 60_000));
    };
    const bands = [[0, 800, 0xff0000], [400, 400, 0x0000ff]];
    sendPicture = (say) => { const next = bands.shift(); if (next) setTimeout(() => band(say, ...next), 300); };
    talk(3, [1]);
    await until('the secure desktop on B', async () => (await seen(200)) === 'red' && (await seen(700)) === 'blue', 5000).catch(async (e) => { throw new Error(`${e.message} ${await seen(200)} ${await seen(700)} ${got.slice(-5)}`); });
    assert.equal(await remote.evaluate(() => document.querySelector('video').videoHeight), 800);
    await shot(remote, '08a-secure-desktop');
    talk(3, [0]);
    await until('the ordinary desktop on B', async () => (await seen(700)) !== 'blue', 5000);
    await stop();
    await until('back to the ordinary way', () => remote.evaluate(() => !session.reachesAdministrator), 5000);
    assert.equal(await until('full size again', () => remote.evaluate(() => { const v = document.querySelector('video'); return v.videoHeight > 700 && v.videoHeight; }), 5000), 800);
    await remote.mouse.click(...(await at(800, 60)));
    await until('clicks', () => clicks() === before + 4, 3000);
  });

  await step('full screen: the picture fills the display, the toolbar hides, resting at the top edge shows it, and there is a way out', async () => {
    const box = () => remote.evaluate(() => { const r = document.querySelector('video').getBoundingClientRect(); return `${r.x},${r.y} ${r.width}×${r.height}`; });
    const visible = () => remote.evaluate(() => getComputedStyle(document.querySelector('.bar')).visibility === 'visible');
    const keys = () => remote.evaluate(() => window.sent.length);
    await remote.getByRole('button', { name: 'Toàn màn hình' }).click();
    await until('fills the display', async () => (await box()) === '0,0 1280×800');
    await shot(remote, '09-full-screen');
    await remote.mouse.move(600, 400);
    await until('toolbar hides', async () => !(await visible()), 5000);
    await remote.mouse.move(600, 1);
    await remote.mouse.move(600, 300, { steps: 3 });
    await sleep(500);
    assert.equal(await visible(), false, 'passing the top edge does not show it');
    await remote.mouse.move(600, 0);
    await until('toolbar shows', visible);
    await remote.mouse.move(600, 20);
    await sleep(600);
    assert.equal(await visible(), true, 'it stays while the pointer is on it');
    await remote.getByRole('button', { name: 'Thoát toàn màn hình' }).click();
    await until('left full screen', async () => (await box()) !== '0,0 1280×800');
    await remote.evaluate(() => { window.sent = []; const k = session.key.bind(session); session.key = (c, d) => (sent.push(c), k(c, d)); });
    await sleep(500); // The window is still shrinking; the browser drops a request made during that.
    await remote.keyboard.press('Control+Alt+Enter');
    await until('entered by key', async () => (await box()) === '0,0 1280×800');
    await remote.keyboard.press('Control+Alt+Enter');
    await until('left by key', async () => (await box()) !== '0,0 1280×800');
    assert.ok((await keys()) > 0 && !(await remote.evaluate(() => sent.includes('Enter'))), "the shortcut's Enter does not reach the other machine");
  });

  await step('closing the sign ends both sessions and leaves no key stuck', async () => {
    await joinC();
    await remote.keyboard.down('Shift');
    const banner = await A.win('banner');
    // The first moves after the window has changed size can get lost, so point at it again and again, as a person would.
    let n = 0;
    await until('the sign opens', async () => {
      if (n++ % 20 === 0) await remote.mouse.move(...(await at(640 + (n % 3), 4)));
      return banner.getByRole('button', { name: 'Ngắt' }).isVisible();
    });
    await shot(banner, '07d-sign');
    await banner.getByRole('button', { name: 'Ngắt' }).click().catch(() => undefined);
    await until('B is told', () => remote.getByText('Người ở máy kia đã ngắt phiên.').isVisible());
    assert.equal(await until('C is told', () => C.ended()), 'host-stopped');
    await remote.keyboard.up('Shift');
    assert.ok(!A.app.windows().some((w) => w.url().includes('/banner.html') && !w.isClosed()));
  });

  await step('updated from an old version: told once, keeps asking until someone chooses, then connects directly', async () => {
    await A.app.evaluate(({ app }) => app.quit()).catch(() => undefined);
    await sleep(1000);
    const file = join(tmp, 'A', 'settings.json');
    const old = JSON.parse(readFileSync(file, 'utf8'));
    delete old.access;
    writeFileSync(file, JSON.stringify(old));
    A = await launch('A', DA, ['--hidden']);
    A.ui.setDefaultTimeout(8000);
    await A.ui.getByText('thiết bị cùng tài khoản vào thẳng được').waitFor();
    await shot(A.ui, '10-direct-notice');
    await until('B sees A', () => B.ui.getByRole('button', { name: 'Điều khiển' }).isEnabled(), 40_000);
    await remote.getByRole('button', { name: 'Kết nối lại' }).click();
    const ask = await A.win('consent');
    await until('button enabled', () => ask.getByRole('button', { name: 'Từ chối' }).isEnabled());
    await ask.getByRole('button', { name: 'Từ chối' }).click().catch(() => undefined);
    await until('B sees the refusal', () => remote.getByText('Máy kia đã từ chối.').isVisible());
    await A.ui.getByRole('button', { name: 'Cho vào thẳng' }).click();
    await until('notice gone', async () => !(await A.ui.getByText('thiết bị cùng tài khoản vào thẳng được').count()));
    const t = Date.now();
    await remote.getByRole('button', { name: 'Kết nối lại' }).click();
    await until('direct connection', () => remote.evaluate(() => session.state === 'connected'));
    const ms = Date.now() - t;
    await A.win('banner');
    assert.ok(!A.app.windows().some((w) => w.url().includes('/consent.html') && !w.isClosed()));
    // E2E_REPEAT: end and reconnect many times to catch rare failures.
    for (let i = 0; i < Number(process.env.E2E_REPEAT ?? 0); i++) {
      await remote.evaluate(() => session.end());
      if (i % 3 === 0) {
        await A.ui.evaluate(() => desktop.setSettings({ access: 'ask' }));
        await remote.getByRole('button', { name: 'Kết nối lại' }).click();
        const again = await until('consent again', () => A.app.windows().find((w) => w.url().includes('/consent.html') && !w.isClosed()));
        await again.getByRole('button', { name: 'Từ chối' }).click().catch(() => undefined);
        await until('refused again', () => remote.getByText('Máy kia đã từ chối.').isVisible());
        await A.ui.evaluate(() => desktop.setSettings({ access: 'direct' }));
      }
      await remote.getByRole('button', { name: 'Kết nối lại' }).click();
      await until(`reconnect ${i}`, () => remote.evaluate(() => session.state === 'connected'));
    }
    await remote.evaluate(() => session.end());
    // While a session is on, A refuses to have its rights changed, and it hears of the end a moment later.
    await until('A knows', () => A.ui.evaluate(async () => (await desktop.status()).controlledBy === null));
    await A.ui.evaluate(() => desktop.setSettings({ access: 'ask' }));
    return `connected in ${ms} ms`;
  });

  if (LOCAL) await step('the server process dies: the app starts it again and B reconnects by itself', async () => {
    const pid = () => A.app.evaluate(({ app }) => app.getAppMetrics().find((m) => m.serviceName === 'LRemote Server' || m.name === 'LRemote Server')?.pid ?? null);
    const before = await until('server process', pid);
    process.kill(before, 'SIGKILL');
    await until('a new process', async () => { const now = await pid(); return now && now !== before; });
    await until('B is back', () => B.ui.getByText('Đã nối máy chủ').isVisible(), 40_000);
    await until('B sees A', () => B.ui.getByRole('button', { name: 'Điều khiển' }).isEnabled(), 40_000);
  });

  await step('who is there: a machine without a scanner takes the password, a wrong one gets nowhere, and a session that broke off is not asked again', async () => {
    await A.ui.evaluate(() => desktop.setSettings({ access: 'direct', askWho: true }));
    await remote.getByRole('button', { name: 'Kết nối lại' }).click();
    const field = remote.getByLabel('Mật khẩu tài khoản LRemote');
    await field.fill('not this one 2026');
    await shot(remote, '09-who-is-there');
    await remote.getByRole('button', { name: 'Vào', exact: true }).click();
    await remote.getByText('Mật khẩu không đúng.').waitFor();
    assert.notEqual(await remote.evaluate(() => session.state), 'connected');
    assert.equal(await A.ui.evaluate(async () => (await desktop.status()).controlledBy ?? null), null, 'nothing is let in yet');
    await field.fill(PASS);
    await remote.getByRole('button', { name: 'Vào', exact: true }).click();
    await until('connected', () => remote.evaluate(() => session.state === 'connected'));
    assert.match(await A.ui.evaluate(() => desktop.setSettings({ askWho: false }).then(() => 'allowed', (e) => e.message)), /đang bị điều khiển/);
    // B loses the session, and nothing of that reaches A, as when a network goes away. A's own view counts, not what B says.
    await remote.evaluate(() => {
      const [s, { send }] = [(window.first = session), session.client];
      s.client.send = () => undefined;
      s.pc.close = () => undefined;
      s.end('link-failed');
      s.client.send = send;
    });
    await until('connected again, without a question', () => remote.evaluate(() => session !== window.first && session.state === 'connected'));
    // Hung up on purpose: asked again, and the person may think better of it.
    await remote.evaluate(() => session.end());
    await remote.getByRole('button', { name: 'Kết nối lại' }).click();
    await field.waitFor();
    await remote.getByRole('button', { name: 'Thôi', exact: true }).click();
    await until('ended', () => remote.evaluate(() => session.state === 'ended'));
    await A.ui.evaluate(() => desktop.setSettings({ access: 'ask', askWho: false }));
  });

  await step('the session goes on without the message link, can change its route afterwards, and comes back by itself when it breaks', async () => {
    await A.ui.evaluate(() => desktop.setSettings({ access: 'direct' }));
    await remote.getByRole('button', { name: 'Kết nối lại' }).click();
    await until('connected', () => remote.evaluate(() => session.state === 'connected' && session.info));
    // Only the link to the server is cut, as when a name cannot be looked up for a while.
    await remote.evaluate(() => { window.first = session; session.client.disconnect(); });
    await until('B says so', () => remote.getByText('Đang mất đường tới máy chủ').isVisible());
    await shot(remote, '09-server-lost');
    await sleep(GRACE + 1500);
    assert.equal(await remote.evaluate(() => session.state), 'connected');
    await remote.evaluate(() => session.client.connect());
    await until('back online', () => remote.evaluate(() => session.client.link === 'online'));
    await until('the notice goes', async () => !(await remote.getByText('Đang mất đường tới máy chủ').isVisible()));
    // The same for the receiving side of A. The app neither starts it again nor offers to, because that would end the session.
    const agent = await A.win('agent');
    await agent.evaluate(() => window.agent.client.disconnect());
    await until('A knows', () => A.ui.evaluate(async () => (await desktop.status()).agent.link !== 'online'));
    await A.ui.evaluate(() => desktop.reachAgain());
    await sleep(21_000);
    assert.equal(await A.ui.getByText('Chưa điều khiển được máy này từ xa').count(), 0);
    assert.equal(await remote.evaluate(() => session === window.first && session.state), 'connected');
    await agent.evaluate(() => window.agent.client.connect());
    await until('A back online', () => A.ui.evaluate(async () => (await desktop.status()).agent.link === 'online'));
    const route = () => remote.evaluate(() => /ice-ufrag:(\S+)/.exec(session.pc.remoteDescription.sdp)[1]);
    const before = await route();
    await remote.evaluate(() => { session.lastReroute = -1e9; session.reroute(); });
    await until('a new route is agreed on', async () => (await route()) !== before);
    assert.equal(await remote.evaluate(() => session === window.first && session.state), 'connected');
    // Now the session itself breaks: nobody has to press anything.
    await remote.evaluate(() => session.end('link-failed'));
    await until('connected again', () => remote.evaluate(() => session !== window.first && session.state === 'connected'));
    // But not after someone hangs up on purpose.
    await remote.evaluate(() => { window.first = session; session.end(); });
    await sleep(2500);
    assert.equal(await remote.evaluate(() => session === window.first && session.state), 'ended');
    await A.ui.evaluate(() => desktop.setSettings({ access: 'ask' }));
  });

  await step('the receiving side of A comes back when it cannot read its key at first, and when it hangs; A says so meanwhile', async () => {
    // Both windows of A share this storage. Other starts of the page are not touched.
    await A.app.context().addInitScript(() => {
      const how = localStorage.getItem({ '/agent.html': 'e2e-store', '/ui.html': 'e2e-ui-store' }[location.pathname]);
      if (!how) return;
      const { open } = IDBFactory.prototype;
      IDBFactory.prototype.open = function (...a) {
        if (how === 'hangs') return {};
        if (Date.now() < Number(how)) throw new DOMException('Internal error opening backing store for indexedDB.open.', 'UnknownError');
        return open.apply(this, a);
      };
    });
    const start = (how) => A.ui.evaluate((how) => { localStorage.setItem('e2e-store', how); return desktop.identityChanged(); }, how);
    const ready = () => B.ui.locator('.device', { hasText: 'Máy văn phòng' }).getByRole('button', { name: 'Điều khiển' }).isEnabled();
    await start(String(Date.now() + 2500));
    await until('away', async () => !(await ready()));
    await until('back by itself', ready, 12_000);
    await start('hangs');
    await A.ui.getByRole('button', { name: 'Thiết bị', exact: true }).evaluate((b) => b.click());
    await A.ui.getByText('Chưa điều khiển được máy này từ xa').waitFor({ timeout: 16_000 });
    await shot(A.ui, '10-not-within-reach');
    await A.ui.evaluate(() => localStorage.removeItem('e2e-store'));
    await until('started again by the app', ready, 25_000);
    await until('the notice goes', async () => !(await A.ui.getByText('Chưa điều khiển được máy này từ xa').isVisible()));
    // The window itself: it says what is wrong, does not ask for a sign-in that would replace a good key, and goes on by itself.
    await A.ui.evaluate(() => localStorage.setItem('e2e-ui-store', String(Date.now() + 3000)));
    await A.ui.reload();
    await A.ui.getByText('Chưa đọc được khoá của máy này').waitFor({ state: 'attached' });
    await A.ui.locator('.device', { hasText: 'Laptop ở nhà' }).waitFor({ state: 'attached' });
    await A.ui.evaluate(() => localStorage.removeItem('e2e-ui-store'));
  });

  await step('B alone connects directly, then is revoked mid-session', async () => {
    const menu = () => A.ui.evaluate(() => document.querySelector('[aria-label="Tuỳ chọn cho Laptop ở nhà"]').click());
    await menu();
    await A.ui.getByLabel(/vào thẳng máy này/).evaluate((b) => b.click());
    await until('turned on', () => A.ui.evaluate(async () => Object.keys((await desktop.status()).settings.unattended).length === 1));
    await A.ui.getByRole('button', { name: 'Bật cả hai' }).evaluate((b) => b.click());
    await until('kept awake', () => A.ui.evaluate(async () => (await desktop.status()).settings.keepAwake));
    await A.ui.getByRole('button', { name: 'Đóng' }).evaluate((b) => b.click());
    await remote.getByRole('button', { name: 'Kết nối lại' }).click();
    await until('connected', () => remote.evaluate(() => session.state === 'connected'));
    await A.win('banner');
    const denied = await A.ui.evaluate(() => desktop.setUnattended('x', 'y').then(() => 'allowed', (e) => e.message));
    assert.match(denied, /đang bị điều khiển/);
    let st;
    await until('stats', async () => /Cùng mạng.*trễ/.test(st = await remote.locator('.stats').textContent())).catch((e) => { throw new Error(`${e.message}, the last ones: ${st}`); });
    console.log('     ', st);
    // A press on the numbers shows all of them, and one more copies them without anything that says who this is.
    await remote.locator('.bar .stats').click();
    const panel = remote.getByRole('dialog', { name: 'Chi tiết kết nối' });
    await panel.getByText('Cùng mạng').waitFor();
    await panel.getByText('Phiên này').waitFor();
    await shot(remote, '10a-numbers');
    await panel.getByRole('button', { name: 'Chép' }).click();
    await panel.getByRole('button', { name: 'Đã chép' }).waitFor();
    const copied = await B.app.evaluate(({ clipboard }) => clipboard.readText());
    assert.match(copied, /^LRemote \d+\.\d+\.\d+, /);
    assert.match(copied, /- Đường: Cùng mạng/);
    for (const secret of [EMAIL, 'Máy văn phòng', 'Laptop ở nhà', 'localhost', '127.0.0.1']) assert.ok(!copied.includes(secret), secret);
    await remote.keyboard.press('Escape');
    await until('panel closed', async () => !(await panel.count()));
    assert.ok(await remote.evaluate(() => document.activeElement.classList.contains('stage')), 'keys go to the other machine again');
    // The toolbar stays one line high in a narrow window, with the way out in sight.
    const size = (width) => B.app.evaluate(({ BrowserWindow }, w) => { const r = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('/remote.html')); const old = r.getSize(); r.setSize(w, old[1]); return old[0]; }, width);
    const wide = await size(560);
    await until('narrow', () => remote.evaluate(() => innerWidth <= 600));
    const bar = await remote.evaluate(() => { const b = document.querySelector('.bar').getBoundingClientRect(); const end = document.querySelector('.bar .danger').getBoundingClientRect(); return { h: b.height, out: end.right > innerWidth }; });
    await shot(remote, '10-narrow');
    assert.ok(bar.h < 50 && !bar.out, JSON.stringify(bar));
    await size(wide);
    if (shots) {
      await A.ui.getByRole('button', { name: 'Cài đặt' }).evaluate((b) => b.click());
      await A.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('/ui.html')).showInactive());
      await A.ui.screenshot({ path: join(shots, '08-settings.png'), fullPage: true });
      await A.ui.getByRole('button', { name: 'Thiết bị', exact: true }).evaluate((b) => b.click());
      await until('list', () => A.ui.evaluate(() => !!document.querySelector('[aria-label="Tuỳ chọn cho Laptop ở nhà"]')));
    }
    // A remote session cannot widen its own rights.
    for (const what of ['door', 'tunnel']) assert.match(await A.ui.evaluate((w) => desktop[w](true).then(() => 'allowed', (e) => e.message), what), /đang bị điều khiển/);
    assert.match(await A.ui.evaluate(() => desktop.setSettings({ access: 'direct' }).then(() => 'allowed', (e) => e.message)), /đang bị điều khiển/);
    await menu();
    await A.ui.getByRole('button', { name: 'Thu hồi thiết bị…' }).evaluate((b) => b.click());
    const sure = A.ui.getByRole('dialog', { includeHidden: true });
    // B let nobody in here; C came in through A itself.
    assert.equal(await sure.getByText('Thu hồi cả').count(), 0);
    await sure.getByLabel('Mật khẩu của tài khoản').fill('sai-mat-khau');
    await sure.locator('button.danger').evaluate((b) => b.click());
    await sure.getByText('Mật khẩu không đúng.').waitFor({ state: 'attached' });
    assert.equal(await remote.evaluate(() => session.state), 'connected');
    await sure.getByLabel('Mật khẩu của tài khoản').fill(PASS);
    await shot(A.ui, '11-revoke');
    await sure.locator('button.danger').evaluate((b) => b.click());
    await until('sign gone', () => !A.app.windows().some((w) => w.url().includes('/banner.html') && !w.isClosed()), 5000);
    await until('B is back at sign-in', () => B.ui.getByText('Đăng nhập LRemote').isVisible(), 5000);
  });
} catch (e) {
  for (const a of apps) for (const w of a.windows()) console.log('     ', w.url().slice(0, 70), await w.evaluate(() => document.body.innerText.slice(0, 200).replace(/\n+/g, ' | ') + (window.session ? ` [${window.session.state} ${window.session.reason ?? window.session.endReason ?? ''}] ${[...document.querySelectorAll('p,h1,h2')].map((x) => x.innerText).join(' | ')}` : '')).catch((x) => x.message));
  if (!failed) { failed++; console.log('FAIL', e); }
  await screenShot(DA, 'failure-A');
  await screenShot(DB, 'failure-B');
} finally {
  await Promise.allSettled(apps.map((a) => Promise.race([a.close(), sleep(3000).then(() => a.process().kill('SIGKILL'))])));
  await server.close();
  for (const p of procs.reverse()) p.kill();
  rmSync(tmp, { recursive: true, force: true });
}
console.log(failed ? 'FAILED' : 'All steps passed');
process.exit(failed ? 1 : 0);
