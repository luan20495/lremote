/** One more controlling device for the end-to-end tests: the core in an empty page, without the app around it. */
import { join } from 'node:path';
import electronPath from 'electron';
import { _electron } from 'playwright-core';

const root = join(import.meta.dirname, '..');

/** `p`: serverUrl, email, password, name, and `data`, a folder of its own. The device then waits for approval. */
export async function launchViewer({ data, env = {}, ...account }) {
  const app = await _electron.launch({
    executablePath: electronPath, env: { ...process.env, HTTPS_PROXY: '', https_proxy: '', HTTP_PROXY: '', http_proxy: '', ...env },
    args: [...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), join(root, 'tools/simulator'), '--viewer', '--ignore-certificate-errors', `--data=${data}`],
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => !!window.nd);
  const id = await page.evaluate(async (p) => {
    window.c = new nd.LRemoteClient({ store: new nd.IndexedDbStore('viewer') });
    await c.login({ ...p, platform: 'web', canHost: false });
    c.connect();
    return c.identity.deviceId;
  }, account);
  return {
    app, page, id,
    key: () => page.evaluate(() => c.identity.publicKey),
    /** Starts to control the first machine that takes it. `rtc`: for the RTCPeerConnection. */
    async open(rtc = {}) {
      await page.waitForFunction(async () => (await c.reloadMe()).device.status === 'approved');
      await page.evaluate(async (rtc) => {
        window.ended = null;
        const s = (window.session = new nd.ViewerSession(c, (await c.devices()).find((d) => d.hosting), { viewerIsMac: false, rtc }));
        s.on('state', (e) => { if (e.state === 'ended') window.ended = e.reason; });
        s.on('stream', (st) => { document.getElementById('video').srcObject = st; });
        await s.start();
      }, rtc);
    },
    connected: () => page.evaluate(() => session.state === 'connected' && !!session.info?.canInput && document.getElementById('video').videoWidth > 0),
    ended: () => page.evaluate(() => window.ended),
    keys: (...list) => page.evaluate((list) => { for (const k of list) session.key(k.replace(/^[+-]/, ''), k[0] === '+'); }, list),
    tap: (...list) => page.evaluate((list) => { for (const c of list) { session.key(c, true); session.key(c, false); } }, list),
    click: (x, y) => page.evaluate(([x, y]) => session.click(x, y), [x, y]),
    move: (x, y) => page.evaluate(([x, y]) => session.move(x, y), [x, y]),
    /** A pixel of its picture, in 0..1. */
    pixel: (x, y) => page.evaluate(([x, y]) => { const v = document.getElementById('video'); const g = new OffscreenCanvas(v.videoWidth, v.videoHeight).getContext('2d'); g.drawImage(v, 0, 0); return [...g.getImageData(Math.floor(x * (v.videoWidth - 1)), Math.floor(y * (v.videoHeight - 1)), 1, 1).data].slice(0, 3); }, [x, y]),
    end: () => page.evaluate(() => session.end()),
  };
}
