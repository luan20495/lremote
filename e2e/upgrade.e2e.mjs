/**
 * Upgrades a real setup made by an older version, one machine at a time: PC A (which is also the server), PC B and a
 * signed-in browser. Nobody may have to sign in or be approved again, and old and new must control each other. From 0.1.5 on both keep
 * their data in one folder, and then A also goes back to the old version and forward again, as someone does whose update went wrong.
 * Run on Linux with Xvfb and openbox: OLD=<built checkout of the older version> node e2e/upgrade.e2e.mjs
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import electronPath from 'electron';
import { _electron } from 'playwright-core';
import { approveIn, openDoorIn } from './viewer.mjs';

const NEW = resolve(import.meta.dirname, '..');
const OLD = resolve(process.env.OLD ?? '');
assert.ok(process.env.OLD && existsSync(join(OLD, 'apps/desktop/dist/main.mjs')), 'OLD must point to a built checkout');
const AGE = Number(JSON.parse(readFileSync(join(OLD, 'apps/desktop/package.json'), 'utf8')).version.split('.')[2]);
const SAME = AGE >= 5;
const BASE = Number(process.env.E2E_DISPLAY ?? 85);
const PORT = String(20000 + (process.pid % 20000));
const TUNNEL = String(Number(PORT) + 20000);
const EMAIL = 'minh@example.test';
const PASS = 'a rather long password 2026';
const NEXT = 'the next long password 2026';
const tmp = mkdtempSync(join(tmpdir(), 'lremote-upgrade-'));
const sandbox = process.getuid?.() === 0 ? ['--no-sandbox'] : [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const procs = [];
const apps = new Set();
const run = (cmd, args, display) => procs.push(spawn(cmd, args, { stdio: 'ignore', env: { ...process.env, DISPLAY: display } }));
for (let i = 0; i < 3; i++) run('Xvfb', [`:${BASE + i}`, '-screen', '0', '1280x800x24'], '');
await sleep(800);
for (let i = 0; i < 3; i++) run('openbox', [], `:${BASE + i}`);

const until = async (what, fn, ms = 20_000) => {
  const t = Date.now();
  let last;
  while (Date.now() - t < ms) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) { last = e; }
    await sleep(60);
  }
  throw new Error(`Timed out: ${what}${last ? ` (${last.message.slice(0, 300)})` : ''}`);
};
const step = async (name, fn) => {
  const t = Date.now();
  const note = await fn();
  console.log(`ok   ${name}${note ? `: ${note}` : ''} (${Date.now() - t} ms)`);
};
const start = async (display, args) => {
  const app = await _electron.launch({
    executablePath: electronPath, args: [...sandbox, ...args],
    env: { ...process.env, DISPLAY: `:${BASE + display}`, NOIDESK_LOCAL_PORT: PORT, NOIDESK_TUNNEL_PORT: TUNNEL, LREMOTE_LOCAL_PORT: PORT, LREMOTE_TUNNEL_PORT: TUNNEL, HTTPS_PROXY: '', https_proxy: '', HTTP_PROXY: '', http_proxy: '' },
  });
  apps.add(app);
  return app;
};
const quit = async (app) => {
  apps.delete(app);
  await Promise.race([app.close(), sleep(5000).then(() => app.process().kill('SIGKILL'))]);
  await sleep(800);
};
/** version: which checkout to run. The new one is told where the old one kept its data. */
const desktop = async (name, display, version) => {
  const dir = (v) => `${join(tmp, `${name}-${v === OLD || SAME ? 'old' : 'new'}`)}`;
  const app = await start(display, [join(version, 'apps/desktop'), `--data=${dir(version)}`, ...(version === NEW && !SAME ? [`--old-data=${dir(OLD)}`] : [])]);
  const win = (part) => until(`window ${part}`, () => app.windows().find((w) => !w.isClosed() && w.url().includes(`/${part}.html`)));
  const ui = await win('ui');
  ui.setDefaultTimeout(10_000);
  return { app, win, ui };
};
const online = (ui) => until('online', () => ui.getByText('Đã nối máy chủ').isVisible(), 40_000);
const row = (ui, name) => ui.locator('.device', { hasText: name });
/** Presses Control next to a machine, waits for the picture and closes the window. */
const control = async (from, name, password) => {
  await until(`${name} ready`, () => row(from.ui, name).getByRole('button', { name: 'Điều khiển' }).isEnabled(), 60_000);
  await row(from.ui, name).getByRole('button', { name: 'Điều khiển' }).click();
  const remote = await from.win('remote');
  if (password) {
    await remote.getByLabel('Mật khẩu tài khoản LRemote').fill(password);
    await remote.getByRole('button', { name: 'Vào', exact: true }).click();
  }
  await until(`controlling ${name}`, async () => {
    // A browser closed a moment ago holds the machine for about 5 seconds.
    if (await remote.getByText('đang được một thiết bị khác điều khiển').count()) {
      await sleep(2000);
      await remote.getByRole('button', { name: 'Kết nối lại' }).click();
    }
    return remote.evaluate(() => window.session?.state === 'connected' && document.querySelector('video').videoWidth > 0);
  }, 30_000).catch(async (e) => {
    throw new Error(`${e.message}; the window says: ${await remote.evaluate(() => `${window.session?.state} ${[...document.querySelectorAll('p')].map((p) => p.innerText).join(' | ')}`)}`);
  });
  await remote.evaluate(() => window.session.end());
  await sleep(300);
  await remote.close();
};
const approve = async (by, name) => {
  const card = by.ui.locator('.card.warn', { hasText: name });
  const shown = await until('code', () => card.locator('b.code').textContent());
  await approveIn(by.ui, PASS, 'Duyệt');
  return shown;
};
const letIn = async (by) => {
  // 0.1.4 kept showing the door as open after a device had used it.
  if (await by.ui.getByText('Một thiết bị mới đăng nhập được tới').count()) await by.ui.reload();
  // From 0.1.10 on, new devices need no open door.
  const door = by.ui.getByRole('button', { name: 'Cho thiết bị mới vào từ internet, 10 phút' });
  if (await door.isVisible()) await openDoorIn(by.ui, PASS);
};

/** From 0.1.20 on every session starts with the question who is there. */
const OLD_ASKS = AGE >= 20 ? PASS : undefined;

let failed = false;
try {
  let A = await desktop('A', 0, OLD);
  let B = await desktop('B', 1, OLD);
  let address;
  const joinB = async (pc, by, name) => {
    await letIn(by);
    await pc.ui.getByLabel('Máy chủ').fill(address);
    await pc.ui.getByLabel('Email').fill(EMAIL);
    await pc.ui.getByLabel('Mật khẩu').fill(PASS);
    await pc.ui.getByLabel('Tên máy này').fill(name);
    await pc.ui.getByRole('button', { name: 'Đăng nhập' }).click();
    await pc.ui.getByRole('button', { name: 'Giống hệt, tin máy chủ này' }).click();
    await pc.ui.getByText('Chờ duyệt thiết bị này').waitFor();
    const mine = await until('own code', () => pc.ui.locator('b.code').textContent());
    assert.equal(await approve(by, name), mine);
    await pc.ui.getByRole('button', { name: 'Cho phép', exact: true }).click();
    await online(pc.ui);
  };

  await step('old version: A is the server, B joins, they control each other', async () => {
    await A.ui.getByRole('button', { name: 'Dùng máy này làm máy chủ' }).click();
    address = (await A.ui.locator('.card p.code').first().textContent({ timeout: 25_000 })).trim();
    await until('address', () => A.ui.getByLabel('Máy chủ').inputValue().then((v) => v.includes('localhost')));
    await A.ui.getByLabel('Email').fill(EMAIL);
    await A.ui.getByLabel('Mật khẩu').fill(PASS);
    await A.ui.getByLabel('Tên máy này').fill('PC A');
    await A.ui.getByRole('button', { name: 'Tạo tài khoản' }).click();
    await A.ui.getByRole('button', { name: 'Đã lưu' }).click();
    await A.ui.getByRole('button', { name: 'Cho phép', exact: true }).click();
    await online(A.ui);
    await joinB(B, A, 'PC B');
    await control(B, 'PC A', OLD_ASKS);
    await control(A, 'PC B', OLD_ASKS);
  });

  // A browser profile that stays on disk, like the person's phone or laptop.
  const shell = join(tmp, 'browser');
  mkdirSync(shell);
  writeFileSync(join(shell, 'package.json'), '{"main":"main.cjs"}');
  writeFileSync(join(shell, 'main.cjs'), "const {app,BrowserWindow}=require('electron');app.commandLine.appendSwitch('ignore-certificate-errors');app.setPath('userData',__dirname+'/data');app.whenReady().then(()=>new BrowserWindow({width:1280,height:780}).loadURL(process.env.PAGE||'about:blank'))");
  const browser = async () => {
    process.env.PAGE = address;
    const app = await start(2, [shell]);
    const page = await app.firstWindow();
    page.setDefaultTimeout(15_000);
    return { app, page };
  };
  const databases = (page) => page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name).sort().join());
  const webControls = async (page, name, password) => {
    const it = page.locator('li, .device, .row, article', { hasText: name }).getByRole('button', { name: /Điều khiển/ }).first();
    await until(`web sees ${name}`, () => it.isEnabled(), 40_000);
    await it.click();
    if (password) {
      await page.locator('form.who input[type=password]').fill(password);
      await page.getByRole('button', { name: 'Vào bằng mật khẩu' }).click();
    }
    await until('web picture', () => page.evaluate(() => document.querySelector('video')?.videoWidth > 0), 30_000);
  };
  let W = await browser();
  await step('old version: a browser signs in, is approved and controls A', async () => {
    await letIn(A);
    await W.page.getByLabel('Email').fill(EMAIL);
    await W.page.getByLabel('Mật khẩu', { exact: true }).fill(PASS);
    await W.page.locator('button.primary').click();
    await until('request on A', () => A.ui.locator('.card.warn b.code').first().isVisible());
    await approveIn(A.ui, PASS, 'Duyệt');
    await webControls(W.page, 'PC A', OLD_ASKS);
    return databases(W.page);
  });
  await quit(W.app);

  const before = await A.ui.evaluate(async () => (await desktop.status()).server.code);
  await quit(A.app);
  A = await desktop('A', 0, NEW);
  await step('A updated: still the same server, account and device', async () => {
    await online(A.ui);
    assert.equal(await A.ui.evaluate(async () => (await desktop.status()).server.code), before);
    await row(A.ui, 'PC A').getByText('Máy này').waitFor();
    assert.equal(await A.ui.locator('.card.warn b.code').count(), 0);
    if (!SAME) assert.ok(existsSync(join(tmp, 'A-old', 'settings.json')) && existsSync(join(tmp, 'A-old', 'MOVED.txt')), 'the old folder stays');
    return databases(A.ui);
  });
  await step('B, still old, controls the updated A and the other way round', async () => {
    await online(B.ui);
    assert.equal(await A.ui.evaluate(async () => (await desktop.status()).settings.askWho), true);
    await control(B, 'PC A', OLD_ASKS);
    await control(A, 'PC B', OLD_ASKS);
  });
  W = await browser();
  await step('the browser opens the updated page: still signed in, and it controls A once its person has shown who they are', async () => {
    await webControls(W.page, 'PC A', PASS);
    return databases(W.page);
  });
  await quit(W.app);
  const C = await desktop('C', 2, OLD);
  await step('a new device, approved by the updated A, is trusted by B, which is still old', async () => {
    await joinB(C, A, 'PC C');
    await control(C, 'PC B', OLD_ASKS);
    await control(C, 'PC A', OLD_ASKS);
  });
  await quit(C.app);
  await quit(B.app);
  B = await desktop('B', 1, NEW);
  await step('B updated too: still signed in, control works both ways', async () => {
    await online(B.ui);
    await control(B, 'PC A', PASS);
    await control(A, 'PC B', PASS);
  });
  if (AGE < 20) await step('A names who still comes in without a question', async () => {
    await A.ui.getByRole('button', { name: 'Cài đặt' }).click();
    const said = await A.ui.getByText('nên còn vào được mà không bị hỏi').textContent();
    assert.ok(said.includes('PC C') && !said.includes('PC B'), said);
    await A.ui.getByRole('button', { name: 'Thiết bị', exact: true }).click();
  });
  // Since 0.1.19 the old version never sent the one it had.
  const sent = AGE < 19;
  if (sent) await step('the apps advise a new password in place of the old one, and stop once it is changed', async () => {
    await A.ui.getByText('Nên đổi mật khẩu một lần').waitFor();
    await A.ui.locator('.card.warn').getByRole('button', { name: 'Đổi mật khẩu' }).click();
    const form = A.ui.locator('form.card', { hasText: 'Đổi mật khẩu' });
    await form.locator('input[type=password]').nth(0).fill(PASS);
    await form.locator('input[type=password]').nth(1).fill(NEXT);
    await form.getByRole('button', { name: 'Đổi mật khẩu', exact: true }).click();
    await A.ui.getByText('Đã đổi mật khẩu.').waitFor();
    await A.ui.getByRole('button', { name: 'Thiết bị', exact: true }).click();
    await row(A.ui, 'PC A').waitFor();
    assert.equal(await A.ui.getByText('Nên đổi mật khẩu một lần').count(), 0);
    await control(B, 'PC A', NEXT);
  });
  await step('restarting the updated A does not copy again or sign out', async () => {
    await quit(A.app);
    A = await desktop('A', 0, NEW);
    await online(A.ui);
    await control(B, 'PC A', sent ? NEXT : PASS);
  });
  if (SAME) await step('A goes back to the old version, with the same account, devices and choices, and forward again', async () => {
    const choices = () => A.ui.evaluate(async () => { const { hosting, access, askWho, clipboard, files, keepAwake, unattended, runServer } = (await desktop.status()).settings; return JSON.stringify({ hosting, access, askWho, clipboard, files, keepAwake, unattended, runServer }); });
    await A.ui.evaluate(() => desktop.setSettings({ clipboard: false, keepAwake: true }));
    const were = await choices();
    for (const version of [OLD, NEW]) {
      await quit(A.app);
      A = await desktop('A', 0, version);
      await online(A.ui);
      assert.equal(await A.ui.evaluate(async () => (await desktop.status()).server.code), before);
      assert.equal(await choices(), were);
      assert.equal(await A.ui.locator('.card.warn b.code').count(), 0);
      await control(B, 'PC A', PASS);
      await control(A, 'PC B', PASS);
    }
  });
} catch (e) {
  failed = true;
  console.log('FAIL', e.stack);
  for (const a of apps) for (const w of a.windows()) console.log('     ', w.url().slice(0, 60), await w.evaluate(() => document.body.innerText.slice(0, 500).replace(/\n+/g, ' | ')).catch((x) => x.message));
} finally {
  await Promise.allSettled([...apps].map(quit));
  for (const p of procs.reverse()) p.kill();
  rmSync(tmp, { recursive: true, force: true });
}
console.log(failed ? 'FAILED' : 'All steps passed');
process.exit(failed ? 1 : 0);
