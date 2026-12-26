/**
 * Listens in on whole sessions, directly and through a relay, and looks for what a person typed, copied, sent and showed.
 * Two listeners: one has every packet between the machines; the other ends the encryption of the web in front of the server,
 * as Cloudflare does, and reads all requests and messages. Needs what lab.mjs needs. Run: npm run e2e:listen
 * E2E_ONLY=direct|relay runs one of them; with a BENCH_ID for each, both can run at once.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openLab, sleep } from './lab.mjs';
import { stretch } from '../../packages/protocol/dist/index.js';
import { codeAt, stepAt } from '../../apps/server/dist/second.js';

const PASSWORD = 'lremote-sim-2026';
const SECRETS = {
  'the password': PASSWORD,
  'typed text': 'typed-koala-7731',
  'the clipboard': 'copied-wombat-5518',
  'the clipboard, the other way': 'copied-possum-2204',
  'a file': 'inside-numbat-9042',
  'a file, the other way': 'inside-quokka-3365',
  'the name of a file': 'named-dingo-6127',
};
const PLAIN = 'plain-emu-4480';
const TO_SERVER = 'sent-bilby-9176';
const NEXT = 'a-second-potoroo-6603';
/** As it is, in UTF-16, in hex, and in base64 wherever it may begin in it. */
const shapes = (t) => [Buffer.from(t), Buffer.from(t, 'utf16le'), Buffer.from(Buffer.from(t).toString('hex')),
  ...[0, 1, 2].flatMap((n) => ['base64', 'base64url'].map((c) => Buffer.from(Buffer.concat([Buffer.alloc(n), Buffer.from(t)]).toString(c).slice(n ? n + 1 : 0, -4))))];
const holds = (all, t) => shapes(t).some((s) => all.includes(s));

/** Every UDP packet between two machines, without the envelope of the relay. */
function* udp(all) {
  for (let i = 0; i + 8 <= all.length;) {
    const [from, to, length] = [all.readUInt16LE(i), all.readUInt16LE(i + 2), all.readUInt32LE(i + 4)];
    const ip = all.subarray(i + 8, i + 8 + length);
    i += 8 + length;
    if (ip[0] >> 4 !== 4 || ip[9] !== 17) continue;
    const d = ip.subarray((ip[0] & 15) * 4 + 8);
    if (d.includes(PLAIN)) continue;
    const relayed = d[0] >= 0x40 && d[0] < 0x80;
    yield { from, to, relayed, d: relayed ? d.subarray(4, 4 + d.readUInt16BE(2)) : d };
  }
}
/** What begins right after the header of a media packet. It is the same few values as long as the picture is not encrypted. */
function afterHeader(d) {
  let at = 12 + (d[0] & 15) * 4;
  if (d[0] & 16) at += 4 + d.readUInt16BE(at + 2) * 4;
  return d[at];
}

const dir = mkdtempSync(join(tmpdir(), 'nd-listen-'));
try {
  for (const route of ['direct', 'relay']) {
    if (process.env.E2E_ONLY && process.env.E2E_ONLY !== route) continue;
    const [packets, edge] = ['packets', 'edge'].map((n) => join(dir, `${route}-${n}`));
    const lab = await openLab({ packets, edge });
    const { host, view, link, until, sh, NS } = lab;
    /** Made during the session, and shown to nobody but the person. */
    const made = {};
    try {
      if (route === 'relay') link(1, 2, { delay: 15, block: 1 });
      await view(`(async () => {
        const h = (await c.devices()).find((d) => d.hosting);
        window.got = []; window.copied = '';
        window.s = new nd.ViewerSession(c, h, { viewerIsMac: false, takeFile: async (name) => ({ write: async (d) => { got.push(new TextDecoder().decode(d)); }, finish: async () => {}, abort() {} }) });
        s.on('stats', (x) => (window.last = x));
        s.on('clipboard', (t) => (copied = t));
        s.on('stream', (st) => (document.getElementById('video').srcObject = st));
        await s.start();
      })()`);
      await until('connected', () => view('s.state === "connected" && !!window.last && s.files?.ready'), 30_000);
      const file = (text, name) => `(() => { const b = new TextEncoder().encode(${JSON.stringify(text)}.repeat(500)); return { name: ${JSON.stringify(name)}, size: b.length, read: async (at, n) => b.slice(at, at + n) }; })()`;
      await view(`s.text(${JSON.stringify(SECRETS['typed text'])}), s.sendClipboard(${JSON.stringify(SECRETS['the clipboard'])}), void s.files.send(${file(SECRETS['a file'], `${SECRETS['the name of a file']}.txt`)})`);
      await host(`sim.agent.sessions[0].sendClipboard(${JSON.stringify(SECRETS['the clipboard, the other way'])})`);
      await host(`void (sim.agent.bridge.files.pick = async () => [${file(SECRETS['a file, the other way'], 'back.txt')}])`);
      await view('void s.askForFiles()');
      // All of it has to arrive, or not finding it would mean nothing.
      await until('everything typed, copied and sent has arrived', async () => {
        const there = await host('({ ...sim.state(), files: sim.received.map((f) => f.name) })');
        const here = await view('({ copied, got: got.join("") })');
        return there.text.includes(SECRETS['typed text']) && there.clip === SECRETS['the clipboard'] && there.files.some((n) => n.includes(SECRETS['the name of a file']))
          && here.copied === SECRETS['the clipboard, the other way'] && here.got.includes(SECRETS['a file, the other way']);
      }, 20_000);
      await sleep(6000);
      assert.equal(await view('last.route'), route);
      assert.ok(await view('document.getElementById("video").videoWidth > 0'), 'no picture');
      // Everything the account keeps secret crosses the edge once: the second step, its codes, recovery codes, a new password.
      // Three codes from one half minute, so not at its end.
      const left = 30_000 - (Date.now() % 30_000);
      if (left < 15_000) await sleep(left + 200);
      const step = stepAt(Date.now());
      const { secret } = await view(`c.offerSecondStep(${JSON.stringify(PASSWORD)})`);
      const code = (by) => JSON.stringify(codeAt(secret, step + by));
      await view(`c.turnOnSecondStep(${code(-1)})`);
      const codes = await view(`c.renewRecoveryCodes(${JSON.stringify(PASSWORD)}, ${code(0)})`);
      await view(`c.changePassword(${JSON.stringify(PASSWORD)}, ${JSON.stringify(NEXT)}, ${code(1)})`);
      assert.equal(codes.length, 8);
      Object.assign(made, { 'the new password': NEXT, 'the secret of the authenticator app': secret }, Object.fromEntries(codes.map((c, i) => [`recovery code ${i + 1}`, c])));
      made.codes = [codeAt(secret, step), codeAt(secret, step + 1)];
      // The listeners have to be able to hear: these go by unencrypted.
      await view(`c.ws.send(JSON.stringify({ t: 'ping', word: ${JSON.stringify(TO_SERVER)} }))`);
      sh('ip', ['netns', 'exec', NS[0], process.execPath, '-e', `const s = require('dgram').createSocket('udp4'); s.send(${JSON.stringify(PLAIN)}, 9999, '10.9.3.2', () => s.close())`]);
      await sleep(500);
      link(2, 3, { delay: 1 });
      await sleep(500);
    } finally {
      await lab.close();
    }

    const all = readFileSync(packets);
    assert.ok(holds(all, PLAIN), 'the listener on the network hears nothing');
    const count = { media: 0, control: 0, setup: 0, relayed: 0 };
    const first = new Map();
    const [mine, others] = [[], []];
    for (const { from, to, relayed, d } of udp(all)) {
      const b = d[0];
      // RFC 7983: these three, and nothing else, share a port in WebRTC.
      const kind = b < 4 ? 'setup' : b >= 20 && b < 64 ? 'control' : b >= 128 && b < 192 ? 'media' : 'other';
      if (kind === 'other') { others.push([from, to, b]); continue; }
      if (kind !== 'setup' && (from !== 3 && to !== 3) !== (route === 'direct')) mine.push([from, to, kind]);
      if (relayed) count.relayed++;
      count[kind]++;
      // 200 to 207 are reports on the connection (RTCP), not picture.
      if (kind === 'media' && d.length > 100 && (d[1] < 192 || d[1] > 223)) first.set(afterHeader(d), (first.get(afterHeader(d)) ?? 0) + 1);
      // After the handshake, DTLS carries only encrypted records: 23, or 21 for an alarm.
      if (kind === 'control' && b === 23) assert.ok(d.readUInt16BE(1) === 0xfefd, 'an old kind of encryption');
    }
    assert.deepEqual(others, [], 'packets of an unknown kind');
    assert.equal(count.relayed > 100, route === 'relay');
    assert.deepEqual(mine.slice(0, 5), [], `packets of the session outside its ${route} route`);
    assert.ok(count.media > 300 && count.control > 50, JSON.stringify(count));
    const most = Math.max(...first.values()) / [...first.values()].reduce((a, b) => a + b, 0);
    assert.ok(first.size > 150 && most < 0.05, `the picture is not encrypted: ${first.size} first values, one of them in ${Math.round(most * 100)} %`);
    for (const [what, t] of Object.entries(SECRETS)) assert.ok(!holds(all, t), `${what} can be read on the network`);
    console.log(`ok   ${route}, every packet: ${count.media} of picture, ${count.control} of input, clipboard and files, nothing readable`);

    const web = readFileSync(edge);
    assert.ok(web.includes('/auth/proof') && web.includes('sim@lremote.local') && web.includes('sessionId'), 'the listener at the edge hears nothing');
    assert.ok(web.includes(TO_SERVER), 'the listener at the edge does not hear what apps send over the message link');
    // What the app makes of the password would do as well as the password itself.
    const { codes, ...words } = { ...SECRETS, ...made };
    const salts = [...new Set([...web.toString('latin1').matchAll(/"salt":"([\w-]{22})"/g)].map((m) => m[1]))];
    assert.ok(salts.length, 'no salt went by');
    for (const salt of salts) for (const [what, t] of [['the password', PASSWORD], ['the new password', NEXT]]) {
      const hash = await stretch(t, salt);
      for (const form of [hash, Buffer.from(hash, 'base64url'), Buffer.from(hash, 'base64url').toString('hex'), Buffer.from(hash, 'base64url').toString('base64')]) assert.ok(!web.includes(form), `the hash of ${what} can be read where the encryption of the web ends`);
    }
    for (const c of codes) assert.ok(!web.includes(`"${c}"`), 'a code of the authenticator app can be read where the encryption of the web ends');
    for (const [what, t] of Object.entries(words)) assert.ok(!holds(web, t), `${what} can be read where the encryption of the web ends`);
    assert.ok(!/"password"\s*:\s*"/.test(web.toString('latin1')), 'a password field');
    console.log(`ok   ${route}, in front of the server: ${web.length} bytes of requests and messages, without the password, its hash, any code or secret of the account, or anything of the session`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
process.exit(0);
