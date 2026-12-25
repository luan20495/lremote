import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateDeviceKey } from '@lremote/protocol';
import { ViewerSession } from '../dist/index.js';

test('a machine that is just coming back to the server is asked again, one that stays away is not waited for', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const key = await generateDeviceKey();
  const host = { id: 'host', publicKey: key.publicKey, name: 'PC' };
  const sent = [];
  let tell;
  const client = {
    identity: { deviceId: 'me', privateKey: key.privateKey }, me: { device: { name: 'Mac' } },
    devices: async () => [host], trusts: async () => true, keep() {}, send: (m) => sent.push(m.t),
    on: (what, fn) => { if (what === 'message') tell = fn; return () => {}; },
  };
  const s = new ViewerSession(client, host, { viewerIsMac: true });
  const states = [];
  s.on('state', (x) => states.push(x.reason ?? x.state));
  await s.start();
  const offline = async () => { tell({ t: 'error', code: 'host_offline', sessionId: s.id }); await new Promise((r) => setImmediate(r)); };
  await offline();
  assert.deepEqual([sent, states], [['session.open', 'signal'], ['waiting']]);
  t.mock.timers.tick(1000);
  for (let i = 0; i < 1000 && sent.length < 4; i++) await new Promise((r) => setImmediate(r));
  assert.deepEqual(sent, ['session.open', 'signal', 'session.open', 'signal']);
  now = 16_000;
  await offline();
  assert.deepEqual(states, ['waiting', 'host_offline']);
});
