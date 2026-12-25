import { BrowserWindow, session } from 'electron';

const PASS = '__Host-lremote-access';

/**
 * Cloudflare's door in front of a server on the internet: opens it in a window of its own, where the person asks for the code
 * and types it, and gives back the pass that the server then sets. Null: the person closed the window. The pages are
 * Cloudflare's, so the window has no part in the app: no preload, nothing kept, and no way to open anything else.
 */
export async function askForPass(server: string, parent: BrowserWindow | null): Promise<string | null> {
  const { protocol, origin } = new URL(server);
  if (protocol !== 'https:') throw new Error('Không mở được cửa sổ nhận mã. Địa chỉ máy chủ cần bắt đầu bằng https://.');
  const apart = session.fromPartition(`pass-${Date.now()}`);
  apart.setPermissionRequestHandler((_w, _what, done) => done(false));
  apart.on('will-download', (e) => e.preventDefault());
  const win = new BrowserWindow({
    width: 520, height: 680, title: 'Xác nhận qua email', autoHideMenuBar: true, ...(parent ? { parent } : {}),
    webPreferences: { session: apart, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => { if (!e.url.startsWith('https://')) e.preventDefault(); });
  try {
    return await new Promise<string | null>((done, fail) => {
      win.on('closed', () => done(null));
      win.webContents.on('did-navigate', (_e, url, status) => {
        if (status !== 200 || !url.startsWith(`${origin}/`)) return;
        void apart.cookies.get({ url: origin, name: PASS }).then(([c]) => c && done(c.value));
      });
      // -3: given up for another page, as when Cloudflare sends the window on.
      win.webContents.on('did-fail-load', (_e, code, _what, _url, main) => { if (main && code !== -3) fail(new Error('Không mở được cửa sổ nhận mã. Kiểm tra mạng của máy này rồi thử lại.')); });
      win.loadURL(`${origin}/access`).catch(() => undefined);
    });
  } finally {
    if (!win.isDestroyed()) win.destroy();
    void apart.clearStorageData();
  }
}
