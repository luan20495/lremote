/**
 * The app runs the way in from the internet by itself, with a stand-in for Cloudflare's program: it starts, comes back when it ends, is
 * there after a restart, and never outlives the app or runs twice. Linux with Xvfb, after `npm run build`. node e2e/tunnel.e2e.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import electronPath from 'electron';
import { _electron } from 'playwright-core';

const tmp = mkdtempSync(join(tmpdir(), 'lremote-tunnel-'));
const display = `:${process.env.E2E_DISPLAY ?? 92}`;
const xvfb = spawn('Xvfb', [display, '-screen', '0', '1280x800x24'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, fn, ms = 15_000) => {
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

// Named like the real one, and it talks like it. It notes how it was started.
mkdirSync(join(tmp, 'bin', 'real'), { recursive: true });
copyFileSync('/bin/sleep', join(tmp, 'bin', 'real', 'cloudflared'));
const program = join(tmp, 'bin', 'cloudflared');
writeFileSync(program, `#!/bin/bash
while [ $# -gt 0 ]; do case $1 in --pidfile) echo $$ > "$2"; shift;; --config) c=$2; shift;; esac; shift; done
echo "$$ $c \${TUNNEL_URL:-clean}" >> "${tmp}/starts"
for i in 0 1; do echo "2026-12-26T00:00:00Z INF Registered tunnel connection connIndex=$i connection=x" >&2; done
exec "${tmp}/bin/real/cloudflared" 600
`);
chmodSync(program, 0o755);
const starts = () => (existsSync(join(tmp, 'starts')) ? readFileSync(join(tmp, 'starts'), 'utf8').trim().split('\n').map((l) => l.split(' ')) : []);
const alive = (pid) => { try { return execFileSync('ps', ['-o', 'stat=', '-p', pid], { encoding: 'utf8' }).trim()[0] !== 'Z'; } catch { return false; } };
const config = join(tmp, 'config.yml');
const PORT = 20000 + (process.pid % 20000);
const TUNNEL = PORT + 20000;
const write = (port) => writeFileSync(config, `tunnel: 0000\ncredentials-file: ${join(tmp, 'key.json')}\ningress:\n  - hostname: lremote.example.com\n    service: http://127.0.0.1:${port}\n  - service: http_status:404\n`);
writeFileSync(join(tmp, 'key.json'), '{}');

let app;
const open = async () => {
  app = await _electron.launch({
    executablePath: electronPath, args: [...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), resolve(import.meta.dirname, '../apps/desktop'), `--data=${join(tmp, 'data')}`],
    env: { ...process.env, DISPLAY: display, LREMOTE_CLOUDFLARED: program, LREMOTE_TUNNEL_CONFIG: config, TUNNEL_URL: 'http://127.0.0.1:1', LREMOTE_LOCAL_PORT: String(PORT), LREMOTE_TUNNEL_PORT: String(TUNNEL), HTTPS_PROXY: '', https_proxy: '', HTTP_PROXY: '', http_proxy: '' },
  });
  const ui = await until('window', () => app.windows().find((w) => w.url().includes('/ui.html')));
  ui.setDefaultTimeout(10_000);
  return ui;
};
const is = (ui) => ui.evaluate(async () => (await desktop.status()).tunnel.is);

try {
  write(PORT);
  let ui = await open();
  await step('without a server on this machine it waits, and a file that leads to the wrong door is not used', async () => {
    await ui.evaluate(() => desktop.startServer());
    await until('looked', async () => (await is(ui)) === 'wrong-config');
    await ui.evaluate(() => desktop.tunnel(true));
    await sleep(500);
    assert.equal(await is(ui), 'wrong-config');
    await ui.evaluate(() => desktop.tunnel(false));
    assert.equal(starts().length, 0);
    write(TUNNEL);
  });
  await step('nothing runs until someone turns it on, then it is up', async () => {
    assert.equal(await is(ui), 'off');
    await sleep(500);
    assert.equal(starts().length, 0);
    await ui.evaluate(() => desktop.tunnel(true));
    await until('up', async () => (await is(ui)) === 'up');
    assert.equal(starts().length, 1);
    assert.deepEqual(starts()[0].slice(1), [config, 'clean']);
    assert.equal(await ui.evaluate(async () => (await desktop.status()).tunnel.name), 'lremote.example.com');
  });
  await step('it comes back by itself when the program ends', async () => {
    process.kill(Number(starts()[0][0]), 'SIGKILL');
    await until('second', () => starts().length === 2);
    await until('up', async () => (await is(ui)) === 'up');
  });
  await step('closing the app ends it, opening the app starts it', async () => {
    await app.close();
    await until('gone', () => !alive(starts()[1][0]));
    ui = await open();
    await until('up', async () => (await is(ui)) === 'up');
    assert.equal(starts().length, 3);
  });
  await step('one that outlived an app that was killed is ended before the next starts', async () => {
    app.process().kill('SIGKILL');
    await sleep(500);
    assert.ok(alive(starts()[2][0]));
    ui = await open();
    await until('up', async () => (await is(ui)) === 'up');
    assert.equal(starts().length, 4);
    assert.ok(!alive(starts()[2][0]));
  });
  await step('a program that this machine cannot start: the app says so, goes on, and tries again', async () => {
    await ui.evaluate(() => desktop.tunnel(false));
    const good = readFileSync(program);
    writeFileSync(program, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 1, 2, 3, 4]));
    await ui.evaluate(() => desktop.tunnel(true));
    await until('says so', async () => (await is(ui)) === 'retrying');
    assert.ok(await ui.evaluate(async () => (await desktop.status()).server.port > 0));
    rmSync(program);
    writeFileSync(program, good, { mode: 0o755 });
    await until('up', async () => (await is(ui)) === 'up');
    assert.equal(starts().length, 5);
  });
  await step('turning it off, or stopping the server, ends it', async () => {
    await ui.evaluate(() => desktop.tunnel(false));
    await until('gone', () => !alive(starts()[4][0]));
    assert.equal(await is(ui), 'off');
    await ui.evaluate(() => desktop.tunnel(true));
    await until('up', async () => (await is(ui)) === 'up');
    if (process.env.E2E_SHOTS) await ui.screenshot({ path: join(process.env.E2E_SHOTS, '41-tunnel.png'), fullPage: true });
    await ui.evaluate(() => desktop.stopServer());
    await until('gone', () => !alive(starts()[5][0]));
    assert.equal(await is(ui), 'asleep');
  });
} catch (e) {
  failed = true;
  console.log('FAIL', e.stack, starts());
  for (const w of app?.windows() ?? []) if (w.url().includes('/ui.html')) console.log(await w.evaluate(async () => JSON.stringify([(await desktop.status()).tunnel, (await desktop.status()).server, document.body.innerText.slice(0, 300)])).catch(() => ''));
} finally {
  await Promise.race([app?.close().catch(() => undefined), sleep(4000)]);
  for (const [pid] of starts()) if (alive(pid)) { failed = true; console.log('FAIL left over:', pid); process.kill(Number(pid), 'SIGKILL'); }
  xvfb.kill();
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
console.log(failed ? 'FAILED' : 'All steps passed');
process.exit(failed ? 1 : 0);
