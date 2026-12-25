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
      // waitForFunction would take the promise itself for a yes.
      while (await page.evaluate(async () => (await c.reloadMe()).device.status !== 'approved')) await new Promise((r) => setTimeout(r, 100));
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

/** Versions before 0.1.18 do not ask for the password. */
async function confirm(ui, password, label, done) {
  const box = ui.getByRole('dialog').getByLabel('Mật khẩu của tài khoản');
  await box.or(done).first().waitFor();
  if (!(await box.count())) return;
  await box.fill(password);
  await ui.getByRole('dialog').getByRole('button', { name: label, exact: true }).click();
}
/** Approves the device that waits in the main window: compare, then the account's password. */
export async function approveIn(ui, password, button = 'Mã giống hệt, duyệt') {
  await ui.getByRole('button', { name: button }).click();
  await confirm(ui, password, 'Duyệt', ui.locator('body:not(:has(.card.warn b.code))'));
}
/** Lets a new device sign in from the internet after strangers have used up the tries. */
export async function openDoorIn(ui, password) {
  await ui.getByRole('button', { name: 'Cho thiết bị mới vào từ internet, 10 phút' }).click();
  await confirm(ui, password, 'Mở 10 phút', ui.getByText('Một thiết bị mới đăng nhập được tới'));
}
