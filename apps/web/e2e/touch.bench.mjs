/**
 * What moving, scrolling, zooming and typing with fingers costs the page: work of the main thread, style and layout passes.
 * An emulated iPhone in Electron with the processor slowed down four times. Linux, Xvfb or a display.
 * BENCH_WEB=<built checkout> measures the page of another version with this script.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import electronPath from 'electron';
import { _electron } from 'playwright-core';
import { start } from '../../server/dist/app.js';
import { loadConfig } from '../../server/dist/config.js';
import { electronPhone } from './electron-phone.mjs';

const root = resolve(import.meta.dirname, '../../..');
const tmp = mkdtempSync(join(tmpdir(), 'lremote-touch-'));
const sandbox = process.getuid?.() === 0 ? ['--no-sandbox'] : [];
const server = await start({ ...loadConfig({ PORT: '0', WEB_DIR: join(resolve(process.env.BENCH_WEB ?? root), 'apps/web/dist') }), dataDir: ':memory:', ipLimitScale: 100 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, fn, ms = 10_000) => {
  for (const t = Date.now(); Date.now() - t < ms; await sleep(50)) if (await fn().catch(() => false)) return;
  throw new Error(`Timed out: ${what}`);
};
let sim, phone;
try {
  sim = await _electron.launch({ executablePath: electronPath, args: [...sandbox, join(root, 'tools/simulator'), `--data=${join(tmp, 'sim')}`, `--server=${server.url}`, '--name=Host A'] });
  const host = await sim.firstWindow();
  await until('host', () => host.evaluate(() => window.sim?.client.link === 'online'));
  phone = await electronPhone(join(tmp, 'phone'), sandbox, 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0.0.0 Mobile/15E148 Safari/604.1');
  const { page } = phone;
  const cdp = await phone.newCDPSession();
  await page.goto(server.url);
  await page.getByLabel('Email').fill('sim@lremote.local');
  await page.getByLabel('Mật khẩu', { exact: true }).fill('lremote-sim-2026');
  await page.locator('button.primary').click();
  // The simulated host approves it by itself.
  await page.getByRole('button', { name: 'Điều khiển Host A' }).tap();
  await page.getByRole('button', { name: 'Bắt đầu' }).tap();
  await until('picture', () => page.evaluate(() => document.querySelector('video')?.videoWidth > 0));
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await cdp.send('Performance.enable');
  await sleep(1500);

  const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
  const read = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  const rows = [];
  const measure = async (what, fn) => {
    const a = await read();
    const t = Date.now();
    await page.evaluate(() => { window.gaps = []; let last = performance.now(); const tick = (now) => { gaps.push(now - last); last = now; window.ticking = requestAnimationFrame(tick); }; window.ticking = requestAnimationFrame(tick); });
    await fn();
    const s = (Date.now() - t) / 1000;
    const b = await read();
    const late = await page.evaluate(() => { cancelAnimationFrame(window.ticking); return gaps.filter((g) => g > 25).length / gaps.length; });
    const per = (name) => (b[name] - a[name]) / s;
    rows.push({ what, 'busy %': Math.round(per('TaskDuration') * 100), 'script ms/s': Math.round(per('ScriptDuration') * 1000), 'styles/s': Math.round(per('RecalcStyleCount')), 'layouts/s': Math.round(per('LayoutCount')), 'late frames %': Math.round(late * 100) });
  };
  /** Moves for three seconds, eight milliseconds apart as on a phone with a fast touch screen. */
  const move = async (at) => {
    await touch('touchStart', at(0));
    const t0 = Date.now();
    for (let i = 1; Date.now() - t0 < 3000; i++) {
      await touch('touchMove', at((Date.now() - t0) / 1000));
      await sleep(Math.max(0, t0 + i * 8 - Date.now()));
    }
    await touch('touchEnd', []);
    await sleep(100);
  };
  const [x, y] = [200, 330];
  await measure('nothing', () => sleep(3000));
  await measure('pointer', () => move((s) => [[x + 90 * Math.sin(s * 3), y + 60 * Math.cos(s * 3)]]));
  await sleep(700);
  await measure('scroll', () => move((s) => [[x - 40, y + 80 * Math.sin(s * 3)], [x + 40, y + 80 * Math.sin(s * 3)]]));
  await sleep(700);
  await measure('zoom', () => move((s) => { const d = 60 + 50 * Math.sin(s * 3); return [[x - d, y], [x + d, y]]; }));
  await sleep(700);
  await page.getByRole('button', { name: 'Bàn phím' }).tap();
  const keys = await page.locator('.kb').evaluate((el) => ['a', 's', 'd', 'f', 'g', 'h'].map((k) => { const r = el.querySelector(`button[aria-label="${k}"]`).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }));
  await measure('typing', async () => { const t0 = Date.now(); for (let i = 0; Date.now() - t0 < 3000; i++) { await touch('touchStart', [keys[i % 6]]); await sleep(30); await touch('touchEnd', []); await sleep(50); } });
  console.table(rows);
} finally {
  // A page in the middle of a session asks before it closes.
  phone?.kill();
  await sim?.close();
  await server.close();
  rmSync(tmp, { recursive: true, force: true });
}
process.exit(0);
