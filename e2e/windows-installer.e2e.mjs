/**
 * The path a person takes on their PC, with the real installers: install the old version, make the PC the server,
 * update, turn on running by itself, connect a second machine, update again while the app is open, uninstall and
 * install again. Nobody may have to sign in or be approved twice.
 *
 *   node e2e/windows-installer.e2e.mjs <old Setup.exe> <new Setup.exe>
 *
 * It changes the machine, so run it on one that is thrown away afterwards. On Linux it runs without arguments, with
 * the built app and e2e/fake-service.mjs in place of the installers, to debug the script itself.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import electronPath from 'electron';
import { _electron } from 'playwright-core';
import { approveIn, openDoorIn } from './viewer.mjs';

const WINDOWS = process.platform === 'win32';
const [OLD_SETUP, NEW_SETUP] = process.argv.slice(2);
if (WINDOWS && (!OLD_SETUP || !NEW_SETUP)) throw new Error('give the old and the new Setup.exe');
const root = join(import.meta.dirname, '..');
const tmp = mkdtempSync(join(tmpdir(), 'lremote-inst-'));
const shots = process.env.E2E_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const soon = (what, p, ms = 10_000) => Promise.race([p, sleep(ms).then(() => { throw new Error(`${what}: no answer within ${ms / 1000} s`); })]);
const until = async (what, fn, ms = 40_000) => {
  let last;
  for (const t = Date.now(); Date.now() - t < ms; await sleep(200)) { try { const v = await soon(what, fn()); if (v) return v; } catch (e) { last = e; } }
  throw new Error(`Timed out: ${what} ${last?.message.split('\n')[0] ?? ''}`);
};
let since = Date.now();
const took = (what) => { console.log(`     ${what}: ${Date.now() - since} ms`); since = Date.now(); };
const step = async (name, fn) => { const t = (since = Date.now()); const note = await fn(); console.log(`ok   ${name}${note ? `: ${note}` : ''} (${Date.now() - t} ms)`); };
setTimeout(() => { console.log('FAILED: more than 12 minutes'); process.exit(1); }, 720_000).unref();
const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'ELECTRON_RUN_AS_NODE'));
// B reaches the server at this machine's own address, which must not go through a proxy.
const direct = [process.env.NO_PROXY, 'localhost', ...Object.values(networkInterfaces()).flat().map((a) => a.address)].filter(Boolean).join();
Object.assign(base, { NO_PROXY: direct, no_proxy: direct });

const KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\1f110eac-d5f8-5d7b-8bba-2bc1822b0aed';
const registry = (name) => {
  const r = spawnSync('reg.exe', ['query', KEY, '/v', name], { encoding: 'utf8' });
  return r.status === 0 ? /REG_SZ\s+(.*?)\s*$/m.exec(r.stdout)?.[1] ?? null : null;
};
const programData = WINDOWS ? process.env.ProgramData : join(tmp, 'ProgramData');
const appData = WINDOWS ? join(process.env.APPDATA, 'LRemote') : join(tmp, 'A');
const fake = { ProgramData: programData, LREMOTE_SERVICE_HELPER: join(root, 'e2e/fake-service.mjs'), LREMOTE_LOCAL_PORT: '8787', LREMOTE_TUNNEL_PORT: '8788', LREMOTE_TEST_ELECTRON: electronPath, LREMOTE_TEST_SERVICE: join(root, 'apps/desktop/dist/service.mjs') };

/** What differs between a real Windows PC and the stand-in. */
const pc = WINDOWS ? {
  async install(setup, version) {
    execFileSync(setup, ['/S'], { stdio: 'inherit', timeout: 180_000 });
    await until(`version ${version}`, async () => registry('DisplayVersion') === version && existsSync(pc.exe()));
  },
  folder: () => dirname(/"([^"]+)"/.exec(registry('UninstallString'))?.[1] ?? registry('UninstallString')),
  exe: () => join(pc.folder(), 'LRemote.exe'),
  async uninstall() {
    const folder = pc.folder();
    // The command Windows itself uses. The uninstaller works on from a copy, so this returns before it is finished.
    execFileSync(registry('QuietUninstallString'), { shell: true, stdio: 'inherit', timeout: 180_000 });
    await until('uninstalled', async () => !registry('DisplayVersion') && !existsSync(join(folder, 'LRemote.exe')), 180_000);
    await sleep(3000);
  },
  launch: () => ({ executablePath: pc.exe(), args: [], env: base }),
  service: () => spawnSync('sc.exe', ['query', 'LRemoteServer'], { encoding: 'utf8' }).stdout,
  async restartService() {
    execFileSync('net.exe', ['stop', 'LRemoteServer']);
    execFileSync('net.exe', ['start', 'LRemoteServer']);
  },
} : {
  async install() { await A?.app.close().catch(() => undefined); },
  async uninstall() { spawnSync(join(root, 'e2e/fake-service.mjs'), ['off'], { env: { ...process.env, ...fake } }); },
  launch: () => ({ executablePath: electronPath, args: ['--no-sandbox', join(root, 'apps/desktop'), `--data=${appData}`], env: { ...base, ...fake } }),
  service: () => (existsSync(join(programData, 'pid')) ? 'RUNNING' : ''),
  async restartService() { spawnSync(join(root, 'e2e/fake-service.mjs'), ['update', 'x'], { env: { ...process.env, ...fake } }); },
};
if (!WINDOWS) mkdirSync(programData, { recursive: true });

const apps = [];
const start = async (options) => {
  const app = await _electron.launch({ timeout: 60_000, ...options });
  const win = (part) => until(`window ${part}`, async () => app.windows().find((w) => !w.isClosed() && w.url().includes(`/${part}.html`)));
  const ui = await win('ui');
  ui.setDefaultTimeout(25_000);
  const it = { app, win, ui };
  apps.push(it);
  return it;
};
const quit = async (it) => {
  const gone = new Promise((r) => it.app.once('close', r));
  await it.app.evaluate(({ app }) => app.quit()).catch(() => undefined);
  await soon('closing the app', gone, 20_000);
  await sleep(1000);
};
/** The second machine has the older app too at first, because a newer one cannot always sign in to an older server. It is updated right after the server. */
const OLD_APP = process.env.E2E_OLD_APP ? resolve(process.env.E2E_OLD_APP) : root;
const startB = (from) => start({ executablePath: electronPath, args: [...(WINDOWS ? [] : ['--no-sandbox']), join(from, 'apps/desktop'), `--data=${join(tmp, 'B')}`], env: base });
const updateB = async () => {
  if (OLD_APP === root) return;
  await quit(B);
  B = await startB(root);
  await online(B);
};
const status = (it) => soon('status', it.ui.evaluate(() => desktop.status()));
const online = (it) => until('online', () => it.ui.getByText('Đã nối máy chủ').isVisible(), 90_000);
const press = (it, name, exact = true) => it.ui.getByRole('button', { name, exact }).click();
const shot = (it, name) => shots && it.ui.screenshot({ path: join(shots, `${name}.png`), fullPage: true }).catch(() => undefined);
const EMAIL = 'owner@example.test';
const PASS = 'a rather long password 1';
/** `administrator`: also wait until the helper for administrator windows takes the input. */
const control = async (from, name, administrator = false) => {
  const row = from.ui.locator('.device', { hasText: name });
  await until(`${name} is ready`, () => row.getByRole('button', { name: 'Điều khiển' }).isEnabled(), 90_000);
  // This is about getting there at all. Who is there has tests of its own, and the older version does not know the question.
  await A.ui.evaluate(() => desktop.setSettings({ askWho: false })).catch(() => undefined);
  await row.getByRole('button', { name: 'Điều khiển' }).click();
  const remote = await from.win('remote');
  const at = Date.now();
  const seen = [];
  const note = (who) => (m) => seen.push(`${Date.now() - at} ms ${who}: ${m.text()}`);
  const agent = A.app.windows().find((w) => !w.isClosed() && w.url().includes('/agent.html'));
  const [here, there] = [note('viewer'), note('host')];
  remote.on('console', here);
  agent?.on('console', there);
  let last;
  const look = async () => {
    const [state, width, pc] = await remote.evaluate(() => [window.session?.state, document.querySelector('video')?.videoWidth, ((c) => c && `${c.connectionState} ${c.iceConnectionState} ${c.signalingState}`)(window.session?.pc)]);
    const now = `${state}, ${pc}, picture ${width}`;
    if (now !== last) seen.push(`${Date.now() - at} ms ${(last = now)}`);
    return state === 'connected' && width > 0;
  };
  await until(`a picture of ${name}`, look, 60_000).catch(async (e) => {
    throw new Error(`${e.message}\n${seen.join('\n')}\nviewer: ${await remote.evaluate(() => document.body.innerText)}\nhost: ${await A.ui.locator('body').innerText()}`);
  }).finally(() => agent?.off('console', there));
  if (Date.now() - at > 5000) console.log(`slow, ${Date.now() - at} ms until the picture:\n${seen.join('\n')}`);
  if (administrator) await until('the helper accepts the device', () => remote.evaluate(() => window.session.reachesAdministrator), 20_000);
  await remote.evaluate(() => window.session.end());
  await sleep(500);
  await remote.close();
};

const VERSION = JSON.parse(readFileSync(join(root, 'apps/desktop/package.json'), 'utf8')).version;
let A;
let B;
let code;
try {
  await step('the old version is installed, and the PC becomes the server', async () => {
    await pc.install(OLD_SETUP, process.env.E2E_OLD_VERSION);
    A = await start(pc.launch());
    await press(A, 'Dùng máy này làm máy chủ');
    await until('address', () => A.ui.getByLabel('Máy chủ').inputValue().then((v) => v.includes('localhost')));
    await A.ui.getByLabel('Email').fill(EMAIL);
    await A.ui.getByLabel('Mật khẩu').fill(PASS);
    await A.ui.getByLabel('Tên máy này').fill('PC A');
    await press(A, 'Tạo tài khoản');
    await press(A, 'Đã lưu', false);
    await press(A, 'Cho phép');
    await online(A);
    code = (await status(A)).server.code;
    return WINDOWS ? pc.folder() : '';
  });
  await step('a second machine signs in over the network, is approved and controls the PC', async () => {
    const address = (await status(A)).server.addresses[0];
    B = await startB(OLD_APP);
    await B.ui.getByLabel('Máy chủ').fill(address);
    await B.ui.getByLabel('Email').fill(EMAIL);
    await B.ui.getByLabel('Mật khẩu').fill(PASS);
    await B.ui.getByLabel('Tên máy này').fill('PC B');
    await press(B, 'Đăng nhập');
    await press(B, 'Giống hệt, tin máy chủ này');
    // Where this machine's own address is not a private one, the server takes B for an outsider.
    const locked = B.ui.getByText('đang khoá thiết bị mới từ internet');
    await B.ui.getByText('Chờ duyệt thiết bị này').or(locked).waitFor();
    if (await locked.count()) {
      await openDoorIn(A.ui, PASS);
      await A.ui.getByText('Một thiết bị mới đăng nhập được tới').waitFor();
      await press(B, 'Đăng nhập');
    }
    await B.ui.getByText('Chờ duyệt thiết bị này').waitFor();
    await approveIn(A.ui, PASS);
    await press(B, 'Không, chỉ dùng', false);
    await online(B);
    await control(B, 'PC A');
    return address.replace(/\d+\.\d+/, 'x.x');
  });

  const agree = () => A.app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0 }); });
  const dialog = () => A.ui.getByRole('dialog');
  const both = (ok) => until('the services', async () => { const s = await status(A); return !s.service.busy && !s.admin.busy && ok(s); }, 180_000).catch(async (e) => {
    throw new Error(`${e.message}; the page says: ${await A.ui.locator('body').innerText()}`);
  });
  // From 0.1.11 on there is a helper for administrator windows, and it is what most people update from.
  const [, minor, patch] = (process.env.E2E_OLD_VERSION ?? '0.0.0').split('.').map(Number);
  const hadHelper = WINDOWS && (minor > 1 || patch >= 11);
  if (hadHelper) await step('the old version runs its server as a service and has the helper for administrator windows', async () => {
    await agree();
    await press(A, 'Cài đặt');
    await press(A, 'Bật tự chạy');
    await both((s) => s.service.on && s.server?.service);
    took('service');
    // From 0.1.17 on the app asks for it by itself, right after B was approved.
    if (minor === 1 && patch < 17) await press(A, 'Bật cho 1 thiết bị của tôi');
    await both((s) => s.admin.on);
    took('helper');
    await press(A, 'Thiết bị');
    await online(B);
    took('both online');
    await control(B, 'PC A', true);
    took('session');
  });

  await step('updated: signed in, same server, B gets back by itself', async () => {
    await quit(A);
    await pc.install(NEW_SETUP, VERSION);
    A = await start(pc.launch());
    await online(A);
    const s = await status(A);
    assert.equal(s.server.code, code);
    assert.equal(s.service.on, hadHelper, 'the service stays off until someone turns it on');
    assert.equal(s.service.supported, true);
    await dialog().waitFor();
    await shot(A, '0-asks-after-the-update');
    if (!hadHelper) await press(A, 'Để sau');
    await online(B);
    if (!hadHelper) {
      await updateB();
      await control(B, 'PC A');
    }
  });
  if (hadHelper) await step('one yes, asked for by itself, brings the server and the helper to the new version', async () => {
    const before = await status(A);
    // The helper itself is the same program in some versions.
    assert.equal(before.service.outdated, true);
    assert.match(await dialog().innerText(), /Cập nhật quyền điều khiển đầy đủ/);
    await press(A, 'Tiếp tục');
    await both((s) => s.service.on && !s.service.outdated && s.admin.on && !s.admin.outdated && s.server?.service);
    await dialog().waitFor({ state: 'detached' });
    assert.equal((await status(A)).server.code, code);
    await online(A);
    await online(B);
    await updateB();
    await control(B, 'PC A', true);
    await press(A, 'Cài đặt');
    await press(A, 'Tắt');
    await both((s) => !s.admin.on);
    await press(A, 'Tắt tự chạy');
    await both((s) => !s.service.on && s.server && !s.server.service);
    await press(A, 'Thiết bị');
    await online(A);
    await online(B);
    assert.equal(await dialog().count(), 0, 'turned off on purpose, so nothing asks again');
  });

  const turnOn = async () => {
    await agree();
    await press(A, 'Cài đặt');
    await press(A, 'Bật tự chạy');
    await until('the service', async () => { const s = await status(A); return s.service.on && !s.service.busy && s.server?.service; }, 150_000).catch(async (e) => {
      throw new Error(`${e.message}; the page says: ${await A.ui.locator('.service').last().innerText()}`);
    });
  };
  await step('the button "Bật tự chạy" moves the server into the service; A and B stay signed in', async () => {
    await turnOn();
    await shot(A, '1-service-on');
    assert.match(pc.service(), /RUNNING/);
    assert.equal((await status(A)).server.code, code);
    await online(A);
    await online(B);
    await press(A, 'Thiết bị');
    await control(B, 'PC A');
  });
  await step('the app closed and the service restarted, as after a restart of the PC: B is online without the app', async () => {
    await quit(A);
    await pc.restartService();
    await sleep(3000);
    await online(B);
    assert.equal(await until('A shown as offline', () => B.ui.locator('.device', { hasText: 'PC A' }).getByRole('button', { name: 'Điều khiển' }).isDisabled()), true);
    A = await start(pc.launch());
    await online(A);
    await control(B, 'PC A');
  });
  await step('Setup.exe while the app is open: the app is replaced, the service keeps running', async () => {
    await pc.install(NEW_SETUP, VERSION);
    assert.match(pc.service(), /RUNNING/);
    await online(B);
    A = await start(pc.launch());
    await online(A);
    const s = await status(A);
    assert.deepEqual([s.service.on, s.service.outdated, s.server.code], [true, false, code]);
  });

  if (WINDOWS) await step('control of administrator windows, turned on with its button, takes the input of B', async () => {
    await press(A, 'Cài đặt');
    await press(A, 'Bật');
    await press(A, 'Tiếp tục');
    await A.ui.getByText('màn hình khoá: PC B.').waitFor({ timeout: 60_000 }).catch(async (e) => { throw new Error(`${e.message.split('\n')[0]}; the page says: ${await A.ui.locator('body').innerText()}`); });
    await shot(A, '1b-administrator-windows');
    const s = await status(A);
    assert.deepEqual([s.admin.on, s.admin.outdated, s.admin.devices.length], [true, false, 1]);
    await press(A, 'Thiết bị');
    await control(B, 'PC A', true);
  });

  await step('uninstalled: the service, its program and its firewall rules are gone, the data is handed back', async () => {
    await quit(A);
    await pc.uninstall();
    assert.doesNotMatch(pc.service(), /RUNNING|STOPPED/);
    assert.ok(existsSync(join(programData, 'LRemote', 'handover', 'server.key')), 'handover');
    if (WINDOWS) {
      assert.ok(!existsSync(join(process.env.ProgramFiles, 'LRemote Server')), 'program folder');
      assert.ok(!existsSync(join(process.env.ProgramFiles, 'LRemote Input')), 'folder of the input helper');
      assert.doesNotMatch(spawnSync('sc.exe', ['query', 'LRemoteInput'], { encoding: 'utf8' }).stdout, /RUNNING|STOPPED/);
      assert.notEqual(spawnSync('netsh.exe', ['advfirewall', 'firewall', 'show', 'rule', 'name=LRemote Server']).status, 0, 'firewall');
    }
    assert.ok(existsSync(join(appData, 'settings.json')), 'the app keeps its settings');
  });
  await step('installed again: the app takes the data back, and nobody signs in again', async () => {
    await pc.install(NEW_SETUP, VERSION);
    A = await start(pc.launch());
    await online(A);
    const s = await status(A);
    assert.deepEqual([s.service.on, s.server.service, s.server.code], [false, undefined, code]);
    assert.ok(!existsSync(join(programData, 'LRemote', 'handover')));
    await online(B);
    await control(B, 'PC A');
  });
  await step('turned on and off again with the buttons', async () => {
    await turnOn();
    await press(A, 'Tắt tự chạy');
    await until('own server', async () => { const s = await status(A); return !s.service.on && !s.service.busy && s.server && !s.server.service; }, 120_000);
    await online(A);
    assert.equal((await status(A)).server.code, code);
    assert.doesNotMatch(pc.service(), /RUNNING|STOPPED/);
    await online(B);
  });
  console.log('All steps passed');
} catch (e) {
  console.log(`FAIL ${e.stack}`);
  for (const [i, a] of apps.entries()) await soon('screenshot', shot(a, `fail-${i}`) || Promise.resolve(), 5000).catch(() => undefined);
  for (const f of [join(programData, 'LRemote/data/service.log'), join(process.env.ProgramFiles ?? '', 'LRemote Server/setup.log')]) if (existsSync(f)) console.log(f, '\n', readFileSync(f, 'utf8').slice(-3000));
  process.exitCode = 1;
}
for (const a of apps) try { a.app.process().kill(); } catch { /* gone */ }
if (!WINDOWS) spawnSync(join(root, 'e2e/fake-service.mjs'), ['off'], { env: { ...process.env, ...fake } });
await sleep(1000);
// On Windows a program that is still closing can hold its files. That says nothing about the steps above.
try { rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }); } catch (e) { console.log(`Not cleaned up: ${e.message}`); }
process.exit();
