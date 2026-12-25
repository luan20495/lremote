/** How long it takes from pressing connect to the first picture, 20 times in a row. Run: node e2e/start.bench.mjs (Linux). Nothing outside this machine takes part. */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import electronPath from 'electron';
import { _electron } from 'playwright-core';
import { start } from '../apps/server/dist/app.js';
import { loadConfig } from '../apps/server/dist/config.js';
import { launchViewer } from './viewer.mjs';

const tmp = mkdtempSync(join(tmpdir(), 'lremote-start-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let xvfb;
if (!process.env.DISPLAY) {
  xvfb = spawn('Xvfb', [':95', '-screen', '0', '1280x800x24'], { stdio: 'ignore' });
  process.env.DISPLAY = ':95';
  await sleep(800);
}
const account = { email: 'sim@lremote.local', password: 'lremote-sim-2026' };
const server = await start({ ...loadConfig({ PORT: '0' }), dataDir: ':memory:', ipLimitScale: 100 });
const apps = [];
const times = { 'app just opened': [], 'app already open': [] };
try {
  const host = await _electron.launch({ executablePath: electronPath, args: [...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), join(import.meta.dirname, '../tools/simulator'), `--data=${join(tmp, 'host')}`, `--server=${server.url}`, '--motion=1'] });
  apps.push(host);
  await (await host.firstWindow()).waitForFunction(() => window.sim?.client.link === 'online');
  const v = await launchViewer({ data: join(tmp, 'v'), serverUrl: server.url, ...account, name: 'Viewer' });
  apps.push(v.app);
  while (await v.page.evaluate(async () => (await c.reloadMe()).device.status !== 'approved')) await sleep(100);
  const once = (cold) => v.page.evaluate(async (cold) => {
    const video = document.getElementById('video');
    if (cold) c.disconnect();
    const t = performance.now();
    if (cold) {
      window.c = new nd.LRemoteClient({ store: new nd.IndexedDbStore('viewer') });
      await c.restore();
      c.connect();
    }
    const s = new nd.ViewerSession(c, (await c.devices()).find((d) => d.hosting), { viewerIsMac: false });
    const first = new Promise((ok) => video.requestVideoFrameCallback(ok));
    s.on('stream', (st) => { video.srcObject = st; });
    await s.start();
    await first;
    const ms = performance.now() - t;
    s.end();
    video.srcObject = null;
    return ms;
  }, cold);
  await once(false);
  for (let i = 0; i < 20; i++) for (const [name, cold] of [['app just opened', true], ['app already open', false]]) {
    await sleep(400);
    times[name].push(await once(cold));
  }
  for (const [name, l] of Object.entries(times)) {
    l.sort((a, b) => a - b);
    console.log(`${name}: first picture after ${l[10].toFixed(0)} ms (median), ${l[17].toFixed(0)} ms (p90)`);
  }
} finally {
  await Promise.allSettled(apps.map((a) => a.close()));
  await server.close();
  xvfb?.kill();
  rmSync(tmp, { recursive: true, force: true });
}
process.exit(0);
