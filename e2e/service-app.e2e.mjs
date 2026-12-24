/**
 * The app hands its server to the Windows service and takes it back, without losing accounts, devices or its sign-in.
 * Linux with Xvfb; e2e/fake-service.mjs stands in for LRemoteService.exe.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import electronPath from 'electron';
import { _electron } from 'playwright-core';

const root = join(import.meta.dirname, '..');
const tmp = mkdtempSync(join(tmpdir(), 'lremote-sapp-'));
const programData = join(tmp, 'ProgramData');
mkdirSync(programData);
const display = `:${process.env.E2E_DISPLAY ?? 91}`;
const x = spawn('Xvfb', [display, '-screen', '0', '1280x900x24'], { stdio: 'ignore' });
const shots = process.env.E2E_SHOTS;
const port = 22000 + (process.pid % 20000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, fn, ms = 30_000) => {
  let last;
  for (const t = Date.now(); Date.now() - t < ms; await sleep(100)) { try { const v = await fn(); if (v) return v; } catch (e) { last = e; } }
  throw new Error(`Timed out: ${what} ${last?.message ?? ''}`);
};
const step = async (name, fn) => { const t = Date.now(); const note = await fn(); console.log(`ok   ${name}${note ? `: ${note}` : ''} (${Date.now() - t} ms)`); };
let app, ui;
const launch = async () => {
  app = await _electron.launch({
    executablePath: electronPath, args: [...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), join(root, 'apps/desktop'), `--data=${join(tmp, 'A')}`],
    env: { ...process.env, DISPLAY: display, ProgramData: programData, LREMOTE_SERVICE_HELPER: join(root, 'e2e/fake-service.mjs'), LREMOTE_LOCAL_PORT: String(port), LREMOTE_TUNNEL_PORT: String(port + 1), LREMOTE_TEST_ELECTRON: electronPath, LREMOTE_TEST_SERVICE: join(root, 'apps/desktop/dist/service.mjs') },
  });
  ui = await until('window', () => app.windows().find((w) => w.url().includes('/ui.html')));
  ui.setDefaultTimeout(20_000);
};
const answer = (response) => app.evaluate(({ dialog }, response) => { dialog.showMessageBox = async (_w, o) => ((globalThis.asked = o.message), { response }); }, response);
const status = () => ui.evaluate(() => desktop.status());
const online = () => ui.getByText('Đã nối máy chủ').isVisible();
const has = (...p) => existsSync(join(tmp, ...p));
const press = (name) => ui.getByRole('button', { name, exact: true }).click();
const EMAIL = 'owner@example.test';

try {
  await sleep(500);
  await launch();
  await step('the app runs the server itself; the service is off by default', async () => {
    await press('Dùng máy này làm máy chủ');
    await until('address', () => ui.getByLabel('Máy chủ').inputValue().then((v) => v.startsWith('https://localhost')));
    await ui.getByLabel('Email').fill(EMAIL);
    await ui.getByLabel('Mật khẩu').fill('a rather long password 1');
    await press('Tạo tài khoản');
    await press('Đã lưu, tiếp tục');
    await press('Cho phép');
    await until('online', online);
    await press('Cài đặt');
    const s = await status();
    assert.deepEqual([s.service.on, s.server.service], [false, undefined]);
    if (shots) await ui.getByText('Tự chạy khi PC bật').scrollIntoViewIfNeeded().then(() => ui.screenshot({ path: join(shots, 's1-off.png'), fullPage: true }));
  });
  const print = JSON.parse(readFileSync(join(tmp, 'A', 'server', 'tls.json'), 'utf8')).cert;

  await step('cancel, a refused administrator prompt and a failed start change nothing', async () => {
    await answer(1);
    await press('Bật tự chạy');
    await until('asked', () => app.evaluate(() => globalThis.asked));
    assert.equal((await status()).service.on, false);
    await answer(0);
    for (const [code, text] of [[3, 'Chưa có quyền quản trị'], [22, 'trở lại như cũ']]) {
      writeFileSync(join(programData, 'refuse'), String(code));
      await press('Bật tự chạy');
      await ui.getByText(text).waitFor();
      await until('own server back', async () => { const s = await status(); return !s.service.on && !s.service.busy && s.server && !s.server.service; });
      await until('online', online);
    }
    rmSync(join(programData, 'refuse'));
    assert.ok(has('A', 'server', 'server.key') && !has('A', 'server.before-service'));
  });

  await step('turned on: the service has the same certificate and account, and the app stays signed in', async () => {
    await press('Bật tự chạy');
    const s = await until('on', async () => { const v = await status(); return v.service.on && !v.service.busy && v.server?.service && v; });
    assert.equal(s.service.outdated, false);
    assert.equal(JSON.parse(readFileSync(join(programData, 'LRemote', 'data', 'tls.json'), 'utf8')).cert, print);
    assert.ok(!has('A', 'server') && has('A', 'server.before-service'), 'only one live copy');
    await until('online', online);
    await until('agent online', async () => (await status()).agent.link === 'online');
    assert.deepEqual(await ui.evaluate(() => desktop.serverEmails()), [EMAIL]);
    assert.equal(await ui.getByRole('button', { name: 'Ngừng làm máy chủ' }).count(), 0);
    assert.match(await ui.evaluate(() => desktop.stopServer().then(() => 'stopped', (e) => e.message)), /Tắt mục tự chạy/);
    if (shots) await ui.screenshot({ path: join(shots, 's2-on.png'), fullPage: true });
  });

  await step('new settings are applied, and an update restarts it', async () => {
    writeFileSync(join(tmp, 'A', 'server.env.txt'), 'SIGNUP_CODE=xyz\n');
    await press('Áp dụng cấu hình');
    await until('done', async () => !(await status()).service.busy);
    assert.match(readFileSync(join(programData, 'LRemote', 'data', 'server.env.txt'), 'utf8'), /xyz/);
    await ui.evaluate(() => desktop.service('update'));
    await until('back', async () => (await status()).server?.service);
    await until('online', online);
  });

  await step('the app restarts and does not start a second server', async () => {
    await app.evaluate(({ app }) => app.quit()).catch(() => undefined);
    await sleep(1000);
    await launch();
    await until('online', online);
    await until('service seen', async () => (await status()).server?.service);
    assert.ok(!has('A', 'server'));
  });

  await step('a password changed while the service ran survives turning it off', async () => {
    await ui.evaluate((e) => desktop.serverEmails().then(() => e), EMAIL);
    await answer(0);
    assert.equal(await ui.evaluate((e) => desktop.resetPassword(e, 'changed under the service 2'), EMAIL), true);
    await press('Cài đặt');
    await press('Tắt tự chạy');
    await until('own server', async () => { const s = await status(); return !s.service.on && !s.service.busy && s.server && !s.server.service; });
    await until('online', online);
    assert.ok(has('A', 'server', 'server.key') && !existsSync(join(programData, 'LRemote', 'handover')));
    assert.equal(JSON.parse(readFileSync(join(tmp, 'A', 'server', 'tls.json'), 'utf8')).cert, print);
    await ui.getByLabel('Mật khẩu hiện tại').fill('changed under the service 2');
    await ui.getByLabel('Mật khẩu mới').fill('and a third password 3');
    await press('Đổi mật khẩu');
    await ui.getByText('Đã đổi mật khẩu.').waitFor();
  });

  await step('removed behind the app: it takes the data back on the next start', async () => {
    await answer(0);
    await press('Bật tự chạy');
    await until('on', async () => { const v = await status(); return v.service.on && !v.service.busy && v.server?.service; });
    await app.evaluate(({ app }) => app.quit()).catch(() => undefined);
    await sleep(800);
    await new Promise((r) => spawn(join(root, 'e2e/fake-service.mjs'), ['off'], { env: { ...process.env, ProgramData: programData }, stdio: 'inherit' }).on('exit', r));
    await launch();
    await until('own server', async () => { const s = await status(); return !s.service.on && s.server && !s.server.service; });
    await until('online', online);
  });
  console.log('All steps passed');
} catch (e) {
  console.log('FAIL', e);
  if (shots) await ui?.screenshot({ path: join(shots, 's-fail.png'), fullPage: true }).catch(() => undefined);
  process.exitCode = 1;
}
await app?.evaluate(({ app }) => app.quit()).catch(() => undefined);
if (existsSync(join(programData, 'pid'))) try { process.kill(-Number(readFileSync(join(programData, 'pid'), 'utf8')), 'SIGKILL'); } catch { /* gone */ }
await sleep(500);
x.kill();
process.exit();
