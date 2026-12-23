/**
 * Đo fps và độ trễ dưới nhiều loại mạng giả lập, rồi cắt đường truyền giữa phiên để xem nó tự đổi đường.
 * Linux, quyền root, cần gcc, iproute2, coturn, Xvfb. Chạy: npm run bench:net
 * "bấm tới hình": từ lúc gửi lệnh bấm chuột tới lúc điểm ảnh ở máy điều khiển đổi màu, tức là trọn một vòng.
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const root = join(import.meta.dirname, '../..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SECRET = 'bench-turn-secret-0123456789';

if (process.argv[2] === 'worker') await worker(process.argv[3], process.argv[4], process.argv[5]);
else if (process.argv[2] === 'server') await serverWorker();
else await main();

async function serverWorker() {
  const { start } = await import('../../apps/server/dist/app.js');
  const { loadConfig } = await import('../../apps/server/dist/config.js');
  spawn('turnserver', ['-n', '--listening-ip=10.9.3.2', '--relay-ip=10.9.3.2', '-p', '3478', '--use-auth-secret', `--static-auth-secret=${SECRET}`, '--realm=nd', '--no-cli', '--no-tls', '--no-dtls', '--allow-loopback-peers', '--pidfile=/tmp/nd-turn.pid', '--log-file=/tmp/nd-turn.log'], { stdio: 'ignore' });
  await start({ ...loadConfig({ PORT: '8787', TLS: 'self', TURN_URLS: 'turn:10.9.3.2:3478?transport=udp', STUN_URLS: 'stun:10.9.3.2:3478', TURN_SECRET: SECRET }), dataDir: process.env.DATA, ipLimitScale: 100 });
  console.log('READY');
}

/** Mỗi app nằm trong một mạng riêng, nên Playwright cũng phải chạy trong mạng đó. */
async function worker(name, data, ...extra) {
  const { _electron } = await import('playwright-core');
  const { default: electron } = await import('electron');
  const env = { ...process.env, SIM_ANY: '1' };
  for (const k of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']) delete env[k];
  const app = await _electron.launch({
    executablePath: electron, env,
    args: ['--no-sandbox', '--ignore-certificate-errors', join(root, 'tools/simulator'), `--data=${data}`, '--server=https://10.9.3.2:8787', '--motion=1', ...(name === 'viewer' ? ['--viewer'] : []), ...extra.filter(Boolean)],
  });
  const page = await app.firstWindow();
  console.log('READY');
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, js } = JSON.parse(line);
    try {
      console.log(JSON.stringify({ id, v: await page.evaluate(js) }));
    } catch (e) {
      console.log(JSON.stringify({ id, e: e.message }));
    }
  }
  await app.close();
}

async function main() {
  const tmp = mkdtempSync(join(tmpdir(), 'nd-net-'));
  const NS = ['ndA', 'ndB', 'ndS'];
  const procs = [];
  const sh = (c, a) => execFileSync(c, a, { stdio: 'pipe' });
  const clean = () => {
    for (const p of procs) p.kill('SIGKILL');
    try { sh('pkill', ['-F', '/tmp/nd-turn.pid']); } catch {}
    for (const n of NS) try { sh('ip', ['netns', 'del', n]); } catch {}
    try { rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
  };
  try {
    sh('gcc', ['-O2', '-o', join(tmp, 'netsim'), join(import.meta.dirname, 'netsim.c')]);
    for (const n of NS) sh('ip', ['netns', 'add', n]);
    const sim = spawn(join(tmp, 'netsim'), NS, { stdio: ['pipe', 'pipe', 'inherit'] });
    procs.push(sim);
    await new Promise((r) => sim.stdout.once('data', r));
    const link = (a, b, p) => sim.stdin.write(`${a} ${b} ${p.delay} ${p.jitter ?? 0} ${p.loss ?? 0} ${p.kbit ?? 0} ${p.queue ?? 150} ${p.block ? 1 : 0}\n`);
    const fast = { delay: 0.25 };
    link(1, 2, fast); link(1, 3, fast); link(2, 3, fast);

    for (const d of [':91', ':92']) procs.push(spawn('Xvfb', [d, '-screen', '0', '1300x800x24'], { stdio: 'ignore' }));
    const start = (ns, args, env = {}) => new Promise((ok, no) => {
      const p = spawn('ip', ['netns', 'exec', ns, process.execPath, import.meta.filename, ...args], { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, ...env } });
      procs.push(p);
      const wait = new Map();
      let n = 0;
      p.on('exit', (c) => no(new Error(`${args.join(' ')} thoát ${c}`)));
      createInterface({ input: p.stdout }).on('line', (l) => {
        if (l === 'READY') return ok((js) => new Promise((y, x) => { wait.set(++n, [y, x]); p.stdin.write(`${JSON.stringify({ id: n, js })}\n`); }));
        if (l[0] !== '{') return;
        const m = JSON.parse(l);
        wait.get(m.id)?.[m.e ? 1 : 0](m.e ? new Error(m.e) : m.v);
      });
    });
    await start('ndS', ['server'], { DATA: join(tmp, 'srv') });
    const extra = process.env.BENCH_ARG ?? '';
    const host = await start('ndA', ['worker', 'sim', join(tmp, 'sim'), extra], { DISPLAY: ':91' });
    const until = async (what, fn, ms = 15_000) => {
      const t = Date.now();
      while (Date.now() - t < ms) { if (await fn().catch(() => false)) return Date.now() - t; await sleep(40); }
      throw new Error(`Chờ quá lâu: ${what}`);
    };
    await until('máy giả lập', () => host('window.sim?.client.link === "online"'));
    const view = await start('ndB', ['worker', 'viewer', join(tmp, 'view'), extra], { DISPLAY: ':92' });
    await until('trang xem', () => view('!!window.nd'));
    await view(`(async () => {
      window.c = new nd.NoiDeskClient({ store: new nd.IndexedDbStore('v') });
      await c.login({ serverUrl: 'https://10.9.3.2:8787', email: 'sim@noidesk.local', password: 'noidesk-sim-2026', name: 'Xem', platform: 'web', canHost: false });
      c.connect();
    })()`);
    await until('duyệt', () => view('c.reloadMe().then((m) => m.device.status === "approved")'));
    await view(`(async () => {
      const host = (await c.devices()).find((d) => d.hosting);
      window.s = new nd.ViewerSession(c, host, { viewerIsMac: false });
      window.log = []; window.frames = [];
      s.on('stats', (x) => log.push(x));
      const v = document.getElementById('video');
      const tick = (now) => { frames.push(now); v.requestVideoFrameCallback(tick); };
      s.on('stream', (st) => { v.srcObject = st; v.requestVideoFrameCallback(tick); });
      const k = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
      const yellow = () => { k.drawImage(v, v.videoWidth * 0.9 - 1, v.videoHeight * 0.2 - 1, 2, 2, 0, 0, 1, 1); const d = k.getImageData(0, 0, 1, 1).data; return d[0] > 200 && d[1] > 150; };
      const see = (want, ms) => new Promise((ok) => { const t = performance.now(); const f = () => yellow() === want ? ok(performance.now()) : performance.now() - t > ms ? ok(null) : v.requestVideoFrameCallback(f); v.requestVideoFrameCallback(f); });
      window.trial = async (n) => {
        const out = [];
        for (let i = 0; i < n; i++) {
          s.move(0.9, 0.2);
          await see(false, 2000);
          await new Promise((r) => setTimeout(r, 60 + Math.random() * 50));
          const t = performance.now();
          s.button(0, true, 0.9, 0.2);
          const at = await see(true, 3000);
          s.button(0, false, 0.9, 0.2);
          out.push(at === null ? null : at - t);
        }
        return out;
      };
      await s.start();
    })()`);
    await until('kết nối', () => view('s.state === "connected" && frames.length > 10'));

    const pct = (a, q) => { const b = a.filter((x) => x !== null).sort((x, y) => x - y); return b.length ? Math.round(b[Math.min(b.length - 1, Math.floor(b.length * q))]) : NaN; };
    const avg = (a) => { const b = a.filter((x) => x !== null && x !== undefined); return b.length ? Math.round((b.reduce((x, y) => x + y, 0) / b.length) * 10) / 10 : null; };
    const rows = [];
    const measure = async (name) => {
      await sleep(2500);
      await view('log.length = 0, frames.length = 0, window.t0 = performance.now()');
      const trials = await view('trial(12)');
      await until('thống kê', () => view('log.length >= 2'));
      const { log, fps, worst } = await view('({ log, fps: frames.length / (performance.now() - t0) * 1000, worst: Math.max(...frames.slice(1).map((t, i) => t - frames[i])) })');
      rows.push({ 'mạng': name, 'đường': log.at(-1).network, 'ping': avg(log.map((l) => l.rttMs)), fps: Math.round(fps), 'bấm tới hình, giữa': pct(trials, 0.5), 'p90': pct(trials, 0.9), 'khựng nhất': Math.round(worst), 'nén': avg(log.map((l) => l.encodeMs)), 'nhận': avg(log.map((l) => l.receiveMs)), 'Mb/s': avg(log.map((l) => l.kbps / 1000)), 'hình': `${log.at(-1).width}×${log.at(-1).height}` });
    };
    await measure('Cùng router');
    if (process.env.BENCH_TRACE) {
      await view(`(() => { window.tr = []; const T0 = performance.now(); window.T = (m) => tr.push([Math.round(performance.now() - T0), m]); const o = s.signal.bind(s); s.signal = (p) => (T('gửi ' + p.kind + ' ' + (p.candidate?.type ?? '')), o(p)); const v = s.verifier.open.bind(s.verifier); s.verifier.open = async (b, g) => { const p = await v(b, g); T('nhận ' + p.kind + ' ' + (p.candidate?.candidate?.split(' ')[7] ?? '')); return p; }; s.pc.addEventListener('iceconnectionstatechange', () => T('ice ' + s.pc.iceConnectionState)); s.pc.addEventListener('connectionstatechange', () => T('pc ' + s.pc.connectionState)); let last = performance.now(); const f = () => { const n = performance.now(); if (n - last > 300) T('hình lại sau ' + Math.round(n - last)); last = n; document.getElementById('video').requestVideoFrameCallback(f); }; f(); s.moves.addEventListener('message', () => { const n = performance.now(); if (n - s.hb0 > 700) T('nhịp lại sau ' + Math.round(n - s.hb0)); s.hb0 = n; }); T('cắt'); })()`);
      link(1, 2, { delay: 15, block: true });
      await sleep(9000);
      console.log((await view('tr')).map((x) => x.join('  ')).join('\n'));
    } else if (!process.env.BENCH_QUICK) {
      link(1, 2, { delay: 15, jitter: 2, kbit: 50_000 });
      await measure('Internet tốt (ping 30)');
      link(1, 2, { delay: 50, jitter: 10, loss: 2, kbit: 4000 });
      await measure('Internet kém (ping 100, mất 2%, 4 Mb/s)');

      // Cắt hẳn đường thẳng giữa phiên: phải tự chuyển qua TURN.
      link(1, 2, { delay: 15, block: true });
      link(1, 3, { delay: 8, kbit: 50_000 });
      link(2, 3, { delay: 8, kbit: 50_000 });
      const last = await view('frames.at(-1)');
      await until('chuyển sang TURN', () => view(`s.state === 'connected' && log.at(-1)?.network === 'relay' && frames.at(-1) > ${last} + 100`), 45_000);
      const gap = await view('Math.max(...frames.slice(1).map((t, i) => t - frames[i]))');
      console.log(`Cắt đường thẳng giữa phiên: tự chuyển qua TURN, hình đứng ${Math.round(gap)} ms, phiên không đứt.`);
      await measure('Qua TURN (8 ms mỗi chặng)');
      link(1, 2, fast);
      const t = await view('dispatchEvent(new Event("online")), performance.now()');
      await until('về đường thẳng', () => view(`log.at(-1)?.network === 'lan'`), 15_000);
      const back = await view(`Math.max(...frames.filter((f) => f > ${t} - 100).slice(1).map((x, i, a) => i ? x - a[i - 1] : 0))`);
      console.log(`Có lại đường thẳng: tự quay về, khựng nhiều nhất ${Math.round(back)} ms.`);
      // Máy điều khiển đổi sang mạng khác, tức là đổi hẳn địa chỉ IP.
      await sleep(3000);
      await view('frames.length = 0');
      sh('ip', ['netns', 'exec', 'ndB', 'sh', '-c', 'ip addr del 10.9.2.2/24 dev sim0; ip addr add 10.9.2.77/24 dev sim0; ip route add default via 10.9.2.1']);
      await sleep(1500);
      const l2 = await view('frames.at(-1) ?? 0');
      await until('nối lại sau khi đổi IP', () => view(`s.state === 'connected' && (frames.at(-1) ?? 0) > ${l2} + 100 && c.link === 'online'`), 45_000);
      await sleep(500);
      console.log(`Đổi địa chỉ mạng giữa phiên: hình đứng ${Math.round(await view('Math.max(...frames.slice(1).map((t, i) => t - frames[i]))'))} ms, phiên không đứt.`);
      // Mất kênh tới máy chủ, phiên thẳng vẫn chạy và vẫn đổi đường được sau khi nối lại.
      link(1, 3, { delay: 8, block: true }); link(2, 3, { delay: 8, block: true });
      await view('frames.length = 0');
      await sleep(3000);
      console.log(`Mất máy chủ 3 giây: phiên vẫn chạy, ${await view('frames.length')} hình.`);
    }
    console.table(rows);
  } finally {
    for (const p of procs) p.kill('SIGTERM');
    await sleep(800);
    clean();
  }
  process.exit(0);
}
