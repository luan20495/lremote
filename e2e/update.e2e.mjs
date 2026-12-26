/**
 * The whole round of an update on Linux: a key, a signed release, a press on the button, and everything that must not be believed. A script stands
 * in for the Windows installer, and the way of the Mac, where the person puts the new app in place, runs as it is.
 * Needs Xvfb and `npm run build`. node e2e/update.e2e.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createDecipheriv, createPrivateKey, scryptSync, sign } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import electronPath from 'electron';
import { _electron } from 'playwright-core';
import { sha256, signedBytes } from '../apps/desktop/dist/update-tools.mjs';

const root = resolve(import.meta.dirname, '..');
const tmp = mkdtempSync(join(tmpdir(), 'lremote-update-'));
const display = `:${process.env.E2E_DISPLAY ?? 91}`;
const xvfb = spawn('Xvfb', [display, '-screen', '0', '1280x800x24'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, fn, ms = 20_000) => {
  let last;
  for (const t = Date.now(); Date.now() - t < ms; await sleep(100)) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) { last = e; }
  }
  throw new Error(`Timed out: ${what}${last ? ` (${last.message})` : ''}`);
};
let failed = false;
const step = async (name, fn) => {
  const t = Date.now();
  await fn();
  console.log(`ok   ${name} (${Date.now() - t} ms)`);
};

// --- Keys, and a page with releases ---
const tool = (file, args, input) => execFileSync(process.execPath, [join(root, 'tools', file), ...args], { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
const now = JSON.parse(readFileSync(join(root, 'apps/desktop/package.json'), 'utf8')).version;
const next = (n) => now.replace(/\d+$/, (x) => String(Number(x) + n));
const PASSWORD = 'mật khẩu của khoá 1';
const makeKey = (name) => {
  const file = join(tmp, `${name}.key`);
  const open = /^ {4}(\S{43})$/m.exec(tool('update-key.mjs', [file, '--print'], `${PASSWORD}\n${PASSWORD}\n`))[1];
  const box = JSON.parse(readFileSync(file, 'utf8'));
  const b = (n) => Buffer.from(box[n], 'base64url');
  const d = createDecipheriv('aes-256-gcm', scryptSync(PASSWORD, b('salt'), 32, { N: 2 ** 17, r: 8, p: 1, maxmem: 2 ** 28 }), b('iv'));
  d.setAuthTag(b('key').subarray(-16));
  return { file, open, secret: createPrivateKey({ key: Buffer.concat([d.update(b('key').subarray(0, -16)), d.final()]), format: 'der', type: 'pkcs8' }) };
};
const owner = makeKey('owner');
const stranger = makeKey('stranger');
const shown = { json: '', files: {}, asked: [] };
const web = createServer((q, a) => {
  shown.asked.push(q.url);
  const data = q.url === '/latest/download/update.json' ? shown.json : shown.files[q.url];
  if (!data) return a.writeHead(404).end();
  a.writeHead(200, { 'content-length': Buffer.byteLength(data) }).end(data);
});
await new Promise((ok) => web.listen(0, '127.0.0.1', ok));
/** `sent`: what the server hands out in place of the signed file. */
const show = (version, data, { key = owner, sent = data } = {}) => {
  const name = `LRemote-${version}-test.bin`;
  const body = JSON.stringify({ version, date: '2026-12-26', notes: `Bản ${version} chạy êm hơn.\n<b>Không phải HTML</b>`, files: { [`linux-${process.arch}`]: { name, size: data.length, sha256: sha256(data) } } });
  shown.json = JSON.stringify({ body, signatures: [sign(null, signedBytes(body), key.secret).toString('base64url')] });
  shown.files = { [`/download/v${version}/${name}`]: sent };
};

// --- The app ---
const data = join(tmp, 'data');
const downloads = join(tmp, 'downloads');
mkdirSync(downloads);
// It opens a file manager to show the file; this one only takes note.
mkdirSync(join(tmp, 'bin'));
let app;
const open = async (installs) => {
  app = await _electron.launch({
    executablePath: electronPath, args: [...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), join(root, 'apps/desktop'), `--data=${data}`],
    env: { ...process.env, DISPLAY: display, LREMOTE_DOWNLOADS: downloads, LREMOTE_UPDATE_KEY: owner.open, LREMOTE_UPDATE_INSTALLS: installs ? '1' : '', LREMOTE_UPDATE_URL: `http://127.0.0.1:${web.address().port}`, HTTPS_PROXY: '', https_proxy: '', HTTP_PROXY: '', http_proxy: '' },
  });
  await app.evaluate(({ shell }) => { shell.showItemInFolder = (f) => (globalThis.pointed = f); });
  const ui = await until('window', () => app.windows().find((w) => w.url().includes('/ui.html')));
  ui.setDefaultTimeout(10_000);
  return ui;
};
const close = () => Promise.race([app?.close().catch(() => undefined), sleep(4000)]);
const state = (ui) => ui.evaluate(async () => (await desktop.status()).update);
const look = async (ui) => { await ui.evaluate(() => desktop.lookForUpdate()); return state(ui); };

try {
  let ui = await open(true);
  const installer = Buffer.from(`#!/bin/bash\necho "$@" > "${tmp}/ran"\nwhile kill -0 ${app.process().pid} 2>/dev/null; do sleep .1; done\necho closed >> "${tmp}/ran"\n`);
  await step('no answer, a stranger’s signature, the same version, an older one: no offer, and nothing is fetched', async () => {
    assert.equal((await look(ui)).is, 'unknown');
    show(next(1), installer, { key: stranger });
    assert.equal((await look(ui)).is, 'unknown');
    show(now, installer);
    assert.equal((await look(ui)).is, 'none');
    show('0.1.20', installer);
    assert.equal((await look(ui)).is, 'none');
    show(next(1), installer);
    const u = await look(ui);
    assert.deepEqual([u.is, u.version], ['ready', next(1)]);
    assert.match(u.notes, /<b>Không phải HTML<\/b>/);
    assert.ok(!shown.asked.some((x) => x.startsWith('/download')));
  });
  await step('a file that is not the signed one is refused and never run, and the app goes on', async () => {
    const other = Buffer.from(installer);
    other[other.length - 3] ^= 1;
    for (const sent of [other, Buffer.concat([installer, Buffer.from('x')]), installer.subarray(0, 30)]) {
      show(next(1), installer, { sent });
      await ui.evaluate(() => desktop.update());
      const u = await until('refused', async () => { const x = await state(ui); return x.error && x; });
      assert.equal(u.is, 'ready');
      assert.match(u.error, /vẫn ở bản cũ/);
    }
    assert.ok(!existsSync(join(tmp, 'ran')) && !existsSync(join(data, 'update')));
  });
  await step('where the app installs: a press starts the signed installer without a window, and the app closes for it', async () => {
    show(next(1), installer);
    await ui.evaluate(() => void desktop.update().catch(() => undefined));
    await until('the installer saw the app close', () => readFileSync(join(tmp, 'ran'), 'utf8').includes('closed'));
    assert.equal(readFileSync(join(tmp, 'ran'), 'utf8'), '/S --updated --force-run\nclosed\n');
  });
  await step('where the person installs, as on a Mac: the checked file lies among the downloads, over nothing', async () => {
    ui = await open(false);
    const name = `LRemote-${next(1)}-test.bin`;
    writeFileSync(join(downloads, name), 'mine');
    symlinkSync(join(tmp, 'elsewhere'), join(downloads, name.replace('.bin', ' (2).bin')));
    assert.equal((await look(ui)).is, 'ready');
    await ui.evaluate(() => desktop.update());
    const saved = name.replace('.bin', ' (3).bin');
    assert.deepEqual(await state(ui), { is: 'saved', version: next(1), name: saved });
    assert.equal(readFileSync(join(downloads, name), 'utf8'), 'mine');
    assert.ok(!existsSync(join(tmp, 'elsewhere')));
    assert.equal(sha256(readFileSync(join(downloads, saved))), sha256(installer));
    assert.equal(readdirSync(downloads).length, 3);
    assert.equal(await app.evaluate(() => globalThis.pointed), join(downloads, saved));
    assert.ok(app.process().exitCode === null, 'the app goes on');
    assert.equal((await look(ui)).is, 'saved');
    // Fetched again, for example after the file was thrown away.
    await ui.evaluate(() => desktop.update());
    assert.equal((await state(ui)).name, name.replace('.bin', ' (4).bin'));
    show(next(2), installer);
    assert.equal((await look(ui)).version, next(2));
  });
  await step('the signing tool checks its work: other files, a wrong password, a key that no app knows', async () => {
    const folder = join(tmp, 'release');
    mkdirSync(folder);
    writeFileSync(join(tmp, 'notes.txt'), 'x');
    const refuses = (password, why) => assert.throws(() => tool('sign-update.mjs', [owner.file, join(tmp, 'notes.txt'), folder], `${password}\n`), why);
    refuses(PASSWORD, /Không thấy gói nào/);
    writeFileSync(join(folder, `LRemote-${now}-Setup.exe`), 'PK');
    refuses(PASSWORD, /không phải tệp cài/);
    writeFileSync(join(folder, `LRemote-${now}-Setup.exe`), 'MZ');
    writeFileSync(join(folder, `LRemote-${now}-Mac-AppleSilicon.zip`), 'PK');
    refuses('not the password', /Sai mật khẩu/);
    refuses(PASSWORD, /chưa có trong/);
    assert.ok(!existsSync(join(folder, 'update.json')));
    // A copy of the tools and the app that knows the key.
    const copy = join(tmp, 'copy');
    for (const f of ['tools', 'apps/desktop/dist/update-tools.mjs', 'apps/desktop/package.json']) cpSync(join(root, f), join(copy, f), { recursive: true });
    const tools = join(copy, 'apps/desktop/dist/update-tools.mjs');
    writeFileSync(tools, readFileSync(tools, 'utf8').replace(/UPDATE_KEYS = \[[^\]]*\]/, `UPDATE_KEYS = ["${owner.open}"]`));
    execFileSync(process.execPath, [join(copy, 'tools/sign-update.mjs'), owner.file, join(tmp, 'notes.txt'), folder], { input: `${PASSWORD}\n`, stdio: ['pipe', 'pipe', 'pipe'] });
    const made = JSON.parse(JSON.parse(readFileSync(join(folder, 'update.json'), 'utf8')).body);
    assert.deepEqual([made.version, Object.keys(made.files)], [now, ['win32-x64', 'darwin-arm64']]);
  });
} catch (e) {
  failed = true;
  console.log('FAIL', e.stack);
} finally {
  await close();
  web.close();
  xvfb.kill();
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
console.log(failed ? 'FAILED' : 'All steps passed');
process.exit(failed ? 1 : 0);
