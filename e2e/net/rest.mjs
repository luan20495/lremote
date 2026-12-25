/**
 * What a session through TURN sends while nobody uses it, and how fast the picture is back. Needs what lab.mjs needs.
 * Run: npm run bench:rest. BENCH_MOTION=still is a page on which one line changes a second; the default scrolls text.
 */
import { openLab, sleep } from './lab.mjs';

process.env.SIM_STAMP = process.env.BENCH_MOTION === 'still' ? '' : '1';
const lab = await openLab();
const { host, view, link, until } = lab;
const rows = [];
try {
  await view(`window.hide = (on) => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => on }); document.dispatchEvent(new Event('visibilitychange')); };
  window.begin = async () => {
    const host = (await c.devices()).find((d) => d.hosting);
    window.s = new nd.ViewerSession(c, host, { viewerIsMac: false });
    window.seen = [];
    const v = document.getElementById('video');
    s.on('stats', (x) => (window.last = x));
    const tick = () => { seen.push(performance.now()); v.requestVideoFrameCallback(tick); };
    s.on('stream', (st) => { v.srcObject = st; v.requestVideoFrameCallback(tick); });
    await s.start();
  }; begin()`);
  await until('connected', () => view('s.state === "connected" && seen.length > 1'));
  await view(`s.setDisplay('sim-2')`);
  link(1, 2, { delay: 15, block: 1 });
  link(1, 3, { delay: 10, jitter: 1, kbit: 50_000 });
  link(2, 3, { delay: 16, jitter: 1, kbit: 50_000 });
  await until('moved to TURN', () => view(`s.state === 'connected' && window.last?.network === 'relay'`), 45_000);
  await sleep(4000);

  const bytes = () => host(`sim.agent.sessions[0].pc.getStats().then((r) => { const t = [...r.values()].find((x) => x.type === 'transport'); return t.bytesSent + t.bytesReceived + 60 * (t.packetsSent + t.packetsReceived); })`);
  const measure = async (name, ms) => {
    const [a, t, n] = [await bytes(), Date.now(), await view('seen.length')];
    await sleep(ms);
    const [b, s, m] = [await bytes(), (Date.now() - t) / 1000, await view('seen.length')];
    rows.push({ phase: name, fps: Math.round(((m - n) / s) * 10) / 10, 'Mb/s': Math.round(((b - a) * 8e-6 / s) * 1000) / 1000, 'GB an hour': Math.round(((b - a) / s) * 3600 / 1e6) / 1000 });
  };
  /** From the first movement of the mouse to the first picture, and to the moment 10 came within 250 ms. */
  const wake = async (name) => {
    const all = [];
    for (let i = 0; i < 5; i++) {
      await view(name === 'hidden' ? 'hide(true)' : 's.usedAt = -1e9, s.keepPace()');
      await sleep(2000);
      all.push(await view(`new Promise((ok) => {
        const t = performance.now();
        seen.length = 0;
        ${name === 'hidden' ? 'hide(false);' : ''}
        s.move(0.5 + Math.random() / 10, 0.5);
        const look = () => {
          const i = seen.findIndex((x, i) => seen[i + 9] - x < 250);
          if (i >= 0 || performance.now() - t > 1500) ok([Math.round(seen[0] - t), i >= 0 ? Math.round(seen[i] - t) : null]);
          else setTimeout(look, 5);
        };
        look();
      })`));
      await sleep(500);
    }
    console.log(`back from ${name}: first picture, full rate in ms: ${all.map((x) => x.join(', ')).join(' | ')}`);
  };
  const only = process.env.BENCH_ONLY;
  if (!only) await measure('in use', 10_000);
  await view('s.restAfter = 100');
  await sleep(6000);
  await measure('resting', 12_000);
  await view('hide(true)');
  await sleep(2000);
  await measure('hidden', 8000);
  await view('s.restAfter = 5000, hide(false)');
  await wake('resting');
  await wake('hidden');
  await view('s.restAfter = null, s.keepPace()');
  await sleep(2000);
  await view('hide(true)');
  await sleep(1000);
  await measure('hidden, never rests', 6000);
  console.table(rows);
} finally {
  await lab.close();
}
process.exit(0);
