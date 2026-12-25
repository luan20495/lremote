/**
 * How a session holds up when the network turns weak and strong again, always through TURN. Every picture carries the time
 * it was drawn, so its age on arrival is measured, not estimated. Needs what lab.mjs needs. Run: npm run bench:weak
 * BENCH_ONLY=<pattern> runs only the steps whose name matches, BENCH_TRACE=1 prints every second, and BENCH_HOST=<code> runs
 * in the host's page before the first step, BENCH_FIRST=<code> before the session. BENCH_LINES=720 shows the small display,
 * BENCH_ROUTES=1 prints the candidate pairs at the end. SIM_TRIALS=<name/value/...> replaces the WebRTC field trials.
 */
import { spawn } from 'node:child_process';
import { openLab, sleep } from './lab.mjs';

process.env.SIM_STAMP = '1';
const lab = await openLab();
const { host, view, link, until, procs, NS } = lab;
const only = new RegExp(process.env.BENCH_ONLY ?? '');
const rows = [];
try {
  if (process.env.BENCH_FIRST) await host(process.env.BENCH_FIRST);
  await view(`window.begin = async () => {
    const host = (await c.devices()).find((d) => d.hosting);
    window.s = new nd.ViewerSession(c, host, { viewerIsMac: false });
    window.log = []; window.seen = [];
    const own = s;
    s.on('stats', (x) => log.push({ at: performance.now(), ...x }));
    const v = document.getElementById('video');
    const k = Object.assign(new OffscreenCanvas(16, 1)).getContext('2d', { willReadFrequently: true });
    const tick = () => {
      if (s !== own) return;
      const [w, h] = [v.videoWidth, v.videoHeight];
      // The middle of each square, whatever size the picture has shrunk to.
      const q = 48 * h / window.lines;
      for (let i = 0; i < 16; i++) k.drawImage(v, (i + 0.4) * q, h - q * 0.6, q * 0.2, q * 0.2, i, 0, 1, 1);
      const d = k.getImageData(0, 0, 16, 1).data;
      let t = 0;
      for (let i = 0; i < 16; i++) if (d[i * 4] > 128) t |= 1 << i;
      // A square caught while it changed gives a time in the future.
      const age = ((Date.now() & 0xffff) - t + 0x10000) & 0xffff;
      seen.push([performance.now(), age < 60_000 ? age : null, h]);
      v.requestVideoFrameCallback(tick);
    };
    window.lines ??= 720;
    s.on('stream', (st) => { v.srcObject = st; v.requestVideoFrameCallback(tick); });
    await s.start();
  }; begin()`);
  await until('connected', () => view('s.state === "connected" && seen.length > 10'));
  if (process.env.BENCH_LINES !== '720') await view(`s.setDisplay('sim-2'), window.lines = 1080`);
  const near = { delay: 10, jitter: 1, queue: 1000 };
  const set = (p) => link(1, 3, { ...near, ...p });
  link(1, 2, { delay: 15, block: 1 });
  set({ kbit: 50_000 });
  link(2, 3, { delay: 16, jitter: 1, kbit: 50_000 });
  await until('moved to TURN', () => view(`s.state === 'connected' && log.at(-1)?.network === 'relay'`), 45_000);

  if (process.env.BENCH_HOST) await host(process.env.BENCH_HOST);

  let load = null;
  const upload = (on) => {
    load?.kill('SIGKILL');
    load = null;
    if (on) procs.push((load = spawn('ip', ['netns', 'exec', NS[0], process.execPath, '-e', `for (let i = 0; i < 4; i++) { const s = require('net').connect(9009, '10.9.3.2'); s.on('error', () => {}); const b = Buffer.alloc(65536); const go = () => { while (s.write(b)); s.once('drain', go); }; s.on('connect', go); }`], { stdio: 'ignore' })));
  };
  procs.push(spawn('ip', ['netns', 'exec', NS[2], process.execPath, '-e', `require('net').createServer((s) => { s.resume(); s.on('error', () => {}); }).listen(9009)`], { stdio: 'ignore' }));

  const sending = `sim.agent.sessions[0].pc.getStats().then((r) => {
    const all = [...r.values()], o = all.find((x) => x.type === 'outbound-rtp'), l = window.lastOut ?? o;
    window.lastOut = o;
    const all8 = all.find((x) => x.type === 'transport').bytesSent * 8e-6, wire = all8 - (window.lastWire ?? all8);
    window.lastWire = all8;
    const room = all.find((x) => x.type === 'candidate-pair' && x.nominated && x.availableOutgoingBitrate)?.availableOutgoingBitrate;
    return (room / 1e6).toFixed(1) + (o.qualityLimitationReason === 'none' ? '' : ' ' + o.qualityLimitationReason) + ' q' + Math.round((o.qpSum - l.qpSum) / (o.framesEncoded - l.framesEncoded))
      + ' ' + Math.round(1000 * all.find((x) => x.type === 'remote-inbound-rtp')?.roundTripTime) + 'ms ' + (o.targetBitrate / 1e6).toFixed(1) + '->' + ((o.bytesSent + o.headerBytesSent - l.bytesSent - l.headerBytesSent) * 8e-6).toFixed(1) + '->' + wire.toFixed(1) + 'Mb';
  })`;
  const measure = async (name, ms) => {
    await view('log.length = 0, seen.length = 0, window.t0 = performance.now()');
    const room = [];
    for (const end = Date.now() + ms; Date.now() < end; await sleep(1000 - (Date.now() % 1000 && 10))) {
      if (process.env.BENCH_TRACE) room.push(await host(sending));
    }
    const { log, seen, t0, now } = await view('({ log, seen, t0, now: performance.now() })');
    const age = seen.map((x) => x[1]).filter((x) => x !== null).sort((a, b) => a - b);
    const at = [t0, ...seen.map((x) => x[0]), now];
    const q = (p) => age[Math.min(age.length - 1, Math.floor(age.length * p))];
    const mean = (k) => Math.round((log.reduce((n, l) => n + (l[k] ?? 0), 0) / log.length) * 10) / 10;
    rows.push({ network: name, fps: Math.round((seen.length / (now - t0)) * 1000), 'age, median': q(0.5), 'age, 95 %': q(0.95), 'age, worst': q(1), 'longest freeze': Math.round(Math.max(...at.slice(1).map((t, i) => t - at[i]))), 'over 300 ms old, %': Math.round((age.filter((x) => x > 300).length / age.length) * 100), ping: mean('rttMs'), 'Mb/s': Math.round(mean('kbps') / 100) / 10, lines: seen.at(-1)?.[2], 'full size, %': Math.round((seen.reduce((n, x, i) => n + (x[2] === (process.env.BENCH_LINES === '720' ? 720 : 1080) ? at[i + 2] - at[i + 1] : 0), 0) / (now - t0)) * 100) });
    console.log(Object.values(rows.at(-1)).join(' | '));
    if (process.env.BENCH_TRACE) console.log(`   ${log.map((l) => `${Math.round((l.at - t0) / 1000)}s ${Math.round(l.kbps / 100) / 10}Mb ${l.fps}fps ${l.rttMs}ms ${l.height}`).join('; ')}\n   room in Mb/s, what limits it, quantiser: ${room.join('; ')}`);
  };
  console.log(['network', 'fps', 'age median', '95 %', 'worst', 'freeze', '>300 ms %', 'ping', 'Mb/s', 'lines', 'full size %'].join(' | '));
  const steps = [
    ['strong: 50 Mb/s', async (n) => { set({ kbit: 50_000 }); await sleep(8000); await measure(n, 15_000); }],
    ['drops to 2.5 Mb/s: first 5 s', async (n) => { set({ kbit: 2500 }); await measure(n, 5000); await measure('stays at 2.5 Mb/s', 6000); }],
    ['back to 50 Mb/s: first 6 s', async (n) => { set({ kbit: 50_000 }); await measure(n, 6000); await sleep(4000); await measure('10 s later', 4000); }],
    ['3 % loss', async (n) => { set({ kbit: 50_000, loss: 3 }); await sleep(4000); await measure(n, 7000); set({ kbit: 50_000 }); await sleep(2000); }],
    ['gone for 0.3 s every 2 s', async (n) => {
      let on = true;
      const flap = (async () => { while (on) { set({ kbit: 50_000, block: 1 }); await sleep(300); set({ kbit: 50_000 }); await sleep(1700); } })();
      await measure(n, 8000);
      on = false;
      await flap;
    }],
    ['10 Mb/s shared with an upload', async (n) => { set({ kbit: 10_000 }); upload(true); await sleep(3000); await measure(n, 8000); upload(false); await sleep(1000); }],
    ['between 4 and 8 Mb/s, every 3 s', async (n) => {
      let on = true;
      const waves = (async () => { for (let i = 0; on; i++) { set({ kbit: i % 2 ? 4000 : 8000 }); await sleep(3000); } })();
      await sleep(12_000);
      await measure(n, 60_000);
      on = false;
      await waves;
    }],
    ['9 Mb/s, 1 % loss', async (n) => { set({ kbit: 9000, loss: 1 }); await sleep(15_000); await measure(n, 25_000); }],
    ['50 Mb/s, busy Wi-Fi', async (n) => {
      let on = true;
      const spikes = (async () => { while (on) { set({ kbit: 50_000, jitter: 25 }); await sleep(1500 + Math.random() * 2000); set({ kbit: 50_000, jitter: 25, block: 1 }); await sleep(80); } })();
      await sleep(5000);
      await measure(n, 20_000);
      on = false;
      await spikes;
    }],
    ['3 Mb/s, router with little memory', async (n) => { set({ kbit: 3000, queue: 40 }); await sleep(5000); await measure(n, 7000); }],
    ['starts at 2 Mb/s', async (n) => {
      set({ kbit: 2000 });
      await view('s.end(), window.lines = 720');
      await sleep(1500);
      await view('begin()');
      await until('connected again', () => view('s.state === "connected" && seen.length > 1'), 20_000);
      await measure(n, 7000);
    }],
    ['5 Mb/s after a drop to 1.5', async (n) => { set({ kbit: 1500 }); await sleep(8000); set({ kbit: 5000 }); await measure(n, 40_000); }],
    ['3 Mb/s after a drop to 1.5', async (n) => { set({ kbit: 1500 }); await sleep(8000); set({ kbit: 3000 }); await measure(n, 40_000); }],
    ['1 Mb/s, 2 % loss', async (n) => { set({ kbit: 1000, loss: 2 }); await sleep(6000); await measure(n, 7000); }],
  ];
  for (const [name, run] of steps) if (only.test(name)) await run(name);
  if (process.env.BENCH_ROUTES) await sleep(4000), console.log(await host(`sim.agent.sessions[0].pc.getStats().then((r) => { const v = sim.agent.sessions[0].video, get = (id) => { const c = r.get(id); return c && [c.candidateType, c.address, c.port, c.relayProtocol].join(' '); }; return JSON.stringify([v.plan.bitrate, v.plan.relayed, [...sim.agent.sessions[0].relay.seen], ...[...r.values()].filter((x) => x.type === 'candidate-pair').map((p) => [get(p.localCandidateId), get(p.remoteCandidateId), p.state, p.nominated, p.bytesSent].join(', '))], null, 1); })`));
  console.table(rows);
} finally {
  await lab.close();
}
process.exit(0);
