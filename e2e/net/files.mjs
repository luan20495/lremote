/**
 * What a file costs the picture and the pointer, and how fast it goes. Every picture carries the time it was drawn, and
 * the pointer is moved and looked for on the other side. Needs what lab.mjs needs. Run: npm run bench:files
 */
import { openLab, sleep } from './lab.mjs';

process.env.SIM_STAMP = '1';
const lab = await openLab();
const { host, view, link, until } = lab;
const rows = [];
try {
  await view(`(async () => {
    const h = (await c.devices()).find((d) => d.hosting);
    window.got = 0;
    window.s = new nd.ViewerSession(c, h, { viewerIsMac: false, takeFile: async () => ({ write: async (d) => { got += d.length; }, finish: async () => {}, abort() {} }) });
    window.log = []; window.seen = [];
    s.on('stats', (x) => log.push({ at: performance.now(), ...x }));
    const v = document.getElementById('video');
    const k = Object.assign(new OffscreenCanvas(16, 1)).getContext('2d', { willReadFrequently: true });
    const tick = () => {
      const [w, h] = [v.videoWidth, v.videoHeight];
      const q = 48 * h / window.lines;
      for (let i = 0; i < 16; i++) k.drawImage(v, (i + 0.4) * q, h - q * 0.6, q * 0.2, q * 0.2, i, 0, 1, 1);
      const d = k.getImageData(0, 0, 16, 1).data;
      let t = 0;
      for (let i = 0; i < 16; i++) if (d[i * 4] > 128) t |= 1 << i;
      const age = ((Date.now() & 0xffff) - t + 0x10000) & 0xffff;
      seen.push([performance.now(), age < 60_000 ? age : null]);
      v.requestVideoFrameCallback(tick);
    };
    window.lines = 720;
    s.on('stream', (st) => { v.srcObject = st; v.requestVideoFrameCallback(tick); });
    await s.start();
  })()`);
  await until('connected', () => view('s.state === "connected" && seen.length > 10 && s.files?.ready'));
  await view(`s.setDisplay('sim-2'), window.lines = 1080`);
  // When a click leaves and when it is there, on one clock: both run on this machine.
  await host(`window.clicked = []; { const b = sim.agent.bridge, seat = b.seat; const s = sim.agent.sessions[0].seat, input = s.input; s.input = (e) => { for (const x of e) if (x.t === 'b' && x.d) clicked.push(Date.now()); input(e); }; }`);
  const near = { delay: 10, jitter: 1, queue: 1000 };
  const set = (p) => { link(1, 3, { ...near, ...p }); };
  const measure = async (name, ms) => {
    await view('log.length = 0, seen.length = 0, window.t0 = performance.now(), window.g0 = got');
    await host('clicked.length = 0');
    const sent = [];
    for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) sent.push(await view('s.click(0.5, 0.5), Date.now()'));
    await sleep(300);
    const at = await host('clicked');
    if (process.env.BENCH_TRACE) console.log(await host('JSON.stringify([sim.agent.sessions[0].files.window, sim.agent.sessions[0].files.onTheWay])'));
    const waits = sent.map((t, i) => (at[i] ?? Infinity) - t).sort((a, b) => a - b);
    const { log, seen, now, t0, moved } = await view('({ log, seen, t0, now: performance.now(), moved: got - g0 })');
    const age = seen.map((x) => x[1]).filter((x) => x !== null).sort((a, b) => a - b);
    const q = (l, p) => Math.round(l[Math.min(l.length - 1, Math.floor(l.length * p))]);
    const up = await view('s.files.transfers.filter((t) => t.out).reduce((n, t) => n + t.moved, 0)');
    const files = ((moved + up - (measure.up ?? 0)) * 8) / 1e6 / ((now - t0) / 1000);
    measure.up = up;
    rows.push({ network: name, 'files Mb/s': Math.round(files * 10) / 10, 'picture Mb/s': Math.round(log.reduce((n, l) => n + l.kbps, 0) / log.length / 100) / 10, fps: Math.round((seen.length / (now - t0)) * 1000), 'age, median': q(age, 0.5), 'age, 95 %': q(age, 0.95), 'click, median': q(waits, 0.5), 'click, 95 %': q(waits, 0.95), lines: log.at(-1)?.height });
    console.log(Object.values(rows.at(-1)).join(' | '));
  };
  // The viewer takes only what it asked for.
  const down = async () => (await view('s.wanted.asked()'), host(`sim.agent.sessions[0].files.answer(1), sim.agent.sessions[0].files.send({ name: 'down', size: 4e9, read: async (at, n) => new Uint8Array(n) })`));
  const up = () => view(`s.files.send({ name: 'up', size: 4e9, read: async (at, n) => new Uint8Array(n) })`);
  const stop = async () => {
    await view('for (const t of [...s.files.transfers]) s.files.cancel(t.key)');
    await host('for (const t of [...sim.agent.sessions[0].files.transfers]) sim.agent.sessions[0].files.cancel(t.key)');
    await sleep(1500);
    await view('s.files.clear()');
    measure.up = 0;
  };
  const all = async (name) => {
    await sleep(5000);
    await measure(`${name}, no file`, 8000);
    await down();
    await sleep(3000);
    await measure(`${name}, file to the viewer`, 10_000);
    await stop();
    await up();
    await sleep(3000);
    await measure(`${name}, file to the host`, 10_000);
    await stop();
  };
  await sleep(4000);
  if (!process.env.BENCH_RELAY) await all('one network');
  link(1, 2, { delay: 15, block: 1 });
  set({ kbit: 50_000 });
  link(2, 3, { delay: 16, jitter: 1, kbit: 50_000 });
  await until('moved to TURN', () => view(`s.state === 'connected' && log.at(-1)?.network === 'relay'`), 45_000);
  await all('relay, 50 Mb/s');
  set({ kbit: 6000 });
  await all('relay, 6 Mb/s');
  console.table(rows);
} finally {
  await lab.close();
}
process.exit(0);
