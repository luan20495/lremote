/**
 * Kiểm thử đầu cuối app máy tính trên Linux/X11: hai app thật, hai màn hình ảo riêng.
 * App A cho điều khiển: quay màn hình thật và bơm chuột, phím thật vào một xterm. App B điều khiển.
 * Cần: Xvfb, openbox, xterm. Chạy: npm run e2e:desktop
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import electronPath from 'electron';
import { _electron } from 'playwright-core';
import { start } from '../apps/server/dist/app.js';
import { loadConfig } from '../apps/server/dist/config.js';

const root = join(import.meta.dirname, '..');
const tmp = mkdtempSync(join(tmpdir(), 'noidesk-desk-'));
const shots = process.env.E2E_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const procs = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args, display) => {
  const p = spawn(cmd, args, { stdio: 'ignore', env: { ...process.env, DISPLAY: display, LC_ALL: 'C.UTF-8' } });
  procs.push(p);
  return p;
};
for (const d of [':81', ':82']) run('Xvfb', [d, '-screen', '0', '1280x800x24'], d);
await sleep(700);
for (const d of [':81', ':82']) run('openbox', [], d);
const typed = join(tmp, 'typed.txt');
run('xterm', ['-u8', '-geometry', '70x14+40+420', '-fa', 'DejaVu Sans Mono', '-fs', '12', '-e', `cat > ${typed}`], ':81');

/** E2E_LOCAL=1: không chạy máy chủ riêng, mà bấm nút "Dùng máy này làm máy chủ" như người dùng thật. */
const LOCAL = process.env.E2E_LOCAL === '1';
const PORT = String(20000 + (process.pid % 20000));
const server = LOCAL ? { url: '', close: async () => undefined } : await start({ ...loadConfig({ PORT: '0' }), dataDir: ':memory:', ipLimitScale: 100 });
const apps = [];
const launch = async (name, display, extra = []) => {
  const app = await _electron.launch({
    executablePath: electronPath, env: { ...process.env, DISPLAY: display, NOIDESK_LOCAL_PORT: PORT, HTTPS_PROXY: '', https_proxy: '', HTTP_PROXY: '', http_proxy: '' },
    args: [...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), join(root, 'apps/desktop'), `--data=${join(tmp, name)}`, ...extra],
  });
  apps.push(app);
  if (process.env.E2E_LOG) app.on('window', (w) => w.on('console', (m) => console.log(`[${name}]`, m.text())));
  const win = async (part) => until(`cửa sổ ${part}`, () => app.windows().find((w) => w.url().includes(`/${part}.html`)));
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
  throw new Error(`Chờ quá lâu: ${what}${last ? ` (${last.message})` : ''}`);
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
const EMAIL = 'luan@example.test';
const PASS = 'mat khau rat dai 2026';

try {
  let A = await launch('A', ':81');
  let B;
  let serverCode;
  await step('A tạo tài khoản, lưu mã khôi phục, cho phép điều khiển', async () => {
    const { ui } = A;
    ui.setDefaultTimeout(8000);
    if (LOCAL) {
      await ui.getByRole('button', { name: 'Dùng máy này làm máy chủ' }).click();
      serverCode = await ui.locator('.card b.code').textContent({ timeout: 20_000 });
      const ip = (await ui.locator('.card p.code').first().textContent()).trim();
      server.url = ip;
      await until('điền sẵn địa chỉ', () => ui.getByLabel('Máy chủ').inputValue().then((v) => v === `https://localhost:${PORT}`));
    } else {
      await ui.getByText('Chưa có tài khoản?').click();
      await ui.getByLabel('Máy chủ').fill(server.url);
    }
    await ui.getByLabel('Email').fill('luan');
    await ui.getByRole('button', { name: 'Tạo tài khoản' }).click();
    await ui.getByText('Email cần có dạng').waitFor();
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
    await shot(ui, '1a-canh-bao-co-dau');
    await ui.getByRole('button', { name: 'Ẩn' }).click();
    // Bản LOCAL: tạo bằng mật khẩu khác, rồi đặt lại trên máy chủ ở bước sau.
    await ui.getByLabel('Mật khẩu').fill(LOCAL ? 'mat khau bi quen 1' : PASS);
    assert.equal(await ui.getByText('chữ có dấu').count(), 0);
    await ui.getByLabel('Tên máy này').fill('Máy văn phòng');
    await shot(ui, '1-tao-tai-khoan');
    await ui.getByRole('button', { name: 'Tạo tài khoản' }).click();
    assert.equal(await ui.locator('.codes span').count().then(async (n) => n || (await ui.locator('.codes span').first().waitFor(), ui.locator('.codes span').count())), 8);
    await ui.getByRole('button', { name: 'Đã lưu' }).click();
    await shot(ui, '2-cho-phep');
    await ui.getByRole('button', { name: 'Cho phép', exact: true }).click();
    await until('A sẵn sàng', () => ui.getByText('Máy này').first().isVisible());
    assert.equal(await ui.evaluate(async () => (await desktop.status()).settings.access), 'direct', 'máy mới cài: thiết bị cùng tài khoản vào thẳng');
    // Phần đầu thử chế độ hỏi mỗi lần, phần sau thử vào thẳng.
    await ui.getByRole('button', { name: 'Cài đặt' }).click();
    await ui.getByLabel('Hỏi mỗi lần').check();
    await until('đổi sang hỏi', () => ui.evaluate(async () => (await desktop.status()).settings.access === 'ask'));
    await ui.getByRole('button', { name: 'Thiết bị', exact: true }).click();
  });

  if (LOCAL) await step('quên mật khẩu: đặt lại ngay trên máy chủ, có hỏi lại', async () => {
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
    assert.ok(await box.isVisible(), 'bấm Huỷ thì không đổi gì');
    await shot(ui, '2a-dat-lai');
    await answer(0);
    await box.getByRole('button', { name: 'Đặt lại mật khẩu' }).click();
    await ui.getByText(`Đã đặt lại mật khẩu của ${EMAIL}`).waitFor();
    assert.match(await app.evaluate(() => globalThis.asked), new RegExp(EMAIL));
    await ui.getByRole('button', { name: 'Thiết bị' }).click();
  });

  await step('B đăng nhập, A so mã và duyệt', async () => {
    B = await launch('B', ':82');
    const { ui } = B;
    ui.setDefaultTimeout(8000);
    await ui.getByLabel('Máy chủ').fill(server.url);
    await ui.getByLabel('Email').fill(EMAIL);
    await ui.getByLabel('Mật khẩu').fill(PASS);
    await ui.getByLabel('Tên máy này').fill('Laptop ở nhà');
    await ui.getByRole('button', { name: 'Đăng nhập' }).click();
    if (LOCAL) {
      assert.equal(await ui.locator('dialog b.code').textContent(), serverCode);
      await shot(ui, '3a-so-ma-may-chu');
      await ui.getByRole('button', { name: 'Giống hệt, tin máy chủ này' }).click();
    }
    await ui.getByText('Chờ duyệt thiết bị này').waitFor();
    const code = await until('mã trên B', async () => (await ui.locator('b.code').textContent()) || null);
    const seen = await until('mã trên A', async () => (await A.ui.locator('.card.warn b.code').textContent({ timeout: 500 })) || null);
    assert.equal(seen, code);
    await shot(A.ui, '3-duyet-thiet-bi');
    await A.ui.getByRole('button', { name: 'Mã giống hệt, duyệt' }).click();
    await ui.getByRole('button', { name: 'Không, chỉ dùng' }).click();
    await until('B thấy A sẵn sàng', () => ui.getByRole('button', { name: 'Điều khiển' }).isEnabled());
    await shot(ui, '4-danh-sach');
    return code;
  });

  // Thu cửa sổ của A để thấy xterm phía sau.
  await A.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('/ui.html')).hide());

  let remote;
  const connect = async () => {
    await B.ui.getByRole('button', { name: 'Điều khiển' }).click();
    remote = await B.win('remote');
    remote.setDefaultTimeout(8000);
  };
  await step('A từ chối thì B được báo', async () => {
    await connect();
    const ask = await A.win('consent');
    await until('nút mở', () => ask.getByRole('button', { name: 'Cho phép' }).isEnabled());
    assert.match(await ask.locator('h1').textContent(), /Laptop ở nhà muốn điều khiển máy này/);
    await shot(ask, '5-xin-phep');
    await ask.getByRole('button', { name: 'Từ chối' }).click().catch(() => undefined);
    await until('B thấy từ chối', () => remote.getByText('Máy kia đã từ chối.').isVisible());
  });

  await step('A đồng ý, hình hiện ở B, dấu hiệu hiện ở A', async () => {
    await remote.getByRole('button', { name: 'Kết nối lại' }).click();
    const ask = await until('hộp xin phép', () => A.app.windows().find((w) => w.url().includes('/consent.html') && !w.isClosed()));
    await until('nút mở', () => ask.getByRole('button', { name: 'Cho phép' }).isEnabled());
    await ask.getByRole('button', { name: 'Cho phép' }).click().catch(() => undefined);
    const size = await until('hình', () => remote.evaluate(() => { const v = document.querySelector('video'); return v.videoWidth && `${v.videoWidth}×${v.videoHeight}`; }));
    const banner = await A.win('banner');
    assert.match(await banner.locator('span').textContent(), /Laptop ở nhà đang điều khiển máy này/);
    assert.equal(size, '1280×800');
    return size;
  });

  await step('B bấm vào xterm của A và gõ chữ', async () => {
    await until('connected', () => remote.evaluate(() => session.state === 'connected' && session.info?.canInput));
    const at = (x, y) => remote.evaluate(([x, y]) => {
      const v = document.querySelector('video');
      const r = v.getBoundingClientRect();
      const k = Math.min(r.width / v.videoWidth, r.height / v.videoHeight);
      return [r.x + (r.width - v.videoWidth * k) / 2 + x * k, r.y + (r.height - v.videoHeight * k) / 2 + y * k];
    }, [x, y]);
    await remote.mouse.click(...(await at(300, 560)));
    await sleep(200);
    // Playwright gõ chữ hoa mà không kèm phím Shift, nên bấm tổ hợp như bàn phím thật.
    await remote.keyboard.press('Shift+KeyX');
    await remote.keyboard.type('in chao tu xa 123');
    await remote.keyboard.press('Shift+Digit1');
    await remote.evaluate(() => session.text(' Tiếng Việt'));
    await sleep(700);
    await remote.keyboard.press('Enter');
    const text = await until('chữ trong tệp', () => existsSync(typed) && readFileSync(typed, 'utf8'));
    assert.equal(text, 'Xin chao tu xa 123! Tiếng Việt\n');
    await sleep(400);
    await screenShot(':82', '6-dang-dieu-khien');
    await screenShot(':81', '7-may-bi-dieu-khien');
    return JSON.stringify(text);
  });

  await step('toàn màn hình: hình kín màn hình, thanh ẩn, giữ mép trên thì hiện, có lối ra', async () => {
    const box = () => remote.evaluate(() => { const r = document.querySelector('video').getBoundingClientRect(); return `${r.x},${r.y} ${r.width}×${r.height}`; });
    const visible = () => remote.evaluate(() => getComputedStyle(document.querySelector('.bar')).visibility === 'visible');
    const keys = () => remote.evaluate(() => window.sent.length);
    await remote.getByRole('button', { name: 'Toàn màn hình' }).click();
    await until('kín màn hình', async () => (await box()) === '0,0 1280×800');
    await shot(remote, '9-toan-man-hinh');
    await remote.mouse.move(600, 400);
    await until('thanh tự ẩn', async () => !(await visible()), 5000);
    await remote.mouse.move(600, 1);
    await remote.mouse.move(600, 300, { steps: 3 });
    await sleep(500);
    assert.equal(await visible(), false, 'lướt qua mép trên thì không hiện');
    await remote.mouse.move(600, 0);
    await until('thanh hiện', visible);
    await remote.mouse.move(600, 20);
    await sleep(600);
    assert.equal(await visible(), true, 'chuột ở trên thanh thì không ẩn');
    await remote.getByRole('button', { name: 'Thoát toàn màn hình' }).click();
    await until('đã thoát', async () => (await box()) !== '0,0 1280×800');
    await remote.evaluate(() => { window.sent = []; const k = session.key.bind(session); session.key = (c, d) => (sent.push(c), k(c, d)); });
    await remote.keyboard.press('Control+Alt+Enter');
    await until('vào bằng phím', async () => (await box()) === '0,0 1280×800');
    await remote.keyboard.press('Control+Alt+Enter');
    await until('ra bằng phím', async () => (await box()) !== '0,0 1280×800');
    assert.ok((await keys()) > 0 && !(await remote.evaluate(() => sent.includes('Enter'))), 'Enter của phím tắt không sang máy kia');
  });

  await step('dấu hiệu bị tắt thì phiên cũng dừng, không để phím kẹt', async () => {
    await remote.keyboard.down('Shift');
    const banner = await A.win('banner');
    await banner.getByRole('button', { name: 'Ngắt' }).click().catch(() => undefined);
    await until('B được báo', () => remote.getByText('Người ở máy kia đã ngắt phiên.').isVisible());
    await remote.keyboard.up('Shift');
    assert.ok(!A.app.windows().some((w) => w.url().includes('/banner.html') && !w.isClosed()));
  });

  await step('máy cài từ bản cũ: báo một lần, chưa chọn thì vẫn hỏi, chọn rồi thì vào thẳng', async () => {
    await A.app.evaluate(({ app }) => app.quit()).catch(() => undefined);
    await sleep(1000);
    const file = join(tmp, 'A', 'settings.json');
    const old = JSON.parse(readFileSync(file, 'utf8'));
    delete old.access;
    writeFileSync(file, JSON.stringify(old));
    A = await launch('A', ':81', ['--hidden']);
    A.ui.setDefaultTimeout(8000);
    await A.ui.getByText('thiết bị cùng tài khoản vào thẳng được').waitFor();
    await shot(A.ui, '10-bao-thay-doi');
    await until('B thấy A', () => B.ui.getByRole('button', { name: 'Điều khiển' }).isEnabled(), 40_000);
    await remote.getByRole('button', { name: 'Kết nối lại' }).click();
    const ask = await A.win('consent');
    await until('nút mở', () => ask.getByRole('button', { name: 'Từ chối' }).isEnabled());
    await ask.getByRole('button', { name: 'Từ chối' }).click().catch(() => undefined);
    await until('B thấy từ chối', () => remote.getByText('Máy kia đã từ chối.').isVisible());
    await A.ui.getByRole('button', { name: 'Cho vào thẳng' }).click();
    await until('hết báo', async () => !(await A.ui.getByText('thiết bị cùng tài khoản vào thẳng được').count()));
    const t = Date.now();
    await remote.getByRole('button', { name: 'Kết nối lại' }).click();
    await until('vào thẳng', () => remote.evaluate(() => session.state === 'connected'));
    const ms = Date.now() - t;
    await A.win('banner');
    assert.ok(!A.app.windows().some((w) => w.url().includes('/consent.html') && !w.isClosed()));
    await remote.evaluate(() => session.end());
    await A.ui.evaluate(() => desktop.setSettings({ access: 'ask' }));
    return `nối trong ${ms} ms`;
  });

  await step('cho riêng B vào thẳng, rồi thu hồi B giữa phiên', async () => {
    const menu = () => A.ui.evaluate(() => document.querySelector('[aria-label="Tuỳ chọn cho Laptop ở nhà"]').click());
    await menu();
    await A.ui.getByLabel(/vào thẳng máy này/).evaluate((b) => b.click());
    await until('đã bật', () => A.ui.evaluate(async () => Object.keys((await desktop.status()).settings.unattended).length === 1));
    await A.ui.getByRole('button', { name: 'Bật cả hai' }).evaluate((b) => b.click());
    await until('không ngủ', () => A.ui.evaluate(async () => (await desktop.status()).settings.keepAwake));
    await A.ui.getByRole('button', { name: 'Đóng' }).evaluate((b) => b.click());
    await remote.getByRole('button', { name: 'Kết nối lại' }).click();
    await until('connected', () => remote.evaluate(() => session.state === 'connected'));
    await A.win('banner');
    const denied = await A.ui.evaluate(() => desktop.setUnattended('x', 'y').then(() => 'được', (e) => e.message));
    assert.match(denied, /đang bị điều khiển/);
    const st = await until('thông số', () => remote.evaluate(() => /Cùng mạng/.test(document.querySelector('.stats').textContent) && /trễ/.test(document.querySelector('.stats').textContent) && document.querySelector('.stats').textContent));
    console.log('     ', st);
    if (shots) {
      await A.ui.getByRole('button', { name: 'Cài đặt' }).evaluate((b) => b.click());
      await A.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('/ui.html')).showInactive());
      await A.ui.screenshot({ path: join(shots, '8-cai-dat.png'), fullPage: true });
      await A.ui.getByRole('button', { name: 'Thiết bị', exact: true }).evaluate((b) => b.click());
      await until('danh sách', () => A.ui.evaluate(() => !!document.querySelector('[aria-label="Tuỳ chọn cho Laptop ở nhà"]')));
    }
    // Một phiên từ xa không tự nới quyền cho nó được.
    assert.match(await A.ui.evaluate(() => desktop.setSettings({ access: 'direct' }).then(() => 'được', (e) => e.message)), /đang bị điều khiển/);
    await menu();
    await A.ui.getByRole('button', { name: 'Thu hồi thiết bị' }).evaluate((b) => b.click());
    await until('dấu hiệu tắt', () => !A.app.windows().some((w) => w.url().includes('/banner.html') && !w.isClosed()), 5000);
    await until('B về màn hình đăng nhập', () => B.ui.getByText('Đăng nhập NoiDesk').isVisible(), 5000);
  });
} catch (e) {
  if (!failed) { failed++; console.log('FAIL', e); }
  await screenShot(':81', 'loi-A');
  await screenShot(':82', 'loi-B');
} finally {
  await Promise.allSettled(apps.map((a) => Promise.race([a.close(), sleep(3000).then(() => a.process().kill('SIGKILL'))])));
  await server.close();
  for (const p of procs.reverse()) p.kill();
  rmSync(tmp, { recursive: true, force: true });
}
console.log(failed ? 'HỎNG' : 'Tất cả các bước đều đạt');
process.exit(failed ? 1 : 0);
