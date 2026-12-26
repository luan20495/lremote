/**
 * Measures two real desktop apps, B controlling A: real screen capture, encoding, decoding, CPU use and input.
 * `npm run bench:desktop` takes about 40 seconds.
 * - Linux: each app has its own Xvfb display. Needs Xvfb.
 * - Windows and Mac: both apps share the screen, so B's small window is part of the picture, and pointer latency is skipped.
 * BENCH_CONTENT=scroll is a picture that costs little to draw; clicks are not measured then.
 * BENCH_ROOT measures another built checkout, BENCH_VIEW makes the viewer's window this wide, BENCH_SETTLE waits longer before measuring, BENCH_TRACE prints every second, BENCH_SIZE sets the Linux display, BENCH_QUALITY picks auto, sharp or smooth.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import electronPath from 'electron';
import { _electron } from 'playwright-core';
import { approveIn } from './viewer.mjs';

const here = import.meta.dirname;
const root = resolve(process.env.BENCH_ROOT ?? join(here, '..'));
const load = (p) => import(pathToFileURL(join(root, p)).href);
const { start } = await load('apps/server/dist/app.js');
const { loadConfig } = await load('apps/server/dist/config.js');
const linux = process.platform === 'linux';
const [W, H] = (process.env.BENCH_SIZE ?? '1920x1080').split('x').map(Number);
const SECONDS = Number(process.env.BENCH_SECONDS ?? 8);
const BASE = Number(process.env.E2E_DISPLAY ?? 95);
const tmp = mkdtempSync(join(tmpdir(), 'lremote-bench-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, fn, ms = 25_000) => {
  const t = Date.now();
  let last;
  while (Date.now() - t < ms) {
    try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
    await sleep(50);
  }
  throw new Error(`Timed out: ${what}${last ? ` (${last.message.split('\n')[0]})` : ''}`);
};
setTimeout(() => { console.log('FAILED: took more than 3 minutes'); process.exit(1); }, 180_000).unref();

const procs = [];
const displays = linux ? [`:${BASE}`, `:${BASE + 1}`] : [undefined, undefined];
if (linux) for (const d of displays) procs.push(spawn('Xvfb', [d, '-screen', '0', `${W}x${H}x24`], { stdio: 'ignore' }));
if (linux) await sleep(1500);
const env = (display) => ({ ...process.env, ...(display ? { DISPLAY: display } : {}), HTTPS_PROXY: '', https_proxy: '', HTTP_PROXY: '', http_proxy: '' });
const flags = process.getuid?.() === 0 ? ['--no-sandbox'] : [];
const server = await start({ ...loadConfig({ PORT: '0' }), dataDir: ':memory:', ipLimitScale: 100 });
const apps = [];
const launch = async (name, display) => {
  const app = await _electron.launch({ executablePath: electronPath, env: env(display), args: [...flags, join(root, 'apps/desktop'), `--data=${join(tmp, name)}`] });
  apps.push(app);
  const win = (part) => until(`window ${part}`, async () => app.windows().find((w) => w.url().includes(`/${part}.html`)));
  const ui = await win('ui');
  ui.setDefaultTimeout(20_000);
  return { app, win, ui };
};
const account = async ({ ui }, name, create) => {
  if (create) await ui.getByText('Chưa có tài khoản?').click();
  await ui.getByLabel('Máy chủ').fill(server.url);
  await ui.getByLabel('Email').fill('test@example.test');
  await ui.getByLabel('Mật khẩu').fill('a rather long password 2026');
  if (create) await ui.getByLabel('Tên máy này').fill(name);
  await ui.getByRole('button', { name: create ? 'Tạo tài khoản' : 'Đăng nhập' }).click();
};
/** Seconds of processor time used so far, by kind of process. */
const cpu = ({ app }) => app.evaluate(({ app }) => Object.fromEntries(app.getAppMetrics().map((m) => [`${m.pid} ${m.serviceName ?? m.name ?? m.type}`, m.cpu.cumulativeCPUUsage ?? 0])));
const pct = (a, q) => { const b = [...a].sort((x, y) => x - y); return b.length ? Math.round(b[Math.min(b.length - 1, Math.floor(b.length * q))] * 10) / 10 : null; };
const r1 = (v) => (v == null ? null : Math.round(v * 10) / 10);

/** Moves the real pointer of B's display and waits for A's real pointer to arrive. */
async function pointer(remote) {
  const { default: koffi } = await import('koffi');
  const x = koffi.load('libX11.so.6');
  const t = koffi.load('libXtst.so.6');
  const open = x.func('void *XOpenDisplay(const char *name)');
  const [a, b] = displays.map((d) => open(d));
  const root = x.func('unsigned long XDefaultRootWindow(void *d)');
  const flush = x.func('int XFlush(void *d)');
  const query = x.func('int XQueryPointer(void *d, unsigned long w, _Out_ unsigned long *r, _Out_ unsigned long *c, _Out_ int *rx, _Out_ int *ry, _Out_ int *wx, _Out_ int *wy, _Out_ unsigned int *mask)');
  const motion = t.func('int XTestFakeMotionEvent(void *d, int screen, int x, int y, unsigned long delay)');
  const at = () => { const [r, c, rx, ry, wx, wy, m] = Array.from({ length: 7 }, () => [0]); query(a, root(a), r, c, rx, ry, wx, wy, m); return `${rx[0]},${ry[0]}`; };
  const box = await remote.evaluate(() => { const v = document.querySelector('video').getBoundingClientRect(); return { x: v.x + screenX + (outerWidth - innerWidth) / 2, y: v.y + screenY + (outerHeight - innerHeight), w: v.width, h: v.height }; });
  const out = [];
  let lost = 0;
  for (let i = 0; i < 120; i++) {
    const before = at();
    motion(b, -1, Math.round(box.x + box.w * (0.2 + 0.5 * ((i * 0.37) % 1))), Math.round(box.y + box.h * (0.3 + 0.4 * ((i * 0.61) % 1))), 0);
    flush(b);
    const t0 = performance.now();
    while (at() === before && performance.now() - t0 < 300) await new Promise((r) => setImmediate(r));
    const ms = performance.now() - t0;
    if (ms < 300) out.push(ms); else lost++;
    await sleep(20 + Math.random() * 17);
  }
  // A fast mouse: 1000 positions a second for one second. How many different positions does A's pointer visit?
  const seen = new Set();
  const t0 = performance.now();
  for (let i = 0; performance.now() - t0 < 1000;) {
    if (performance.now() - t0 >= i) { motion(b, -1, Math.round(box.x + box.w * (0.2 + 0.0005 * i)), Math.round(box.y + box.h / 2 + 100 * Math.sin(i / 40)), 0); flush(b); i++; }
    seen.add(at());
    await new Promise((r) => setImmediate(r));
  }
  return { 'pointer, median ms': pct(out, 0.5), 'pointer, p90 ms': pct(out, 0.9), 'pointer lost': lost, 'pointer updates/s': seen.size };
}

let code = 0;
try {
  const light = process.env.BENCH_CONTENT === 'scroll';
  procs.push(spawn(light ? process.execPath : electronPath, light ? [join(here, 'bench/scroll.mjs')] : [...flags, join(here, 'bench/content.mjs')], { env: env(displays[0]), stdio: 'ignore' }));
  const A = await launch('A', displays[0]);
  await account(A, 'A', true);
  await A.ui.getByRole('button', { name: 'Đã lưu' }).click();
  await A.ui.getByRole('button', { name: 'Cho phép', exact: true }).click();
  await A.ui.evaluate(() => desktop.setSettings({ askWho: false }));
  const B = await launch('B', displays[1]);
  await account(B, 'B', false);
  await approveIn(A.ui, 'a rather long password 2026');
  await B.ui.getByRole('button', { name: 'Không, chỉ dùng' }).click();
  const hideUi = ({ app }) => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('/ui.html')).hide());
  await hideUi(A);
  const agent = await A.win('agent');
  await agent.evaluate(() => { const O = RTCPeerConnection; window.RTCPeerConnection = class extends O { constructor(...a) { super(...a); window.pc = this; } }; });
  if (process.env.BENCH_AGENT_JS) await agent.evaluate(process.env.BENCH_AGENT_JS);
  await B.ui.getByRole('button', { name: 'Điều khiển' }).click();
  const remote = await B.win('remote');
  await hideUi(B);
  await until('connected', () => remote.evaluate(() => session.state === 'connected' && session.info?.canInput && document.querySelector('video').videoWidth > 0));
  await B.app.evaluate(({ BrowserWindow, screen }, [linux, W, H]) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('/remote.html'));
    const { workArea: a } = screen.getPrimaryDisplay();
    w.setBounds(linux ? { x: 0, y: 0, width: Math.min(W, Number(process.env.BENCH_VIEW ?? W)), height: Math.min(H, Math.round(Number(process.env.BENCH_VIEW ?? W) * H / W)) } : { x: a.x, y: a.y + a.height - 320, width: 520, height: 320 });
    if (!linux) w.setAlwaysOnTop(true);
  }, [linux, W, H]);
  if (process.env.BENCH_QUALITY) await remote.evaluate((q) => session.setQuality(q), process.env.BENCH_QUALITY);
  await remote.evaluate(() => {
    const v = document.querySelector('video');
    window.frames = [];
    const tick = (now) => { frames.push(now); v.requestVideoFrameCallback(tick); };
    v.requestVideoFrameCallback(tick);
    window.log = [];
    session.on('stats', (s) => log.push(s));
  });
  // Let the bandwidth estimate settle, and a second capture start where one is needed.
  const settle = Number(process.env.BENCH_SETTLE ?? 4);
  for (let i = 0; i < settle; i++) {
    await sleep(1000);
    if (!process.env.BENCH_TRACE) continue;
    const v = await agent.evaluate(() => { const v = window.agent.sessions[0].video; return { new: v.latest?.changed, encoded: v.latest?.encoded, quantiser: Math.round(v.latest?.quantiser ?? 0), smaller: v.sharpness.factor, 'second capture': v.helper?.state }; });
    console.log(i + 1, JSON.stringify(v));
  }
  const hostStats = () => agent.evaluate(async () => { const o = {}; (await pc.getStats()).forEach((s) => { if (s.type === 'media-source' && s.kind === 'video') o.src = s; if (s.type === 'outbound-rtp' && s.kind === 'video') o.out = s; if (s.type === 'codec') o.codec = s; }); const f = window.agent.sessions[0].video.feed; o.fresh = f.fresh ?? f.pictures; return o; });
  const mark = async () => ({ t: performance.now(), a: await cpu(A), b: await cpu(B), h: await hostStats() });
  const used = (x, y, k) => Math.round(Object.keys(y[k]).reduce((n, id) => n + y[k][id] - (x[k][id] ?? 0), 0) / ((y.t - x.t) / 1000) * 100);

  await remote.evaluate(() => { frames.length = 0; log.length = 0; });
  const m0 = await mark();
  await sleep(SECONDS * 1000);
  const m1 = await mark();
  const { frames, log } = await remote.evaluate(() => ({ frames, log }));
  const gaps = frames.slice(1).map((t, i) => t - frames[i]);
  const s = (m1.h.out.framesEncoded - m0.h.out.framesEncoded) || 1;

  // From a click to the picture of its effect, timed in B.
  const trials = light ? [] : await remote.evaluate(async () => {
    const v = document.querySelector('video');
    const k = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
    const yellow = () => { k.drawImage(v, v.videoWidth * 0.93, v.videoHeight * 0.3, 2, 2, 0, 0, 1, 1); const d = k.getImageData(0, 0, 1, 1).data; return d[0] > 180 && d[1] > 140; };
    const see = (want, ms) => new Promise((ok) => { const t = performance.now(); const f = () => (yellow() === want ? ok(performance.now()) : performance.now() - t > ms ? ok(null) : v.requestVideoFrameCallback(f)); v.requestVideoFrameCallback(f); });
    const out = [];
    for (let i = 0; i < 25; i++) {
      session.move(0.85, 0.6);
      await see(false, 2000);
      await new Promise((r) => setTimeout(r, 60 + Math.random() * 50));
      const t = performance.now();
      session.button(0, true, 0.85, 0.6);
      const at = await see(true, 2000);
      session.button(0, false, 0.85, 0.6);
      if (at !== null) out.push(at - t);
    }
    return out;
  });
  const row = {
    'fps shown': r1(frames.length / ((m1.t - m0.t) / 1000)), 'fps captured': r1((m1.h.src.frames - m0.h.src.frames) / ((m1.t - m0.t) / 1000)),
    'new pictures/s': r1((m1.h.fresh - m0.h.fresh) / ((m1.t - m0.t) / 1000)), 'fps encoded': r1(s / ((m1.t - m0.t) / 1000)), 'gap p95 ms': pct(gaps, 0.95), 'worst gap ms': pct(gaps, 1),
    'click to picture, median ms': pct(trials, 0.5), 'click to picture, p90 ms': pct(trials, 0.9),
    'encode ms': r1((m1.h.out.totalEncodeTime - m0.h.out.totalEncodeTime) / s * 1000), 'send wait ms': r1((m1.h.out.totalPacketSendDelay - m0.h.out.totalPacketSendDelay) / Math.max(1, m1.h.out.packetsSent - m0.h.out.packetsSent) * 1000),
    'receive ms': r1(log.at(-1)?.receiveMs), 'Mb/s': r1((m1.h.out.bytesSent - m0.h.out.bytesSent) * 8 / (m1.t - m0.t) / 1000), 'size': `${m1.h.out.frameWidth}x${m1.h.out.frameHeight}`,
    'codec': m1.h.codec?.mimeType, 'encoder': m1.h.out.encoderImplementation, 'hardware': m1.h.out.powerEfficientEncoder, 'limited by': m1.h.out.qualityLimitationReason,
    'CPU of A, % of one core': used(m0, m1, 'a'), 'CPU of B, % of one core': used(m0, m1, 'b'),
    ...(linux ? await pointer(remote) : {}),
  };
  if (process.env.BENCH_CPU) for (const id of Object.keys(m1.a)) console.log(`  A ${id}: ${Math.round((m1.a[id] - (m0.a[id] ?? 0)) / ((m1.t - m0.t) / 1000) * 100)}%`);
  console.log(`${process.platform}, ${cpus().length} × ${cpus()[0]?.model.trim()}, ${root}`);
  console.log(process.env.BENCH_JSON ? JSON.stringify(row) : Object.entries(row).map(([k, v]) => `${k.padEnd(30)} ${v}`).join('\n'));
} catch (e) {
  code = 1;
  console.log('FAILED', e);
} finally {
  for (const a of apps) a.process().kill();
  for (const p of procs.reverse()) p.kill();
  await sleep(500);
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
process.exit(code);
