/**
 * Measures fps and latency on several simulated networks, then cuts the route mid-session to see it recover.
 * Needs what lab.mjs needs. Run: npm run bench:net
 * "click to picture": from sending a click to the pixel changing colour on the viewer, that is, the full loop.
 */
import { spawnSync } from 'node:child_process';
import { openLab, sleep } from './lab.mjs';

async function main() {
  const lab = await openLab({ ipv6: !!process.env.BENCH_ROUTES });
  const { host, view, link, until, sh, NS, v6, fast } = lab;
  try {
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
    await until('connected', () => view('s.state === "connected" && frames.length > 10'));

    const pct = (a, q) => { const b = a.filter((x) => x !== null).sort((x, y) => x - y); return b.length ? Math.round(b[Math.min(b.length - 1, Math.floor(b.length * q))]) : NaN; };
    const avg = (a) => { const b = a.filter((x) => x !== null && x !== undefined); return b.length ? Math.round((b.reduce((x, y) => x + y, 0) / b.length) * 10) / 10 : null; };
    const rows = [];
    const measure = async (name) => {
      await sleep(2500);
      await view('log.length = 0, frames.length = 0, window.t0 = performance.now()');
      const trials = await view('trial(12)');
      await until('stats', () => view('log.length >= 2'));
      const { log, fps, worst } = await view('({ log, fps: frames.length / (performance.now() - t0) * 1000, worst: Math.max(...frames.slice(1).map((t, i) => t - frames[i])) })');
      rows.push({ 'network': name, 'route': log.at(-1).network, 'ping': avg(log.map((l) => l.rttMs)), fps: Math.round(fps), 'click to picture, median': pct(trials, 0.5), 'p90': pct(trials, 0.9), 'worst freeze': Math.round(worst), 'KB per picture': avg(log.map((l) => (l.fps ? l.kbps / 8 / l.fps : null))), 'latency shown': avg(log.map((l) => l.latencyMs)), 'encode': avg(log.map((l) => l.encodeMs)), 'receive': avg(log.map((l) => l.receiveMs)), 'Mb/s': avg(log.map((l) => l.kbps / 1000)), 'size': `${log.at(-1).width}×${log.at(-1).height}` });
    };
    await measure('Same router');
    if (process.env.BENCH_TRACE) {
      await view(`(() => { window.tr = []; const T0 = performance.now(); window.T = (m) => tr.push([Math.round(performance.now() - T0), m]); const o = s.signal.bind(s); s.signal = (p) => (T('send ' + p.kind + ' ' + (p.candidate?.type ?? '')), o(p)); const v = s.verifier.open.bind(s.verifier); s.verifier.open = async (b, g) => { const p = await v(b, g); T('recv ' + p.kind + ' ' + (p.candidate?.candidate?.split(' ')[7] ?? '')); return p; }; s.pc.addEventListener('iceconnectionstatechange', () => T('ice ' + s.pc.iceConnectionState)); s.pc.addEventListener('connectionstatechange', () => T('pc ' + s.pc.connectionState)); let last = performance.now(); const f = () => { const n = performance.now(); if (n - last > 300) T('picture back after ' + Math.round(n - last)); last = n; document.getElementById('video').requestVideoFrameCallback(f); }; f(); s.moves.addEventListener('message', () => { const n = performance.now(); if (n - s.hb0 > 700) T('beat back after ' + Math.round(n - s.hb0)); s.hb0 = n; }); T('cut'); })()`);
      link(1, 2, { delay: 15, block: true });
      await sleep(9000);
      console.log((await view('tr')).map((x) => x.join('  ')).join('\n'));
    } else if (process.env.BENCH_ROUTES) {
      // Only TURN is left: the host's own count must cover everything that its network card saw, and not by much.
      link(1, 2, { delay: 15, block: 1 });
      await until('moved to TURN', () => view(`s.state === 'connected' && log.at(-1)?.network === 'relay'`), 45_000);
      const card = () => ['rx', 'tx'].reduce((n, d) => n + Number(sh('ip', ['netns', 'exec', NS[0], 'cat', `/sys/class/net/sim0/statistics/${d}_bytes`])), 0);
      const counted = () => host('sim.agent.sessions[0].pc.getStats().then((r) => sim.agent.sessions[0].sendStats(r)).then(() => [...sim.agent.sessions[0].relay.seen.values()].reduce((a, b) => a + b, 0))');
      const [c0, n0] = [await counted(), card()];
      await sleep(8000);
      const [c1, n1] = [await counted(), card()];
      const over = (c1 - c0) / (n1 - n0);
      console.log(`TURN: counted ${((c1 - c0) / 1e6).toFixed(2)} MB, the network card saw ${((n1 - n0) / 1e6).toFixed(2)} MB (${((over - 1) * 100).toFixed(1)} % over)`);
      if (over < 1 || over > 1.15) throw new Error('the count is off');
      // Two machines whose IPv4 routers keep them apart, both with public IPv6: no TURN needed.
      if (!v6) return void console.log('IPv6: skipped, this kernel has none');
      link(1, 2, { delay: 15, block: 4 });
      const t6 = await view('dispatchEvent(new Event("online")), performance.now()');
      await until('direct over IPv6', () => view(`log.at(-1)?.network === 'internet'`), 30_000).catch(async (e) => {
        const seen = '.then((r) => [...r.values()].filter((x) => /candidate/.test(x.type)).map((x) => x.type === "candidate-pair" ? [r.get(x.localCandidateId)?.address, r.get(x.remoteCandidateId)?.address, x.state].join(" ") : [x.type, x.candidateType, x.address, x.url].join(" ")).join("\\n"))';
        console.log('ping:', String(spawnSync('ip', ['netns', 'exec', NS[0], 'ping', '-6', '-c', '2', '-W', '1', '2001:db8:9:2::2']).stdout));
        console.log('viewer:', await view(`s.pc.getStats()${seen}`));
        console.log('host:', await host(`sim.agent.sessions[0].pc.getStats()${seen}`));
        throw e;
      });
      console.log(`IPv6: ${await view(`s.pc.getStats().then((r) => { const t = [...r.values()].find((x) => x.type === 'transport'); const p = r.get(t.selectedCandidatePairId); return r.get(p.localCandidateId).address + ' to ' + r.get(p.remoteCandidateId).address; })`)}, found by itself after ${Math.round(await view(`performance.now() - ${t6}`))} ms`);
    } else if (!process.env.BENCH_QUICK) {
      link(1, 2, { delay: 15, jitter: 2, kbit: 50_000 });
      await measure('Good internet (ping 30)');
      link(1, 2, { delay: 50, jitter: 10, loss: 2, kbit: 4000 });
      await measure('Poor internet (ping 100, 2% loss, 4 Mb/s)');

      // Cut the direct route mid-session: it must move to TURN by itself.
      link(1, 2, { delay: 15, block: true });
      link(1, 3, { delay: 8, kbit: 50_000 });
      link(2, 3, { delay: 8, kbit: 50_000 });
      const last = await view('frames.at(-1)');
      await until('moved to TURN', () => view(`s.state === 'connected' && log.at(-1)?.network === 'relay' && frames.at(-1) > ${last} + 100`), 45_000);
      const gap = await view('Math.max(...frames.slice(1).map((t, i) => t - frames[i]))');
      console.log(`Direct route cut mid-session: moved to TURN, picture frozen for ${Math.round(gap)} ms, session kept.`);
      await measure('Through TURN (8 ms per hop)');
      link(1, 2, fast);
      const t = await view('dispatchEvent(new Event("online")), performance.now()');
      await until('back to direct', () => view(`log.at(-1)?.network === 'lan'`), 15_000);
      const back = await view(`Math.max(...frames.filter((f) => f > ${t} - 100).slice(1).map((x, i, a) => i ? x - a[i - 1] : 0))`);
      console.log(`Direct route restored: moved back, longest freeze ${Math.round(back)} ms.`);
      // The viewer moves to another network, that is, to a different IP address.
      await sleep(3000);
      await view('frames.length = 0');
      sh('ip', ['netns', 'exec', NS[1], 'sh', '-c', 'ip addr del 10.9.2.2/24 dev sim0; ip addr add 10.9.2.77/24 dev sim0; ip route add default via 10.9.2.1']);
      await sleep(1500);
      const l2 = await view('frames.at(-1) ?? 0');
      await until('reconnected after the IP change', () => view(`s.state === 'connected' && (frames.at(-1) ?? 0) > ${l2} + 100 && c.link === 'online'`), 45_000);
      await sleep(500);
      console.log(`Network address changed mid-session: picture frozen for ${Math.round(await view('Math.max(...frames.slice(1).map((t, i) => t - frames[i]))'))} ms, session kept.`);
      // Server link lost: the direct session keeps running and can still change routes after reconnecting.
      link(1, 3, { delay: 8, block: true }); link(2, 3, { delay: 8, block: true });
      await view('frames.length = 0');
      await sleep(3000);
      console.log(`Server gone for 3 seconds: session kept running, ${await view('frames.length')} frames.`);
    }
    console.table(rows);
  } finally {
    await lab.close();
  }
}

await main();
process.exit(0);
