/**
 * How long a new window takes to appear through a relay: from the press here to the picture that shows all of it. A session
 * spends most of its time on a still screen, so this and not scrolling is what feels slow. Needs what lab.mjs needs.
 * Run: npm run bench:window. BENCH_ONLY picks steps, SIM_TRIALS=<name/value/...> replaces the WebRTC field trials, BENCH_TIMES the number of presses.
 */
import { openLab, sleep } from './lab.mjs';

process.env.BENCH_MOTION = 'window';
const lab = await openLab();
const { host, view, link, until } = lab;
const only = new RegExp(process.env.BENCH_ONLY ?? '');
const TIMES = Number(process.env.BENCH_TIMES ?? 20);
try {
  await view(`(async () => {
    window.s = new nd.ViewerSession(c, (await c.devices()).find((d) => d.hosting), { viewerIsMac: false });
    window.log = [];
    s.on('stats', (x) => log.push(x));
    const v = document.getElementById('video');
    s.on('stream', (st) => (v.srcObject = st));
    const k = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
    const yellow = () => { k.drawImage(v, v.videoWidth * 0.87, v.videoHeight * 0.87, 2, 2, 0, 0, 1, 1); const d = k.getImageData(0, 0, 1, 1).data; return d[0] > 200 && d[1] > 150 && d[2] < 110; };
    const see = (want) => new Promise((ok) => { const t = performance.now(); const f = () => yellow() === want ? ok(performance.now()) : performance.now() - t > 4000 ? ok(null) : v.requestVideoFrameCallback(f); v.requestVideoFrameCallback(f); });
    window.press = async () => {
      const out = [];
      for (const want of [true, false]) {
        const t = performance.now();
        s.button(0, true, 0.5, 0.02);
        const at = await see(want);
        s.button(0, false, 0.5, 0.02);
        if (want) out.push(at === null ? 4000 : at - t);
        // Long enough for the picture to become sharp and the network to come to rest.
        await new Promise((r) => setTimeout(r, 700));
      }
      return out;
    };
    await s.start();
  })()`);
  await until('connected', () => view('s.state === "connected" && document.getElementById("video").videoWidth > 0'));
  await view(`s.setDisplay('sim-2')`);
  link(1, 2, { delay: 15, block: 1 });
  const set = (p) => link(1, 3, { delay: 10, jitter: 1, queue: 1000, ...p });
  set({ kbit: 50_000 });
  link(2, 3, { delay: 16, jitter: 1, kbit: 50_000 });
  await until('moved to TURN', () => view(`s.state === 'connected' && log.at(-1)?.network === 'relay'`), 45_000);
  const q = (a, p) => Math.round(a[Math.min(a.length - 1, Math.floor(a.length * p))]);
  const rows = [];
  for (const [name, p] of [['50 Mb/s', { kbit: 50_000 }], ['10 Mb/s', { kbit: 10_000 }], ['3 Mb/s', { kbit: 3000 }], ['20 Mb/s, 2 % loss', { kbit: 20_000, loss: 2 }]]) {
    if (!only.test(name)) continue;
    set(p);
    await sleep(6000);
    const out = [];
    const sizes = [];
    for (let i = 0; i < TIMES; i++) {
      await host(`window.o0 = null, sim.agent.sessions[0].pc.getStats().then((r) => { window.o0 = [...r.values()].find((x) => x.type === 'outbound-rtp'); })`);
      out.push(...(await view('press()')));
      sizes.push(await host(`sim.agent.sessions[0].pc.getStats().then((r) => { const o = [...r.values()].find((x) => x.type === 'outbound-rtp'); return (o.bytesSent - o0.bytesSent) / 1000; })`));
    }
    out.sort((a, b) => a - b);
    const last = await view('log.at(-1)');
    rows.push({ network: name, ping: last.rttMs, 'new window, median ms': q(out, 0.5), 'p90': q(out, 0.9), worst: q(out, 1), 'KB for opening and closing': q(sizes.sort((a, b) => a - b), 0.5), size: `${last.width}×${last.height}`, room: last.roomKbps });
  }
  console.table(rows);
} finally {
  await lab.close();
}
process.exit(0);
