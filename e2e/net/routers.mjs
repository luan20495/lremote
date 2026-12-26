/**
 * Which pairs of routers let two machines connect directly, and whether the viewer names the reason when they do not.
 * Needs what lab.mjs needs. Run: npm run e2e:routers
 */
import assert from 'node:assert/strict';
import { openLab, sleep } from './lab.mjs';

/** The last two: how each router opens a port when it is asked, if it does. */
const PAIRS = [
  ['steady', 'steady', 'direct'], ['shifting', 'steady', 'relay'], ['steady', 'shifting', 'relay'], ['shifting', 'shifting', 'relay'],
  ['shifting', 'shifting', 'direct', 'nat-pmp'], ['shifting', 'shifting', 'direct', 'upnp'], ['shifting', 'shifting', 'direct', null, 'nat-pmp'], ['shifting', 'steady', 'direct', null, 'upnp'],
];
const only = process.env.E2E_ONLY;
for (const [host, viewer, expected, ...doors] of PAIRS) {
  if (only && only !== [host, viewer, ...doors].join()) continue;
  const lab = await openLab({ routers: [host, viewer], doors });
  try {
    const { view, until, link } = lab;
    link(1, 2, { delay: 15 });
    await view(`(async () => {
      const host = (await c.devices()).find((d) => d.hosting);
      window.s = new nd.ViewerSession(c, host, { viewerIsMac: false, door: async (mine) => { const d = await window.labOpenDoor?.(mine); return d ? { address: d.address, port: d.port, close: () => window.labCloseDoor(d.inner) } : null; } });
      s.on('stats', (x) => (window.last = x));
      await s.start();
    })()`);
    await until('connected', () => view('s.state === "connected" && !!window.last'), 20_000);
    // Until every route was tried.
    await sleep(8000);
    if (doors.length) await until('direct', () => view('last.route === "direct"'), 10_000);
    const got = await view('({ network: last.route, reach: last.reach })');
    assert.equal(got.network, expected, `${host} and ${viewer}`);
    assert.deepEqual([got.reach.theirs.udp, got.reach.mine.udp], [host, viewer]);
    const { opened } = lab;
    if (!doors.length) assert.deepEqual(opened, []);
    else {
      // One port for this session, and it is given back with it.
      assert.equal(opened.length, 1, opened.join('; '));
      assert.ok(await view('last.fps >= 0 && s.state === "connected"'));
      await view('s.end()');
      await until('port closed', async () => opened.length === 2 && opened[1].includes('close'), 5000);
    }
    console.log(`ok   host behind a ${host} router${doors[0] ? ` that opens a port (${doors[0]})` : ''}, viewer behind a ${viewer} one${doors[1] ? ` that opens a port (${doors[1]})` : ''}: ${got.network}`);
  } finally {
    await lab.close();
  }
}
process.exit(0);
