/**
 * What each further controlling device costs the machine being controlled: processor time and upload, for one to three
 * devices that watch the same moving screen. Run: npm run bench:viewers (Linux). BENCH_MOTION: 1 is scrolling text, "video" a film.
 * E2E_TURN_URLS and E2E_TURN_SECRET: everything through this relay, where all of them together get what one would get alone.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import electronPath from 'electron';
import { _electron } from 'playwright-core';
import { start } from '../apps/server/dist/app.js';
import { loadConfig } from '../apps/server/dist/config.js';
import { launchViewer } from './viewer.mjs';

const tmp = mkdtempSync(join(tmpdir(), 'lremote-viewers-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let xvfb;
if (!process.env.DISPLAY) {
  xvfb = spawn('Xvfb', [':96', '-screen', '0', '1280x800x24'], { stdio: 'ignore' });
  process.env.DISPLAY = ':96';
  await sleep(800);
}
/** Seconds of processor time that a process and all its children have used. */
const used = (pid) => {
  const all = readdirSync('/proc').filter((p) => /^\d+$/.test(p)).flatMap((p) => {
    try {
      const f = readFileSync(`/proc/${p}/stat`, 'latin1').split(') ').at(-1).split(' ');
      return [{ pid: Number(p), parent: Number(f[1]), time: (Number(f[11]) + Number(f[12])) / 100 }];
    } catch { return []; }
  });
  const sum = (id) => (all.find((p) => p.pid === id)?.time ?? 0) + all.filter((p) => p.parent === id).reduce((n, p) => n + sum(p.pid), 0);
  return sum(pid);
};
const account = { email: 'sim@lremote.local', password: 'lremote-sim-2026' };
const turn = process.env.E2E_TURN_URLS ? { TURN_URLS: process.env.E2E_TURN_URLS, TURN_SECRET: process.env.E2E_TURN_SECRET } : {};
const server = await start({ ...loadConfig({ PORT: '0', ...turn }), dataDir: ':memory:', ipLimitScale: 100 });
const apps = [];
try {
  const host = await _electron.launch({ executablePath: electronPath, args: [...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), join(import.meta.dirname, '../tools/simulator'), `--data=${join(tmp, 'host')}`, `--server=${server.url}`, `--motion=${process.env.BENCH_MOTION ?? '1'}`] });
  apps.push(host);
  const page = await host.firstWindow();
  await page.waitForFunction(() => window.sim?.client.link === 'online');
  const sent = () => page.evaluate(async () => (await Promise.all(sim.agent.sessions.map(async (s) => { const o = [...(await s.pc.getStats()).values()].find((x) => x.type === 'outbound-rtp'); return [o.bytesSent, o.framesEncoded, o.totalEncodeTime]; }))));
  const measure = async (name) => {
    await sleep(6000);
    const [t, cpu, before] = [performance.now(), used(host.process().pid), await sent()];
    await sleep(10_000);
    const [s, now, after] = [(performance.now() - t) / 1000, used(host.process().pid), await sent()];
    const rate = (i) => after.map((a, k) => (a[i] - before[k][i]) / s);
    console.log(`${name}: ${(((now - cpu) / s) * 100).toFixed(0)}% of one core; per device ${rate(0).map((b) => (b * 8 / 1e6).toFixed(1)).join(' + ') || 0} Mb/s, ${rate(1).map((f) => f.toFixed(0)).join(' + ') || 0} fps`);
  };
  await measure('nobody');
  for (let n = 1; n <= 3; n++) {
    const v = await launchViewer({ data: join(tmp, String(n)), serverUrl: server.url, ...account, name: `Viewer ${n}` });
    apps.push(v.app);
    await v.open(turn.TURN_URLS ? { iceTransportPolicy: 'relay' } : {});
    await v.page.waitForFunction(() => session.state === 'connected');
    await measure(`${n} device${n > 1 ? 's' : ''}`);
  }
} finally {
  await Promise.allSettled(apps.map((a) => a.close()));
  await server.close();
  xvfb?.kill();
  rmSync(tmp, { recursive: true, force: true });
}
