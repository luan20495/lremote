/**
 * Which pairs of routers let two machines connect directly, and whether the viewer names the reason when they do not.
 * Needs what lab.mjs needs. Run: npm run e2e:routers
 */
import assert from 'node:assert/strict';
import { openLab, sleep } from './lab.mjs';

const PAIRS = [['steady', 'steady', 'direct'], ['shifting', 'steady', 'relay'], ['steady', 'shifting', 'relay'], ['shifting', 'shifting', 'relay']];
const only = process.env.E2E_ONLY;
for (const [host, viewer, expected] of PAIRS) {
  if (only && only !== `${host},${viewer}`) continue;
  const lab = await openLab({ routers: [host, viewer] });
  try {
    const { view, until, link } = lab;
    link(1, 2, { delay: 15 });
    await view(`(async () => {
      const host = (await c.devices()).find((d) => d.hosting);
      window.s = new nd.ViewerSession(c, host, { viewerIsMac: false });
      s.on('stats', (x) => (window.last = x));
      await s.start();
    })()`);
    await until('connected', () => view('s.state === "connected" && !!window.last'), 20_000);
    // Until every route was tried.
    await sleep(8000);
    const got = await view('({ network: last.route, reach: last.reach })');
    assert.equal(got.network, expected, `${host} and ${viewer}`);
    assert.deepEqual([got.reach.theirs.udp, got.reach.mine.udp], [host, viewer]);
    console.log(`ok   host behind a ${host} router, viewer behind a ${viewer} one: ${got.network}`);
  } finally {
    await lab.close();
  }
}
process.exit(0);
