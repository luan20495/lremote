/**
 * Kiểm thử bản web trong trình duyệt thật, với máy chủ thật và máy giả lập.
 * Chạy: npm run build && npm run build -w @noidesk/web && npm run e2e -w @noidesk/web
 * Trình duyệt: E2E_BROWSER=/duong/dan/chromium, để trống thì dùng Chrome đã cài. E2E_ENGINE=firefox|webkit để đổi nhân.
 * E2E_BROWSER=electron chạy trang trong Electron (có H.264). E2E_SHOTS=<thư mục> để lưu ảnh.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as playwright from 'playwright-core';
import electronPath from 'electron';
import { start } from '../../server/dist/app.js';
import { loadConfig } from '../../server/dist/config.js';

const root = join(import.meta.dirname, '../../..');
const tmp = mkdtempSync(join(tmpdir(), 'noidesk-web-'));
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
const EMAIL = 'sim@noidesk.local';
const PASS = 'noidesk-sim-2026';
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
  throw new Error(`Chờ quá lâu: ${what}${last ? ` (${last.message})` : ''}`);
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
    if (shots) await page?.screenshot({ path: join(shots, `loi-${failed}.png`) }).catch(() => undefined);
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
  });
  closers.push(() => browser.close());
  version = `${engine} ${browser.version()}`;
  newPage = async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'vi-VN', ...(engine === 'chromium' ? { permissions: ['clipboard-read', 'clipboard-write'] } : {}) });
    return ctx.newPage();
  };
}
console.log(`Trình duyệt: ${version}\n`);

const watch = (p, sink) => {
  p.on('pageerror', (e) => sink.push(e.message));
  p.on('console', (m) => m.type() === 'error' && sink.push(m.text()));
};
const launchSim = async (name, extra = [], url = server.url) => {
  const app = await playwright._electron.launch({ executablePath: electronPath, args: [...sandbox, join(root, 'tools/simulator'), `--data=${join(tmp, `sim-${closers.length}-${Math.random().toString(36).slice(2)}`)}`, `--server=${url}`, `--name=${name}`, ...extra] });
  closers.push(() => app.close());
  const p = await app.firstWindow();
  if (process.env.E2E_LOG) p.on('console', (m) => console.log(`[${name}]`, m.text()));
  await until(`${name} sẵn sàng`, () => p.evaluate(() => window.sim?.client.link === 'online'));
  return { app, page: p, state: () => p.evaluate(() => window.sim.state()) };
};
const shot = (name) => (shots ? page.screenshot({ path: join(shots, `${name}.png`) }) : undefined);
const see = (text, opts) => page.getByText(text, opts).first().waitFor();
const button = (name, exact = true) => page.getByRole('button', { name, exact });
const signIn = async (name, password = PASS) => {
  await page.getByLabel('Email').fill(EMAIL);
  await page.getByLabel('Mật khẩu').fill(password);
  if (name) await page.getByLabel('Tên trình duyệt này').fill(name);
  await page.locator('button.primary').click();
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

try {
  const sim = await launchSim('Máy A', ['--approve=off']);
  const connect = async (name = 'Máy A') => {
    await button(`Điều khiển ${name}`).click();
    await until('thấy hình', async () => (await page.locator('.cover').count()) === 0 && (await pixel()));
  };
  const endSession = async (ms) => {
    await button('Ngắt').click();
    await page.getByRole('heading', { name: 'Máy tính', exact: true }).waitFor();
    await until('máy kia rảnh', async () => !(await sim.state()).controlled, ms);
  };
  page = await newPage();
  watch(page, errors);
  page.setDefaultTimeout(8000);
  // Giữ lại các kênh /ws để bước kiểm thử tự làm đứt được.
  await page.addInitScript(() => {
    const Real = window.WebSocket;
    window.sockets = [];
    window.WebSocket = class extends Real { constructor(...a) { super(...a); window.sockets.push(this); } };
  });

  await step('sai mật khẩu và đăng ký bị đóng: hiện đúng câu lỗi', async () => {
    await page.goto(server.url);
    await signIn('', 'sai-mat-khau-123');
    await see('Email hoặc mật khẩu không đúng.');
    await shot('01-dang-nhap');
    await button('Chưa có tài khoản? Tạo mới').click();
    await page.getByLabel('Email').fill('khac@noidesk.local');
    await page.getByLabel('Mật khẩu').fill('mot-mat-khau-dai-2026');
    await page.locator('button.primary').click();
    await see('Máy chủ này không mở đăng ký.', { exact: false });
    await button('Đã có tài khoản? Đăng nhập').click();
  });

  await step('đăng nhập: chờ duyệt, mã khớp hai bên, tải lại trang vẫn chờ, duyệt xong tự vào', async () => {
    await signIn('Web thử');
    await see('Chờ duyệt trình duyệt này');
    const shown = await until('mã', async () => { const t = await page.locator('.code').textContent(); return /^[2-9A-Z]{4}(-[2-9A-Z]{4}){2}$/.test(t) && t; });
    await shot('02-cho-duyet');
    await page.reload();
    await until('mã sau khi tải lại', async () => (await page.locator('.code').textContent()) === shown);
    const code = await sim.page.evaluate(async () => {
      const d = (await sim.client.devices()).find((x) => x.status === 'pending');
      await sim.client.approve(d);
      return d.publicKey;
    });
    const { deviceCode } = await import('@noidesk/core');
    assert.equal(await deviceCode(code), shown);
    await page.getByRole('heading', { name: 'Máy tính', exact: true }).waitFor();
    await button('Điều khiển Máy A').waitFor();
  });

  await step('kết nối và thấy đúng màn hình 1', async () => {
    await connect();
    const p = await until('màu xanh dương', async () => { const p = await pixel(); return p && near(p.rgb, [0x1d, 0x4e, 0xd8]) && p; });
    return `${p.w}×${p.h}`;
  });

  await step('chuột: bấm trái, bấm phải, kéo, cuộn', async () => {
    await page.mouse.click(...(await at(0.25, 0.75)));
    let st = await until('bấm', async () => { const v = await sim.state(); return v.clicks === 1 && v; });
    assert.ok(Math.abs(st.cursor.x - 0.25) < 0.01 && Math.abs(st.cursor.y - 0.75) < 0.01, JSON.stringify(st.cursor));
    await page.mouse.move(...(await at(0.5, 0.5)));
    await page.mouse.down({ button: 'right' });
    await until('giữ phải', async () => (await sim.state()).buttons.includes(2));
    await page.mouse.up({ button: 'right' });
    await until('thả phải', async () => (await sim.state()).buttons.length === 0);
    await page.mouse.move(...(await at(0.3, 0.3)));
    await page.mouse.down();
    await page.mouse.move(...(await at(0.8, 0.6)), { steps: 8 });
    await until('kéo', async () => { const v = await sim.state(); return v.buttons.includes(0) && Math.abs(v.cursor.x - 0.8) < 0.01; });
    await page.mouse.up();
    await page.mouse.wheel(0, 240);
    await until('cuộn', async () => (await sim.state()).scroll === 240);
  });

  await step('bàn phím: gõ, tổ hợp, không để trình duyệt nuốt phím', async () => {
    await page.keyboard.type('xin chao');
    await page.keyboard.press('Shift+KeyA');
    await until('chữ', async () => (await sim.state()).text === 'xin chaoA');
    await page.keyboard.down('Shift');
    await until('giữ', async () => (await sim.state()).keys.includes('ShiftLeft'));
    await button('Văn bản').click();
    await until('nhả khi rời màn hình', async () => (await sim.state()).keys.length === 0);
    await page.keyboard.up('Shift');
  });

  await step('ô văn bản: gõ tiếng Việt và đưa vào clipboard', async () => {
    await page.getByLabel('Soạn ở đây').fill(' tiếng Việt 👋');
    await shot('04-van-ban');
    await button('Gõ vào máy kia').click();
    await until('chữ', async () => (await sim.state()).text === 'xin chaoA tiếng Việt 👋');
    await button('Văn bản').click();
    await page.getByLabel('Soạn ở đây').fill('đoạn dài\nhai dòng');
    await button('Đưa vào clipboard').click();
    await until('clipboard', async () => (await sim.state()).clip === 'đoạn dài\nhai dòng');
  });

  await step('nút phím tắt gửi đúng phím của máy kia', async () => {
    const seen = sim.page.waitForEvent('console', { predicate: (m) => m.text().includes('"c":"MetaLeft"') && m.text().includes('"d":true'), timeout: 5000 });
    await button('Phím').click();
    await shot('05-phim');
    await button('Phím Windows').click();
    await seen;
    await until('nhả', async () => (await sim.state()).keys.length === 0);
  });

  await step('dán: clipboard sang máy kia trước, rồi mới tới Ctrl+V', async () => {
    const log = [];
    const onLog = (m) => /SIM (clipboard|input)/.test(m.text()) && log.push(m.text());
    sim.page.on('console', onLog);
    await page.evaluate(() => navigator.clipboard.writeText('từ web'));
    await page.keyboard.press('ControlOrMeta+KeyV');
    await until('tới máy', async () => (await sim.state()).clip === 'từ web');
    await until('phím V', () => log.some((l) => l.includes('"c":"KeyV","d":true')));
    sim.page.off('console', onLog);
    const clip = log.findIndex((l) => l.startsWith('SIM clipboard'));
    const v = log.findIndex((l) => l.includes('"c":"KeyV","d":true'));
    assert.ok(clip >= 0 && clip < v, log.join('\n'));
    assert.equal(log.filter((l) => l.includes('"c":"KeyV","d":true')).length, 1, log.join('\n'));
    await until('nhả hết', async () => (await sim.state()).keys.length === 0);
  });

  await step('sao chép ở máy kia thì về clipboard của trình duyệt', async () => {
    await sim.page.evaluate(() => sim.agent.pushClipboard('từ máy'));
    await until('về web', () => page.evaluate(async () => (await navigator.clipboard.readText()) === 'từ máy'));
  });

  await step('đổi màn hình, chất lượng, cỡ thật', async () => {
    await page.getByLabel('Màn hình', { exact: true }).selectOption('sim-2');
    await until('màu xanh lá', async () => { const p = await pixel(); return p && near(p.rgb, [0x15, 0x80, 0x3d]); });
    await page.getByLabel('Chất lượng hình').selectOption('smooth');
    await button('Cỡ thật').click();
    const target = await until('rộng 1920', async () => { const p = await pixel(); const b = await box(); return p?.w === 1920 && Math.abs(b.w - 1920) < 2 && b; });
    await page.mouse.click(target.x + 960, target.y + 540);
    await until('toạ độ đúng khi cỡ thật', async () => { const { cursor } = await sim.state(); return Math.abs(cursor.x - 0.5) < 0.01 && Math.abs(cursor.y - 0.5) < 0.01; });
    await button('Vừa cửa sổ').click();
    const stats = await until('thông số', async () => { const t = await page.locator('.stats').textContent(); return /ms/.test(t) && /hình\/giây/.test(t) && t; });
    await shot('03-phien');
    return `${stats}; ${await page.locator('.stats').getAttribute('title')}`;
  });

  await step('toàn màn hình: ẩn thanh, mở lại được, chuột vẫn đúng', async () => {
    await button('Toàn màn hình').click();
    await button('Mở thanh công cụ').waitFor();
    await page.mouse.click(...(await at(0.6, 0.6)));
    await until('bấm', async () => Math.abs((await sim.state()).cursor.x - 0.6) < 0.01);
    await button('Mở thanh công cụ').click();
    await button('Thu nhỏ').click();
    await button('Toàn màn hình').waitFor();
  });

  await step('tự ngắt: về danh sách, máy kia rảnh ngay', () => endSession(3000));

  await step('mất kênh máy chủ giữa phiên thì phiên vẫn chạy', async () => {
    await connect();
    const before = (await sim.state()).clicks;
    const count = await page.evaluate(() => { sockets.at(-1).close(); return sockets.length; });
    await until('nối lại /ws', () => page.evaluate((n) => sockets.length > n && sockets.at(-1).readyState === 1, count));
    await page.mouse.click(...(await at(0.2, 0.2)));
    await until('vẫn bấm được', async () => (await sim.state()).clicks === before + 1);
  });

  // Lõi hiện chỉ biết bên kia đã ngắt khi WebRTC hết giờ, nếu máy chủ từng mất phiên. Xem README, mục "Việc cần ở phần lõi".
  await step('ngắt sau khi mất kênh máy chủ: máy kia rồi cũng rảnh', async () => {
    const t = Date.now();
    await endSession(40_000);
    return `sau ${((Date.now() - t) / 1000).toFixed(1)} giây`;
  });

  await step('người ở máy kia ngắt: hiện lý do, kết nối lại được', async () => {
    await connect();
    await sim.page.evaluate(() => sim.agent.stop());
    await see('Người ở máy kia đã ngắt phiên.');
    await shot('06-ket-thuc');
    await button('Kết nối lại').click();
    await until('hình', async () => (await page.locator('.cover').count()) === 0 && (await pixel()));
  });

  await step('chỉ xem được, và ghi clipboard bị trình duyệt từ chối', async () => {
    await sim.page.evaluate(() => { sim.agent.bridge.canInput = async () => false; return sim.agent.refreshInfo(); });
    await see('Chỉ xem được.', { exact: false });
    assert.ok(await button('Phím').isDisabled());
    await page.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(new Error('từ chối')); });
    await sim.page.evaluate(() => sim.agent.pushClipboard('bị chặn'));
    await button('Chép về máy này').waitFor();
    await shot('11-chi-xem');
    await sim.page.evaluate(() => { sim.agent.bridge.canInput = async () => true; });
    await page.evaluate(() => { delete navigator.clipboard.writeText; });
  });

  await step('đóng tab giữa phiên thì máy kia rảnh ngay', async () => {
    // Electron không hiện hộp thoại beforeunload nên không rời trang được; phát thẳng pagehide.
    if (electron) await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    else {
      page.once('dialog', (d) => void d.accept());
      await page.goto('about:blank');
    }
    await until('rảnh', async () => !(await sim.state()).controlled, 5000);
    await page.goto(server.url);
    await button('Điều khiển Máy A').waitFor();
  });

  await step('đang chờ đồng ý: huỷ được, và báo khi mất máy chủ', async () => {
    await sim.page.evaluate(() => { sim.asked = 0; sim.yes = sim.agent.bridge.consent; sim.agent.bridge.consent = () => { sim.asked++; return new Promise(() => {}); }; });
    await button('Điều khiển Máy A').click();
    await see('Đang chờ máy kia đồng ý…');
    await until('đã hỏi', () => sim.page.evaluate(() => sim.asked === 1));
    await shot('12-cho-dong-y');
    await button('Huỷ').click();
    await until('máy kia bỏ yêu cầu', () => sim.page.evaluate(() => !sim.agent.current));
    await button('Điều khiển Máy A').click();
    await until('đã hỏi lại', () => sim.page.evaluate(() => sim.asked === 2));
    await page.evaluate(() => sockets.at(-1).close());
    await see('Mất kết nối tới máy chủ trong lúc chờ.', { exact: false });
    await sim.page.evaluate(() => { sim.agent.bridge.consent = sim.yes; });
    await button('Về danh sách').click();
    await until('máy kia rảnh', () => sim.page.evaluate(() => !sim.agent.current));
  });

  if (!electron) {
    await step('người dùng Mac điều khiển Windows: Cmd+V thành Ctrl+V', async () => {
      const web = page;
      page = await newPage();
      page.setDefaultTimeout(8000);
      await page.addInitScript(() => Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'MacIntel' }));
      await page.goto(server.url);
      await signIn('Mac giả');
      await see('Chờ duyệt trình duyệt này');
      await sim.page.evaluate(async () => sim.client.approve((await sim.client.devices()).find((x) => x.status === 'pending')));
      await button('Điều khiển Máy A').waitFor();
      await connect();
      const log = [];
      const onLog = (m) => m.text().startsWith('SIM input') && log.push(JSON.parse(m.text().slice(10)));
      sim.page.on('console', onLog);
      await page.keyboard.press('Meta+KeyV');
      await until('phím V', () => log.some((e) => e.c === 'KeyV' && !e.d));
      sim.page.off('console', onLog);
      const held = new Set();
      for (const e of log) {
        if (e.c === 'KeyV' && e.d) assert.deepEqual([...held], ['ControlLeft'], JSON.stringify(log));
        if (e.d) held.add(e.c); else held.delete(e.c);
      }
      await until('nhả hết', async () => (await sim.state()).keys.length === 0);
      await endSession();
      await page.context().close();
      page = web;
    });
  }

  const modes = [['denied', 'Máy kia đã từ chối.'], ['timeout', 'không ai bấm đồng ý'], ['no-permission', 'chưa cấp quyền ghi màn hình']];
  const sims = {};
  await Promise.all(modes.map(async ([m]) => (sims[m] = await launchSim(`Máy ${m}`, [`--consent=${m}`, ...(m === 'no-permission' ? ['--platform=mac'] : []), '--approve=off']))));

  await step('duyệt máy mới từ web: so mã rồi duyệt; từ chối một yêu cầu', async () => {
    const list = page.locator('.pending li');
    await until('3 máy chờ', async () => (await list.count()) === 3);
    await shot('07-danh-sach');
    for (const [m] of modes) {
      await list.filter({ hasText: `Máy ${m}` }).getByRole('button').click();
      const shown = await page.locator('dialog .code').textContent();
      assert.match(shown, /^[2-9A-Z]{4}(-[2-9A-Z]{4}){2}$/);
      if (m === 'denied') await shot('08-duyet');
      await button('Mã khớp, duyệt').click();
      await button(`Điều khiển Máy ${m}`).waitFor();
      // Máy chủ chỉ cấp vai trò nhận điều khiển lúc nối, nên máy vừa được duyệt phải nối lại /ws.
      await sims[m].page.evaluate(() => { sim.client.disconnect(); sim.client.connect(); });
    }
    await sim.page.evaluate(async (serverUrl) => {
      const c = new sim.client.constructor({ store: { load: async () => null, save: async () => {}, clear: async () => {} } });
      await c.login({ serverUrl, email: 'sim@noidesk.local', password: 'noidesk-sim-2026', name: 'Máy lạ', platform: 'windows', canHost: true });
    }, server.url);
    await list.filter({ hasText: 'Máy lạ' }).getByRole('button').click();
    await button('Từ chối').click();
    await until('hết chờ', async () => (await list.count()) === 0);
  });

  for (const [m, text] of modes) {
    await step(`lý do kết thúc: ${m}`, async () => {
      await until('bật nút', () => button(`Điều khiển Máy ${m}`).isEnabled());
      await button(`Điều khiển Máy ${m}`).click();
      await see(text, { exact: false });
      await button('Về danh sách').click();
    });
  }

  await step('máy đang bận thì báo bận', async () => {
    await sim.page.evaluate(() => { sim.agent.realCurrent = sim.agent.current; sim.agent.current = { id: 'khac', push() {}, end() {} }; });
    await button('Điều khiển Máy A').click();
    await see('đang được một thiết bị khác điều khiển', { exact: false });
    await sim.page.evaluate(() => { sim.agent.current = null; });
    await button('Về danh sách').click();
  });

  await step('đổi tên, lịch sử, đổi mật khẩu', async () => {
    await button('Đổi tên Máy A').click();
    await page.getByLabel('Tên mới').fill('Máy phòng họp');
    await button('Lưu tên').click();
    await button('Điều khiển Máy phòng họp').waitFor();
    await button('Lịch sử').click();
    await see('Bắt đầu điều khiển', { exact: false });
    await shot('09-lich-su');
    await button('Đóng').click();
    await button('Đổi mật khẩu').click();
    await page.getByLabel('Mật khẩu hiện tại').fill('sai');
    await page.getByLabel('Mật khẩu mới').fill('mat-khau-moi-2026');
    await page.locator('dialog button.primary').click();
    await see('Mật khẩu hiện tại không đúng.');
    await page.getByLabel('Mật khẩu hiện tại').fill(PASS);
    await page.locator('dialog button.primary').click();
    await see('Đã đổi mật khẩu');
    await button('Đóng').click();
  });

  await step('thu hồi một máy từ web', async () => {
    await button('Thu hồi Máy denied').click();
    await page.locator('dialog').getByRole('button', { name: 'Thu hồi', exact: true }).click();
    await until('mất khỏi danh sách', async () => (await button('Điều khiển Máy denied').count()) === 0);
  });

  await step('trình duyệt bị thu hồi giữa phiên: ngắt, xoá khoá, về đăng nhập', async () => {
    await connect('Máy phòng họp');
    await sim.page.evaluate(async () => {
      const d = (await sim.client.devices()).find((x) => x.platform === 'web' && x.status === 'approved');
      await sim.client.revoke(d.id);
    });
    await see('không còn trong tài khoản', { exact: false });
    await until('máy kia rảnh', async () => !(await sim.state()).controlled, 5000);
    await page.reload();
    await page.getByRole('heading', { name: 'Đăng nhập' }).waitFor();
  });

  await step('máy chủ tắt: báo lỗi, giữ khoá, thử lại được', async () => {
    const s2 = await serve();
    await page.goto(s2.url);
    await button('Chưa có tài khoản? Tạo mới').click();
    await signIn('Web đầu tiên');
    await see('Lưu mã khôi phục');
    await shot('10-ma-khoi-phuc');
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

    // Máy giả lập đăng nhập, web duyệt; rồi web đăng xuất và vào lại bằng mã khôi phục.
    const b = await launchSim('Máy B', ['--approve=off'], s2.url);
    await button('Xem mã và duyệt').click();
    await button('Mã khớp, duyệt').click();
    await button('Điều khiển Máy B').waitFor();
    await b.page.evaluate(() => { sim.client.disconnect(); sim.client.connect(); });
    await button('Đăng xuất').click();
    await page.locator('dialog').getByRole('button', { name: 'Đăng xuất', exact: true }).click();
    await see('Đã đăng xuất.');
    await signIn('Web khôi phục');
    await button('Không còn thiết bị nào để duyệt? Dùng mã khôi phục').click();
    await page.getByLabel('Mã khôi phục').fill('SAI-MA');
    await button('Vào bằng mã này').click();
    await see('Mã khôi phục không đúng hoặc đã dùng.');
    await page.getByLabel('Mã khôi phục').fill(code);
    await button('Vào bằng mã này').click();
    await button('Xác minh Máy B').click();
    await button('Mã khớp, tin thiết bị').click();
    await button('Điều khiển Máy B').click();
    await see('Máy kia chưa tin thiết bị này.', { exact: false });
    await b.app.close();
    await s2.close();
  });

  await step('trang không có lỗi JavaScript hay CSP', async () => {
    const real = errors.filter((e) => !/Failed to load resource|WebSocket connection|ERR_INTERNET_DISCONNECTED|ERR_FAILED/.test(e));
    assert.deepEqual(real, []);
  });
} finally {
  await Promise.allSettled(closers.map((f) => f()));
  await server.close();
  xvfb?.kill();
  rmSync(tmp, { recursive: true, force: true });
}
console.log(failed ? `\n${failed} bước hỏng` : '\nTất cả các bước đều đạt');
process.exit(failed ? 1 : 0);
