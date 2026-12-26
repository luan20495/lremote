/**
 * End-to-end test through the simulator: real server, real WebRTC, real encryption; only the screen is a canvas.
 * Run: npm run e2e:sim   (uses xvfb by itself on Linux without a display)
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron } from 'playwright-core';
import electronPath from 'electron';
import { start } from '../apps/server/dist/app.js';
import { loadConfig } from '../apps/server/dist/config.js';

const root = join(import.meta.dirname, '..');
const tmp = mkdtempSync(join(tmpdir(), 'lremote-e2e-'));
const sandbox = process.getuid?.() === 0 ? ['--no-sandbox'] : [];
let xvfb;
if (process.platform === 'linux' && !process.env.DISPLAY) {
  xvfb = spawn('Xvfb', [':97', '-screen', '0', '1280x800x24'], { stdio: 'ignore' });
  process.env.DISPLAY = ':97';
  await new Promise((r) => setTimeout(r, 800));
}
const turn = process.env.E2E_TURN_URLS ? { TURN_URLS: process.env.E2E_TURN_URLS, TURN_SECRET: process.env.E2E_TURN_SECRET } : {};
const server = await start({ ...loadConfig({ PORT: '0', ...turn }), dataDir: ':memory:', ipLimitScale: 100 });
const apps = [];
const launch = async (name, extra) => {
  const app = await _electron.launch({ executablePath: electronPath, args: [...sandbox, join(root, 'tools/simulator'), `--data=${join(tmp, name)}`, `--server=${server.url}`, ...extra] });
  apps.push(app);
  const page = await app.firstWindow();
  if (process.env.E2E_LOG) page.on('console', (m) => console.log(`[${name}]`, m.text()));
  return page;
};
const until = async (what, fn, ms = 20_000) => {
  const t = Date.now();
  let last;
  while (Date.now() - t < ms) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out: ${what}${last ? ` (${last.message})` : ''}`);
};
let failed = 0;
const step = async (name, fn) => {
  const t = Date.now();
  try {
    const note = await fn();
    console.log(`ok   ${name}${note ? `: ${note}` : ''} (${Date.now() - t} ms)`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n     ${e.stack}`);
  }
};

try {
  const sim = await launch('sim', []);
  await until('simulator ready', () => sim.evaluate(() => window.sim?.client.link === 'online'));
  const viewer = await launch('viewer', ['--viewer']);
  await until('viewer', () => viewer.evaluate(() => !!window.nd));
  const simState = () => sim.evaluate(() => window.sim.state());

  await step('a new device signs in and is approved', async () => {
    // E2E_NO_WS=1: the viewer's WebSocket always fails, like Safari with a self-signed certificate.
    await viewer.evaluate(async ([serverUrl, noWs]) => {
      class Broken extends WebSocket {
        constructor() {
          super('ws://127.0.0.1:9/');
        }
      }
      const c = (window.c = new nd.LRemoteClient({ store: new nd.IndexedDbStore('viewer'), ...(noWs ? { WebSocket: Broken } : {}) }));
      await c.login({ serverUrl, email: 'sim@lremote.local', password: 'lremote-sim-2026', name: 'Test web', platform: 'web', canHost: false });
      c.connect();
    }, [server.url, process.env.E2E_NO_WS === '1']);
    await until('approved', () => viewer.evaluate(async () => (await c.reloadMe()).device.status === 'approved'));
  });

  const open = (rtc = {}) => viewer.evaluate(async (rtc) => {
    const host = (await c.devices()).find((d) => d.hosting);
    const s = (window.s = new nd.ViewerSession(c, host, { viewerIsMac: false, rtc }));
    window.states = [];
    s.on('state', (e) => states.push(e));
    s.on('stats', (e) => (window.stats = e));
    s.on('clipboard', (t) => (window.clip = t));
    const video = document.getElementById('video');
    s.on('stream', (st) => { video.srcObject = st; });
    window.detach?.();
    window.detach = nd.attachKeyboardMouse(document.getElementById('surface'), video, s);
    await s.start();
  }, rtc);
  const pixel = () => viewer.evaluate(() => {
    const v = document.getElementById('video');
    if (!v.videoWidth) return null;
    const k = new OffscreenCanvas(v.videoWidth, v.videoHeight).getContext('2d');
    k.drawImage(v, 0, 0);
    return { w: v.videoWidth, h: v.videoHeight, rgb: [...k.getImageData(v.videoWidth - 20, v.videoHeight - 20, 1, 1).data.slice(0, 3)] };
  });
  const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 30);

  await step('connects and shows display 1', async () => {
    await open();
    const p = await until('blue picture', async () => {
      const p = await pixel();
      return p && near(p.rgb, [0x1d, 0x4e, 0xd8]) && p;
    });
    await until('info', () => viewer.evaluate(() => s.info?.displays.length === 2));
    return `${p.w}×${p.h}`;
  });

  await step('mouse: move, click, drag, scroll', async () => {
    const box = await viewer.evaluate(() => {
      const v = document.getElementById('video');
      const r = v.getBoundingClientRect();
      const k = Math.min(r.width / v.videoWidth, r.height / v.videoHeight);
      return { x: r.x + (r.width - v.videoWidth * k) / 2, y: r.y + (r.height - v.videoHeight * k) / 2, w: v.videoWidth * k, h: v.videoHeight * k };
    });
    const at = (x, y) => [box.x + box.w * x, box.y + box.h * y];
    await viewer.mouse.click(...at(0.25, 0.75));
    const st = await until('click', async () => { const v = await simState(); return v.clicks === 1 && v; });
    assert.ok(Math.abs(st.cursor.x - 0.25) < 0.01 && Math.abs(st.cursor.y - 0.75) < 0.01, JSON.stringify(st.cursor));
    await viewer.mouse.move(...at(0.3, 0.3));
    await viewer.mouse.down();
    await viewer.mouse.move(...at(0.8, 0.6), { steps: 8 });
    await until('drag', async () => { const v = await simState(); return v.buttons.includes(0) && Math.abs(v.cursor.x - 0.8) < 0.01 && v; });
    await viewer.mouse.up();
    await until('drop', async () => (await simState()).buttons.length === 0);
    await viewer.mouse.wheel(0, 240);
    // One step of a wheel, which counts the same however many pixels this browser makes of it.
    await until('scroll', async () => (await simState()).scroll === 100);
  });

  await step('keyboard and Vietnamese text', async () => {
    await viewer.keyboard.type('xin chao');
    await viewer.keyboard.press('Shift+KeyA');
    await viewer.evaluate(() => s.text(' tiếng Việt 👋'));
    await until('text', async () => (await simState()).text === 'xin chaoA tiếng Việt 👋');
  });

  await step('losing focus releases every key', async () => {
    await viewer.keyboard.down('Shift');
    await until('held', async () => (await simState()).keys.includes('ShiftLeft'));
    await viewer.evaluate(() => document.getElementById('surface').blur());
    await until('released', async () => (await simState()).keys.length === 0);
    await viewer.keyboard.up('Shift');
  });

  await step('clipboard both ways', async () => {
    await viewer.evaluate(() => s.sendClipboard('từ web'));
    await until('reaches the machine', async () => (await simState()).clip === 'từ web');
    await sim.evaluate(() => sim.agent.pushClipboard('từ máy'));
    await until('back to the web', () => viewer.evaluate(() => window.clip === 'từ máy'));
  });

  await step('switch display', async () => {
    await viewer.evaluate(() => s.setDisplay('sim-2'));
    await until('green picture', async () => { const p = await pixel(); return p && near(p.rgb, [0x15, 0x80, 0x3d]); });
    await until('info', () => viewer.evaluate(() => s.info.active === 'sim-2'));
  });

  await step('link statistics', async () => {
    const st = await until('stats', () => viewer.evaluate(() => window.stats?.fps > 5 && window.stats?.kbps != null && window.stats));
    return JSON.stringify(st);
  });

  if (turn.TURN_URLS) {
    await step('everything through TURN', async () => {
      await viewer.evaluate(() => s.end());
      await until('simulator free', async () => !(await simState()).controlled);
      await open({ iceTransportPolicy: 'relay' });
      await until('connected through the relay', () => viewer.evaluate(() => s.state === 'connected' && window.stats?.route === 'relay'));
      await until('picture', pixel);
    });
  }

  let second;
  await step('a second device comes in beside the first, on a screen that stands still', async () => {
    await viewer.evaluate(() => s.setDisplay('sim-1'));
    await until('display 1 again', () => viewer.evaluate(() => s.info.active === 'sim-1'));
    const captures = await sim.evaluate(() => {
      const own = HTMLCanvasElement.prototype.captureStream;
      window.captures = 0;
      HTMLCanvasElement.prototype.captureStream = function (...a) { window.captures++; return own.apply(this, a); };
      sim.freeze(true);
      return sim.agent.sessions.length;
    });
    assert.equal(captures, 1);
    second = await launch('viewer2', ['--viewer']);
    await until('second viewer', () => second.evaluate(() => !!window.nd));
    await second.evaluate(async (serverUrl) => {
      const c = (window.c = new nd.LRemoteClient({ store: new nd.IndexedDbStore('viewer') }));
      await c.login({ serverUrl, email: 'sim@lremote.local', password: 'lremote-sim-2026', name: 'Phone', platform: 'web', canHost: false });
      c.connect();
    }, server.url);
    await until('approved', () => second.evaluate(async () => (await c.reloadMe()).device.status === 'approved'));
    const t = Date.now();
    await second.evaluate(async () => {
      const s = (window.s = new nd.ViewerSession(c, (await c.devices()).find((d) => d.hosting), { viewerIsMac: false }));
      s.on('state', (e) => { if (e.state === 'ended') window.ended = e.reason; });
      s.on('clipboard', (t) => (window.clip = t));
      s.on('stream', (st) => { document.getElementById('video').srcObject = st; });
      await s.start();
    });
    await until('a picture', () => second.evaluate(() => document.getElementById('video').videoWidth > 0));
    await sim.evaluate(() => sim.freeze(false));
    assert.equal((await simState()).controlled, 'Test web + Phone');
    assert.equal(await viewer.evaluate(() => s.state), 'connected');
    assert.equal(await sim.evaluate(() => window.captures), 0, 'one capture serves both');
    return `picture after ${Date.now() - t} ms`;
  });

  await step('two devices: keys, clipboard and leaving stay apart', async () => {
    await viewer.evaluate(() => s.key('ShiftLeft', true));
    await second.evaluate(() => { s.key('ControlLeft', true); s.key('KeyC', true); });
    await until('both hold keys', async () => (await simState()).keys.sort().join() === 'ControlLeft,KeyC,ShiftLeft');
    await second.evaluate(() => s.sendClipboard('from the phone'));
    await until('clipboard of the machine and of the other device', async () => (await simState()).clip === 'from the phone' && await viewer.evaluate(() => window.clip === 'from the phone'));
    assert.equal(await second.evaluate(() => window.clip), undefined, 'not back to where it came from');
    await sim.evaluate(() => sim.agent.pushClipboard('copied here'));
    await until('both hear of a copy', async () => (await Promise.all([viewer, second].map((v) => v.evaluate(() => window.clip === 'copied here')))).every(Boolean));
    await second.evaluate(() => s.end());
    await until('only the first is left', async () => (await simState()).controlled === 'Test web');
    assert.deepEqual((await simState()).keys, ['ShiftLeft'], 'only what the second one held goes up');
    await viewer.evaluate(() => s.key('ShiftLeft', false));
    await until('all up', async () => (await simState()).keys.length === 0);
    assert.equal(await viewer.evaluate(() => s.state), 'connected');
  });

  await step('the relay limits hold for all sessions together', async () => {
    const shares = await sim.evaluate(() => {
      const { agent } = sim;
      const v = agent.sessions[0].video;
      const real = agent.sessions;
      const other = { relayWeight: 1, setRelayShare(share) { this.share = share; } };
      const was = v.plan;
      v.plan = { ...was, relayed: true, bitrate: 8e6 };
      agent.relay.left = 900e9;
      agent.sessions = [real[0], other];
      agent.shareRelay();
      const both = [v.limit, other.share];
      other.relayWeight = 1 / 8;
      agent.shareRelay();
      const resting = [Math.round(v.limit), other.share];
      agent.relay.left = 100e9;
      other.relayWeight = 1;
      agent.shareRelay();
      const low = v.limit;
      agent.sessions = real;
      v.plan = was;
      agent.relay.left = Infinity;
      agent.shareRelay();
      return { both, resting, low };
    });
    assert.deepEqual(shares, { both: [4e6, 0.5], resting: [7111111, 1 / 9], low: 1.75e6 });
  });

  await step('a file larger than what is left of the month does not start', async () => {
    const send = async (size, left) => {
      await sim.evaluate((left) => {
        const { agent } = sim;
        const v = agent.sessions[0].video;
        Object.defineProperty(v, 'relayed', { value: true, configurable: true });
        agent.relay.left = left;
      }, left);
      await viewer.evaluate((size) => { s.files.clear(); s.files.send({ name: 'a.bin', size, read: async (at, n) => new Uint8Array(n) }); }, size);
      const state = await until('an answer', () => viewer.evaluate(() => { const t = s.files.transfers.at(-1); return ['done', 'failed'].includes(t.state) && `${t.state} ${t.why ?? ''}`.trim(); }));
      await sim.evaluate(() => { delete sim.agent.sessions[0].video.relayed; sim.agent.relay.left = Infinity; });
      return state;
    };
    assert.equal(await send(200_000, 100_000), 'failed relay-limit');
    assert.equal(await send(200_000, 1e9), 'done');
  });

  await step('a full host says so, the same device takes its place back', async () => {
    const again = () => viewer.evaluate(async () => {
      const host = (await c.devices()).find((d) => d.hosting);
      const s2 = new nd.ViewerSession(c, host, { viewerIsMac: false });
      const done = new Promise((ok) => s2.on('state', (e) => ['ended', 'connected'].includes(e.state) && ok(e.reason ?? e.state)));
      await s2.start();
      const r = await done;
      if (r === 'connected') window.s = s2;
      return r;
    });
    await sim.evaluate(() => {
      const [mine] = (sim.real = sim.agent.sessions);
      mine.realPeer = mine.peerId;
      mine.peerId = 'someone-else';
      sim.agent.sessions = Array(8).fill(mine);
    });
    assert.equal(await again(), 'busy');
    await sim.evaluate(() => {
      sim.agent.sessions = sim.real;
      sim.real[0].peerId = sim.real[0].realPeer;
    });
    await viewer.evaluate(() => { window.first = null; s.on('state', (e) => { if (e.state === 'ended') window.first = e.reason; }); });
    assert.equal(await again(), 'connected');
    assert.equal(await until('the first one is told', () => viewer.evaluate(() => window.first)), 'replaced');
    await viewer.evaluate(() => s.on('state', (e) => states.push(e)));
  });

  await step('who is there: asked anew after a session that was ended, not after one that broke off; a page cannot speak for the system', async () => {
    const enter = (answer) => viewer.evaluate(async (answer) => {
      const host = (await c.devices()).find((d) => d.hosting);
      const s2 = new nd.ViewerSession(c, host, { viewerIsMac: false, ...(answer === null ? {} : { whoIsThere: async (x) => { if (answer.password) await c.confirmSession(x.id, answer.password); return answer.by && { by: answer.by }; } }) });
      s2.on('stream', (st) => { document.getElementById('video').srcObject = st; });
      const done = new Promise((ok) => s2.on('state', (e) => ['ended', 'connected'].includes(e.state) && ok(e.reason ?? e.state)));
      await s2.start();
      const r = await done;
      if (r === 'connected') window.s = s2;
      return r;
    }, answer);
    await sim.evaluate(() => sim.askWho(true));
    // The viewer of this test signed in as a browser; for a moment the host takes it for an installed app.
    await sim.evaluate(() => { sim.realDevices = sim.client.devices; sim.client.devices = async () => (await sim.realDevices.call(sim.client)).map((d) => (d.platform === 'web' ? { ...d, platform: 'windows' } : d)); });
    assert.equal(await enter(null), 'connected', 'it takes the place of its own running session');
    await viewer.evaluate(() => s.end());
    await until('free', async () => !(await simState()).controlled);
    assert.equal(await enter(null), 'connected', 'an app from before, on a device that has never answered');
    await sim.evaluate(() => { sim.client.devices = sim.realDevices; });
    await viewer.evaluate(() => s.end());
    await until('free again', async () => !(await simState()).controlled);
    assert.equal(await enter(null), 'who-unknown', 'a page only has to be loaded again');
    assert.equal(await enter({ by: 'system' }), 'who-refused');
    assert.equal(await enter({}), 'viewer-ended', 'the person does not want to');
    assert.equal(await enter(null), 'who-unknown', 'an older app does not get around it later');
    assert.equal(await sim.evaluate(() => sim.agent.sessions.length), 0);
    assert.equal(await enter({ by: 'password', password: 'lremote-sim-2026' }), 'connected');
    await sim.evaluate(() => sim.askWho(false));
    await viewer.evaluate(() => s.on('state', (e) => states.push(e)));
  });

  await step('who is there: a stop pressed while the link is down brings the question back, a failed try to return does not', async () => {
    const enter = (rtc = {}, wait = 15_000) => viewer.evaluate(async ([rtc, wait]) => {
      const host = (await c.devices()).find((d) => d.hosting);
      let asked = false;
      const s2 = new nd.ViewerSession(c, host, { viewerIsMac: false, rtc, whoIsThere: async (x) => { asked = true; await c.confirmSession(x.id, 'lremote-sim-2026'); return { by: 'password' }; } });
      const done = new Promise((ok) => { s2.on('state', (e) => ['ended', 'connected'].includes(e.state) && ok(e.reason ?? e.state)); setTimeout(() => ok('nothing yet'), wait); });
      await s2.start();
      const how = await done;
      window.s = s2;
      return { how, asked };
    }, [rtc, wait]);
    /** What the host sees when nothing comes through any more. */
    const breakOff = (how) => sim.evaluate(async (how) => {
      const s = sim.agent.sessions[0];
      while (!s.statsTimer) await new Promise((r) => setTimeout(r, 20));
      Object.defineProperty(s, 'lost', { get: () => true });
      if (how === 'stop') sim.agent.stop();
      else s.end(how);
    }, how);
    await sim.evaluate(() => { sim.agent.stop(); sim.askWho(true); });
    await until('free', async () => !(await simState()).controlled);
    assert.deepEqual(await enter(), { how: 'connected', asked: true });
    await breakOff('link-failed');
    assert.deepEqual(await enter({ iceTransportPolicy: 'relay' }, 2000), { how: 'nothing yet', asked: false }, 'a try without a way through');
    assert.deepEqual(await enter(), { how: 'connected', asked: false }, 'and the next one, which takes its place');
    await breakOff('link-failed');
    assert.deepEqual(await enter(), { how: 'connected', asked: false });
    await breakOff('stop');
    assert.deepEqual(await enter(), { how: 'connected', asked: true }, 'somebody at the machine ended it');
    // The other person's own goodbye, while the direct way was down.
    await breakOff('viewer-ended');
    assert.deepEqual(await enter(), { how: 'connected', asked: true });
    // A goodbye that never came through, because the whole network was gone.
    await breakOff('link-failed');
    await until('ended', () => viewer.evaluate(() => s.state === 'ended'));
    await viewer.evaluate(() => s.end());
    assert.deepEqual(await enter(), { how: 'connected', asked: true }, 'the device says that its person had ended it');
    // Stop at this machine after the session is gone already.
    await breakOff('link-failed');
    await sim.evaluate(() => sim.agent.stop());
    assert.deepEqual(await enter(), { how: 'connected', asked: true });
    // A made-up replacement on a link that works.
    await viewer.evaluate(() => { s.client.send({ t: 'session.end', sessionId: s.id, reason: 'replaced' }); s.finish('disconnected'); });
    await until('free', () => sim.evaluate(() => sim.agent.sessions.length === 0));
    assert.deepEqual(await enter(), { how: 'connected', asked: true });
    await sim.evaluate(() => sim.askWho(false));
    await viewer.evaluate(() => { s.on('stream', (st) => { document.getElementById('video').srcObject = st; }); s.on('state', (e) => states.push(e)); });
  });

  await step('the person at the machine presses stop', async () => {
    await sim.evaluate(() => sim.agent.stop());
    await until('ended', () => viewer.evaluate(() => states.at(-1).state === 'ended' && states.at(-1).reason === 'host-stopped'));
    assert.equal((await simState()).controlled, null);
  });

  await step('stopping while the way is still being prepared leaves nothing behind, and a server that does not answer then is no wrong signature', async () => {
    await viewer.evaluate(() => {
      window.made = 0;
      window.Real = RTCPeerConnection;
      window.RTCPeerConnection = class extends Real { constructor(...a) { super(...a); window.made++; } };
      window.ice = c.ice;
      c.ice = () => new Promise((ok) => (window.goOn = () => ok(ice.call(c))));
    });
    await open();
    await until('asked', () => viewer.evaluate(() => !!window.goOn));
    await viewer.evaluate(() => { s.end(); goOn(); });
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(await viewer.evaluate(() => made), 0);
    await viewer.evaluate(() => (c.ice = () => Promise.reject(new Error('offline'))));
    await open();
    const end = await until('ended', () => viewer.evaluate(() => states.find((x) => x.state === 'ended')));
    assert.equal(end.reason, 'disconnected');
    await viewer.evaluate(() => { c.ice = ice; window.RTCPeerConnection = Real; });
    await until('free again', async () => !(await simState()).controlled);
    await open();
    await until('picture', () => viewer.evaluate(() => s.state === 'connected'));
  });

  await step('ending after the server link dropped: the other side still knows at once', async () => {
    await open();
    await until('connected', () => viewer.evaluate(() => s.state === 'connected' && s.info));
    await viewer.evaluate(() => { c.disconnect(); });
    await new Promise((r) => setTimeout(r, 500));
    assert.equal((await simState()).controlled, 'Test web', 'losing the server link must not end the session');
    await viewer.evaluate(() => { s.end(); c.connect(); });
    await until('simulator ended', async () => (await simState()).controlled === null, 3000);
    await until('reconnected', () => viewer.evaluate(() => c.link === 'online'));
  });

  await step('revoking mid-session ends it and signs out', async () => {
    await open();
    await until('connected', () => viewer.evaluate(() => s.state === 'connected'));
    await sim.evaluate(async () => {
      const d = (await sim.client.devices()).find((x) => x.platform === 'web' && x.status === 'approved');
      await sim.client.revoke(d.id, sim.password);
    });
    await until('simulator ended', async () => (await simState()).controlled === null, 5000);
    await until('key erased', () => viewer.evaluate(() => c.identity === null), 5000);
  });
} finally {
  await Promise.allSettled(apps.map((a) => a.close()));
  await server.close();
  xvfb?.kill();
  rmSync(tmp, { recursive: true, force: true });
}
console.log(failed ? `\n${failed} steps failed` : '\nAll steps passed');
process.exit(failed ? 1 : 0);
