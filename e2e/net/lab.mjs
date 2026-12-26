/**
 * A small world for the network tests: a server with a TURN relay, a simulated host and a viewer, each in a network of its
 * own, with delay, loss and bandwidth between every two of them. Linux, root, with gcc, iproute2, coturn and Xvfb.
 * BENCH_ID=<n> lets several run side by side.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { createServer as createTlsServer } from 'node:tls';

const root = join(import.meta.dirname, '../..');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SECRET = 'bench-turn-secret-0123456789';

if (process.argv[1] === import.meta.filename) await (process.argv[2] === 'worker' ? worker(process.argv[3], process.argv[4], ...process.argv.slice(5)) : serverWorker());

async function serverWorker() {
  const { start } = await import('../../apps/server/dist/app.js');
  const { loadConfig } = await import('../../apps/server/dist/config.js');
  spawn('turnserver', ['-n', '--listening-ip=10.9.3.2', '--relay-ip=10.9.3.2', '-p', '3478', '--use-auth-secret', `--static-auth-secret=${SECRET}`, '--realm=nd', '--no-cli', '--no-tls', '--no-dtls', '--allow-loopback-peers', `--pidfile=${process.env.TURN_PID}`, '--log-file=/dev/null'], { stdio: 'ignore' });
  // A second one, STUN only: a router that uses another port for each address called shows only when two of them are asked.
  spawn('turnserver', ['-n', '--stun-only', '--listening-ip=10.9.3.2', '-p', '3479', '--no-cli', '--no-tls', '--no-dtls', `--pidfile=${process.env.TURN_PID}2`, '--log-file=/dev/null'], { stdio: 'ignore' });
  // `edge`: something in front of the server ends the encryption of the web, as Cloudflare does, and writes down what it can read.
  const edge = process.env.LAB_EDGE;
  if (edge) await readingEdge(edge);
  await start({ ...loadConfig({ ...(edge ? { PORT: '8786' } : { PORT: '8787', TLS: 'self' }), TURN_URLS: 'turn:10.9.3.2:3478?transport=udp', STUN_URLS: 'stun:10.9.3.2:3478,stun:10.9.3.2:3479', TURN_SECRET: SECRET }), dataDir: process.env.DATA, ipLimitScale: 100 });
  console.log('READY');
}

/** What a browser sends over a WebSocket is masked (RFC 6455), so it has to be opened before anyone can look for words in it. */
function unmasked(write) {
  let [open, rest] = [false, Buffer.alloc(0)];
  return (d) => {
    if (!open) {
      write(d);
      rest = Buffer.concat([rest, d]);
      const ask = rest.toString('latin1').search(/^upgrade: *websocket/im);
      const end = ask < 0 ? -1 : rest.indexOf('\r\n\r\n', ask);
      if (end < 0) return;
      open = true;
      d = rest.subarray(end + 4);
      rest = Buffer.alloc(0);
    }
    rest = Buffer.concat([rest, d]);
    while (rest.length >= 2) {
      const short = rest[1] & 127;
      const at = short === 126 ? 4 : short === 127 ? 10 : 2;
      if (rest.length < at + 4) return;
      const length = short === 126 ? rest.readUInt16BE(2) : short === 127 ? Number(rest.readBigUInt64BE(2)) : short;
      const mask = rest.subarray(at, at + 4);
      if (rest.length < at + 4 + length) return;
      if (!(rest[1] & 128)) throw new Error('a frame of a client that is not masked');
      if (rest[0] & 64) throw new Error('a compressed frame, which this listener cannot read');
      write(rest.subarray(at + 4, at + 4 + length).map((b, i) => b ^ mask[i % 4]));
      rest = rest.subarray(at + 4 + length);
    }
  };
}

async function readingEdge(file) {
  const { generate } = await import('selfsigned');
  const { private: key, cert } = await generate([{ name: 'commonName', value: 'edge' }], { keyType: 'ec', algorithm: 'sha256' });
  const log = createWriteStream(file);
  createTlsServer({ key, cert }, (c) => {
    const s = connect(8786, '127.0.0.1');
    for (const [from, to] of [[c, s], [s, c]]) {
      const read = from === c ? unmasked((d) => log.write(d)) : (d) => log.write(d);
      from.on('data', read);
      from.on('error', () => to.destroy());
      from.pipe(to);
    }
  }).listen(8787, '10.9.3.2');
}

/** Each app lives in its own network, so Playwright has to run inside that network too. */
async function worker(name, data, ...extra) {
  const { _electron } = await import('playwright-core');
  const { default: electron } = await import('electron');
  const env = { ...process.env, SIM_ANY: '1' };
  for (const k of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']) delete env[k];
  const app = await _electron.launch({
    executablePath: electron, env,
    args: ['--no-sandbox', '--ignore-certificate-errors', join(root, 'tools/simulator'), `--data=${data}`, '--server=https://10.9.3.2:8787', `--motion=${process.env.BENCH_MOTION ?? '1'}`, ...(name === 'viewer' ? ['--viewer'] : []), ...extra.filter(Boolean)],
  });
  const page = await app.firstWindow();
  if (process.env.LAB_DOOR) {
    const { RouterDoor } = await import('../../apps/desktop/dist/door-tools.mjs');
    const door = new RouterDoor({ changed() {}, memory: { read: () => [], write() {} }, anyAddress: true });
    await door.on();
    if (door.state.is !== 'ready') throw new Error(`the router says ${JSON.stringify(door.state)}`);
    await page.exposeFunction('labOpenDoor', (mine) => door.open(mine));
    await page.exposeFunction('labCloseDoor', (inner) => door.close(inner));
  }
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

/**
 * Starts everything and signs the viewer in as window.c. Machines: 1 the host, 2 the viewer, 3 the server with the relay.
 * `packets`, `edge`: files for every packet between the machines, and for what whoever ends the encryption of the web can read.
 * `doors`: which of these routers open ports when asked, and how: 'nat-pmp' or 'upnp', see router.mjs.
 * `routers`: puts the host and the viewer each behind a router of its own, 'steady' or 'shifting', see Reach in route.ts.
 */
export async function openLab({ ipv6 = false, routers = null, doors = [], packets = '', edge = '' } = {}) {
  const tmp = mkdtempSync(join(tmpdir(), 'nd-net-'));
  const id = process.env.BENCH_ID ?? '';
  const NS = ['ndA', 'ndB', 'ndS'].map((n) => n + id);
  const homes = routers ? ['ndC', 'ndD'].map((n) => n + id) : [];
  const pid = `/tmp/nd-turn${id}.pid`;
  const [DA, DB] = [91, 92].map((n) => `:${n + 2 * Number(id)}`);
  const procs = [];
  const sh = (c, a) => execFileSync(c, a, { stdio: 'pipe' });
  const clean = () => {
    for (const p of procs) p.kill('SIGKILL');
    for (const f of [pid, `${pid}2`]) try { sh('pkill', ['-F', f]); } catch {}
    for (const n of [...homes, ...NS]) try { sh('ip', ['netns', 'del', n]); } catch {}
    try { rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
  };
  try {
    sh('gcc', ['-O2', '-o', join(tmp, 'netsim'), join(import.meta.dirname, 'netsim.c')]);
    for (const n of NS) sh('ip', ['netns', 'add', n]);
    const sim = spawn(join(tmp, 'netsim'), NS, { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, ...(packets ? { NETSIM_OUT: packets } : {}) } });
    procs.push(sim);
    await new Promise((r) => sim.stdout.once('data', r));
    const link = (a, b, p) => sim.stdin.write(`${a} ${b} ${p.delay} ${p.jitter ?? 0} ${p.loss ?? 0} ${p.kbit ?? 0} ${p.queue ?? 150} ${Number(p.block ?? 0)}\n`);
    const fast = { delay: 0.25 };
    const v6 = ipv6 && existsSync('/proc/net/if_inet6');
    link(1, 2, v6 ? { ...fast, block: 6 } : fast); link(1, 3, fast); link(2, 3, fast);
    if (v6) for (const [i, ns] of [[1, NS[0]], [2, NS[1]]]) sh('ip', ['netns', 'exec', ns, 'sh', '-c', `ip -6 addr add 2001:db8:9:${i}::2/64 dev sim0 nodad && ip -6 route add default dev sim0`]);

    homes.forEach((home, i) => {
      sh('ip', ['netns', 'add', home]);
      const [inside, outside] = [`192.168.${i + 1}`, NS[i]];
      const masquerade = `iptables -t nat -A POSTROUTING -o sim0 -j MASQUERADE${routers[i] === 'shifting' ? ' --random-fully' : ''}`;
      // Lets in only answers, like every router at home.
      const closed = ['FORWARD', 'INPUT'].map((c) => `iptables -A ${c} -i sim0 -m conntrack --ctstate NEW,INVALID -j DROP`).join(' && ');
      sh('ip', ['netns', 'exec', outside, 'sh', '-c', `ip link add lan0 type veth peer name eth0 netns ${home} && ip addr add ${inside}.1/24 dev lan0 && ip link set lan0 up && sysctl -qw net.ipv4.ip_forward=1 && ${masquerade} && ${closed}`]);
      sh('ip', ['netns', 'exec', home, 'sh', '-c', `ip link set lo up && ip addr add ${inside}.2/24 dev eth0 && ip link set eth0 up && ip route add default via ${inside}.1`]);
    });

    /** What those routers opened and closed. */
    const opened = [];
    await Promise.all(doors.map((kind, i) => kind && new Promise((ok, no) => {
      const p = spawn('ip', ['netns', 'exec', NS[i], process.execPath, join(import.meta.dirname, 'router.mjs'), kind, `192.168.${i + 1}.1`, `10.9.${i + 1}.2`], { stdio: ['ignore', 'pipe', 'inherit'] });
      procs.push(p);
      p.on('exit', (c) => no(new Error(`router.mjs exited with ${c}`)));
      createInterface({ input: p.stdout }).on('line', (l) => (l === 'READY' ? ok() : opened.push(`${i + 1} ${l}`)));
    })));

    for (const d of [DA, DB]) procs.push(spawn('Xvfb', [d, '-screen', '0', '1300x800x24'], { stdio: 'ignore' }));
    await sleep(1200); // Until the displays accept windows.
    const start = (ns, args, env = {}) => new Promise((ok, no) => {
      const p = spawn('ip', ['netns', 'exec', ns, process.execPath, import.meta.filename, ...args], { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, ...env } });
      procs.push(p);
      const wait = new Map();
      let n = 0;
      p.on('exit', (c) => no(new Error(`${args.join(' ')} exited with ${c}`)));
      createInterface({ input: p.stdout }).on('line', (l) => {
        if (l === 'READY') return ok((js) => new Promise((y, x) => { wait.set(++n, [y, x]); p.stdin.write(`${JSON.stringify({ id: n, js })}\n`); }));
        if (l[0] !== '{') return;
        const m = JSON.parse(l);
        wait.get(m.id)?.[m.e ? 1 : 0](m.e ? new Error(m.e) : m.v);
      });
    });
    await start(NS[2], ['server'], { DATA: join(tmp, 'srv'), TURN_PID: pid, ...(edge ? { LAB_EDGE: edge } : {}) });
    const extra = process.env.BENCH_ARG ?? '';
    const host = await start(homes[0] ?? NS[0], ['worker', 'sim', join(tmp, 'sim'), extra], { DISPLAY: DA, ...(doors[0] ? { LAB_DOOR: '1' } : {}) });
    const until = async (what, fn, ms = 15_000) => {
      const t = Date.now();
      while (Date.now() - t < ms) { if (await fn().catch(() => false)) return Date.now() - t; await sleep(40); }
      throw new Error(`Timed out: ${what}`);
    };
    await until('simulator', () => host('window.sim?.client.link === "online"'));
    const view = await start(homes[1] ?? NS[1], ['worker', 'viewer', join(tmp, 'view'), extra], { DISPLAY: DB, ...(doors[1] ? { LAB_DOOR: '1' } : {}) });
    await until('trang xem', () => view('!!window.nd'));
    await view(`(async () => {
      window.c = new nd.LRemoteClient({ store: new nd.IndexedDbStore('v') });
      await c.login({ serverUrl: 'https://10.9.3.2:8787', email: 'sim@lremote.local', password: 'lremote-sim-2026', name: 'Xem', platform: 'web', canHost: false });
      c.connect();
    })()`);
    await until('approved', () => view('c.reloadMe().then((m) => m.device.status === "approved")'));
    const close = async () => {
      for (const p of procs) p.kill('SIGTERM');
      await sleep(800);
      clean();
    };
    return { host, view, link, opened, until, sh, procs, NS, v6, fast, close };
  } catch (e) {
    clean();
    throw e;
  }
}
