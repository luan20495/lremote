import type { InputEvent } from '@noidesk/core';
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, net, powerMonitor, powerSaveBlocker, protocol, screen, session, shell, Tray, type WebContents } from 'electron';
import { X509Certificate } from 'node:crypto';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { appVersion, HostControl, permissions, requestPermission } from './host-session.js';
import { askServer, localServer, serverConfigFile, startLocalServer, stopLocalServer } from './local-server.js';
import { accessUndecided, cleanPatch, saveSettings, settings } from './settings.js';
import { DIST, ORIGIN, pageUrl, preload } from './windows.js';

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
// Bảo máy nhận hiện hình ngay khi giải mã xong, không giữ đệm cho mượt như khi xem phim.
app.commandLine.appendSwitch('force-fieldtrials', 'WebRTC-ForceSendPlayoutDelay/min_ms:0,max_ms:0/');
// Dùng IP thật trong mạng nội bộ thay vì tên .local, để nối thẳng được cả khi router chặn mDNS.
// CalculateNativeWinOcclusion: Windows không được ngừng vẽ cửa sổ vì tưởng nó bị che.
app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns,CalculateNativeWinOcclusion');
app.setName('NoiDesk');
app.setAppUserModelId('com.noidesk.app');

const testData = process.argv.find((a) => a.startsWith('--data='))?.slice(7);
if (testData && !app.isPackaged) app.setPath('userData', testData);

let ui: BrowserWindow | null = null;
let agent: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
/** Trạng thái phần nhận điều khiển, do cửa sổ agent báo lên. */
let agentState: { signedIn: boolean; link: string } = { signedIn: false, link: 'offline' };
const remotes = new Set<BrowserWindow>();
/** Chứng chỉ vừa bị từ chối, chờ người dùng so vân tay. */
const rejected = new Map<string, string>();

const stopSession = () => {
  // Cắt chuột và phím ngay tại đây, không đợi cửa sổ agent trả lời.
  host.end();
  agent?.webContents.send('host:stop');
};
const host = new HostControl({
  stop: stopSession,
  changed: () => {
    broadcast();
    updateTray();
  },
  clip: (text) => agent?.webContents.send('host:clip', text),
});

const status = () => ({ settings: { ...settings(), pins: undefined }, permissions: permissions(), controlledBy: host.controlledBy, agent: agentState, server: localServer(), autostart: app.getLoginItemSettings().openAtLogin });
const broadcast = () => ui?.webContents.send('status', status());

// --- Cửa sổ ---

function guard(win: BrowserWindow): void {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => {
    if (!e.url.startsWith(`${ORIGIN}/`)) e.preventDefault();
  });
}

function showUi(): void {
  if (ui) {
    ui.show();
    ui.focus();
    return;
  }
  ui = new BrowserWindow({
    width: 980, height: 700, minWidth: 720, minHeight: 520, title: 'NoiDesk', backgroundColor: '#101418', show: false,
    webPreferences: { preload: preload('ui'), sandbox: true, contextIsolation: true },
  });
  guard(ui);
  ui.once('ready-to-show', () => ui?.show());
  ui.on('close', (e) => {
    // Đang cho điều khiển thì đóng cửa sổ chỉ thu xuống khay; biểu tượng khay luôn còn đó.
    if (!quitting && ((settings().hosting && agentState.signedIn) || localServer())) {
      e.preventDefault();
      ui?.hide();
    }
  });
  ui.on('closed', () => (ui = null));
  void ui.loadURL(pageUrl('ui'));
}

function startAgent(): void {
  agent?.destroy();
  agent = null;
  agentState = { signedIn: false, link: 'offline' };
  if (!settings().hosting) return broadcast();
  const win = (agent = new BrowserWindow({
    show: false, webPreferences: { preload: preload('agent'), sandbox: true, contextIsolation: true, backgroundThrottling: false },
  }));
  guard(win);
  // Phần nhận điều khiển mà hỏng thì nhả hết phím và tắt dấu hiệu, rồi chạy lại.
  win.webContents.on('render-process-gone', () => {
    host.end();
    if (!quitting) setTimeout(startAgent, 1000);
  });
  win.on('closed', () => host.end());
  void win.loadURL(pageUrl('agent'));
}

function openRemote(deviceId: string, name: string): void {
  const win = new BrowserWindow({
    width: 1280, height: 820, title: name, backgroundColor: '#000000',
    webPreferences: { preload: preload('ui'), sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  guard(win);
  // Để Cmd+W, Ctrl+R... đi sang máy kia thay vì chạy ở đây.
  win.webContents.setIgnoreMenuShortcuts(true);
  win.setMenuBarVisibility(false);
  remotes.add(win);
  win.on('page-title-updated', (e) => e.preventDefault());
  win.on('closed', () => remotes.delete(win));
  void win.loadURL(pageUrl('remote', { device: deviceId, name }));
}

function updateTray(): void {
  if (!tray) return;
  const by = host.controlledBy;
  const mac = process.platform === 'darwin';
  const img = nativeImage.createFromPath(join(DIST, by ? 'tray-active.png' : mac ? 'trayTemplate.png' : 'tray.png'));
  if (mac && !by) img.setTemplateImage(true);
  tray.setImage(img);
  tray.setToolTip(by ? `NoiDesk: ${by} đang điều khiển máy này` : 'NoiDesk');
  tray.setContextMenu(Menu.buildFromTemplate([
    ...(by ? [{ label: `${by} đang điều khiển máy này`, enabled: false }, { label: 'Ngắt điều khiển', click: stopSession }, { type: 'separator' as const }] : []),
    { label: 'Mở NoiDesk', click: showUi },
    { label: 'Cho phép điều khiển máy này', type: 'checkbox', checked: settings().hosting, click: (i) => setHosting(i.checked) },
    { type: 'separator' },
    { label: 'Thoát', click: () => app.quit() },
  ]));
}

/** Máy ngủ thì không ai vào được, nên cho người dùng chọn giữ máy thức. */
let awake: number | null = null;
function applyAwake(): void {
  const want = settings().hosting && settings().keepAwake;
  if (want && awake === null) awake = powerSaveBlocker.start('prevent-app-suspension');
  else if (!want && awake !== null) {
    powerSaveBlocker.stop(awake);
    awake = null;
  }
}
let locked = false;

function setHosting(on: boolean): void {
  if (!on) stopSession();
  saveSettings({ hosting: on });
  applyAwake();
  startAgent();
  updateTray();
}

// --- Lệnh từ giao diện. Mỗi nhóm chỉ nhận từ đúng cửa sổ của nó. ---

const fromUi = (w: WebContents) => w === ui?.webContents || [...remotes].some((r) => r.webContents === w);
const fromAgent = (w: WebContents) => w === agent?.webContents;
function handle(who: (w: WebContents) => boolean, channel: string, fn: (...args: any[]) => unknown): void {
  ipcMain.handle(channel, (e, ...args) => {
    if (!who(e.sender) || !e.senderFrame?.url.startsWith(`${ORIGIN}/`)) throw new Error('không được phép');
    return fn(...args);
  });
}
function listen(who: (w: WebContents) => boolean, channel: string, fn: (...args: any[]) => void): void {
  ipcMain.on(channel, (e, ...args) => {
    if (who(e.sender) && e.senderFrame?.url.startsWith(`${ORIGIN}/`)) fn(...args);
  });
}

const PLATFORM = process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'windows' : 'linux';
handle(fromUi, 'app:info', () => ({ platform: PLATFORM, name: hostname().replace(/\.local$/, ''), version: appVersion() }));
handle(fromUi, 'app:status', status);
handle(fromUi, 'app:settings', (p: unknown) => {
  const patch = cleanPatch(p);
  if (patch.access === 'direct' && settings().access !== 'direct' && host.controlledBy) throw new Error('Máy đang bị điều khiển từ xa. Kết thúc phiên rồi đổi ngay trên máy này.');
  const { hosting, ...rest } = patch;
  saveSettings(rest);
  applyAwake();
  if (hosting !== undefined && hosting !== settings().hosting) setHosting(hosting);
  broadcast();
  return status();
});
handle(fromUi, 'app:autostart', (on: unknown) => {
  app.setLoginItemSettings({ openAtLogin: on === true, args: ['--hidden'] });
  return status();
});
/** Chỉ bật được khi máy không bị điều khiển, để một phiên từ xa không tự cấp cho nó quyền vào thẳng. */
handle(fromUi, 'app:unattended', (id: unknown, publicKey: unknown) => {
  if (typeof id !== 'string' || (publicKey !== null && typeof publicKey !== 'string')) return status();
  const next = { ...settings().unattended };
  if (publicKey === null) delete next[id];
  else if (host.controlledBy) throw new Error('Máy đang bị điều khiển từ xa. Kết thúc phiên rồi bật ngay trên máy này.');
  else next[id] = publicKey;
  saveSettings({ unattended: next });
  broadcast();
  return status();
});
handle(fromUi, 'app:start-server', async () => {
  const s = await startLocalServer(broadcast);
  return s;
});
handle(fromUi, 'app:server-config', () => shell.openPath(serverConfigFile()));
handle(fromUi, 'app:stop-server', () => stopLocalServer());
handle(fromUi, 'app:server-emails', () => askServer({ do: 'emails' }));
/** Đặt lại mật khẩu không cần mật khẩu cũ, nên phải có người ngồi ngay ở máy chủ. */
handle(fromUi, 'app:reset-password', async (email: unknown, next: unknown) => {
  if (!ui || typeof email !== 'string' || typeof next !== 'string') return false;
  if (host.controlledBy) throw new Error('Máy đang bị điều khiển từ xa. Kết thúc phiên rồi làm ngay trên máy này.');
  const { response } = await dialog.showMessageBox(ui, {
    type: 'warning', message: `Đặt lại mật khẩu của ${email}?`, detail: 'Mật khẩu cũ hết tác dụng. Các thiết bị đã duyệt vẫn dùng bình thường.',
    buttons: ['Đặt lại', 'Huỷ'], defaultId: 1, cancelId: 1,
  });
  if (response !== 0 || host.controlledBy) return false;
  await askServer({ do: 'reset-password', email, next });
  return true;
});
/**
 * Toàn màn hình trên Mac dùng kiểu đơn giản: không tạo Space riêng, và Esc vẫn đi sang máy kia.
 * Trả về chiều cao thanh menu, vì khi chuột chạm mép trên thì macOS hiện nó đè lên cửa sổ.
 */
ipcMain.handle('app:mac-fullscreen', (e, on: unknown) => {
  const win = [...remotes].find((r) => r.webContents === e.sender);
  if (!win || process.platform !== 'darwin') return 0;
  const d = screen.getDisplayMatching(win.getBounds());
  const menu = Math.max(24, d.workArea.y - d.bounds.y);
  win.setSimpleFullScreen(on === true);
  return menu;
});
handle(fromUi, 'app:permission', async (kind: unknown) => {
  const url = await requestPermission(kind);
  if (url) await shell.openExternal(url);
});
handle(fromUi, 'app:identity-changed', () => startAgent());
handle(fromUi, 'app:stop-session', stopSession);
handle(fromUi, 'app:connect', (id: unknown, name: unknown) => {
  if (typeof id === 'string' && typeof name === 'string') openRemote(id, name.slice(0, 80));
});
handle(fromUi, 'app:pin-cert', (origin: unknown, fingerprint: unknown) => {
  const key = new URL(String(origin)).host;
  if (rejected.get(key) !== fingerprint) return false;
  saveSettings({ pins: { ...settings().pins, [key]: String(fingerprint) } });
  return true;
});
handle(fromUi, 'clip:read', () => clipboard.readText());
handle(fromUi, 'clip:write', (t: unknown) => typeof t === 'string' && clipboard.writeText(t));

handle(fromAgent, 'host:displays', () => host.displays());
handle(fromAgent, 'host:consent', (p) => host.consent(p));
handle(fromAgent, 'host:begin', (p) => host.begin(p));
handle(fromAgent, 'host:display', (id: string) => host.setDisplay(id));
handle(fromAgent, 'host:end', () => host.end());
handle(fromAgent, 'host:can-input', () => permissions().input);
handle(fromAgent, 'host:locked', () => locked);
handle(fromAgent, 'host:clipboard-enabled', () => settings().clipboard);
listen(fromAgent, 'host:input', (e: InputEvent[]) => host.input(e));
listen(fromAgent, 'host:clip-write', (t: string) => host.writeClipboard(t));
listen(fromAgent, 'host:state', (s: typeof agentState) => {
  agentState = s;
  broadcast();
});
listen((w) => host.ownsBanner(w), 'prompt:stop', stopSession);

// --- Khởi động ---

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', showUi);
  app.on('activate', showUi);
  app.on('before-quit', () => {
    quitting = true;
    host.end();
  });
  app.on('window-all-closed', () => {
    if (!settings().hosting && !settings().runServer) app.quit();
  });
  void app.whenReady().then(() => {
    host.watchDisplays();
    applyAwake();
    for (const [event, on] of [['lock-screen', true], ['unlock-screen', false]] as const) {
      powerMonitor.on(event as 'lock-screen', () => {
        locked = on;
        agent?.webContents.send('host:permissions');
      });
    }
    // Thức dậy sau khi ngủ: kênh cũ đã chết, mở lại ngay thay vì chờ.
    powerMonitor.on('resume', () => agent?.webContents.send('host:resume'));
    protocol.handle('app', (req) => {
      const u = new URL(req.url);
      const file = u.pathname.slice(1);
      if (u.host !== 'noidesk' || !/^[\w@-]+(\.[\w-]+)+$/.test(file)) return new Response(null, { status: 404 });
      return net.fetch(pathToFileURL(join(DIST, file)).toString());
    });
    const ses = session.defaultSession;
    ses.webRequest.onHeadersReceived({ urls: [`${ORIGIN}/*`] }, (d, cb) => cb({ responseHeaders: { ...d.responseHeaders, 'Content-Security-Policy': [CSP] } }));
    // Chỉ cửa sổ agent được quay màn hình; chỉ cửa sổ xem được khoá phím và toàn màn hình.
    const allow = (w: WebContents | null, p: string) =>
      !!w && ((fromAgent(w) && ['media', 'display-capture'].includes(p)) || (fromUi(w) && ['fullscreen', 'keyboardLock', 'pointerLock'].includes(p)));
    ses.setPermissionRequestHandler((w, p, cb) => cb(allow(w, p)));
    ses.setPermissionCheckHandler((w, p) => allow(w, p));
    if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
    tray = new Tray(nativeImage.createFromPath(join(DIST, 'tray.png')));
    tray.on('double-click', showUi);
    updateTray();
    const up = settings().runServer ? startLocalServer(broadcast).catch((e: Error) => console.error(e.message)) : Promise.resolve();
    void up.then(startAgent);
    if (accessUndecided()) showUi();
    else if (!process.argv.includes('--hidden') && !app.getLoginItemSettings().wasOpenedAtLogin) showUi();
    // macOS không báo khi người dùng đổi quyền trong Cài đặt hệ thống.
    let last = JSON.stringify(permissions());
    setInterval(() => {
      const now = JSON.stringify(permissions());
      if (now === last) return;
      last = now;
      broadcast();
      agent?.webContents.send('host:permissions');
    }, 2000);
  });
}

const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob: mediastream:; connect-src https: wss: http://localhost:* ws://localhost:* http://127.0.0.1:* ws://127.0.0.1:*; base-uri 'none'; frame-ancestors 'none'";
/** Chứng chỉ mà hệ thống không tin: chỉ cho qua khi đúng vân tay người dùng đã xác nhận cho máy chủ đó. */
app.on('certificate-error', (e, _w, url, _error, cert, cb) => {
  e.preventDefault();
  const { hostname } = new URL(url);
  const print = new X509Certificate(cert.data).fingerprint256;
  const ok = Object.entries(settings().pins).some(([k, v]) => v === print && new URL(`https://${k}`).hostname === hostname);
  if (!ok) lastBad = { hostname, print };
  cb(ok);
});
let lastBad: { hostname: string; print: string } | null = null;
handle(fromUi, 'app:check-cert', (origin: unknown) => {
  const u = new URL(String(origin));
  if (!lastBad || lastBad.hostname !== u.hostname) return null;
  rejected.set(u.host, lastBad.print);
  return { fingerprint: lastBad.print, code: lastBad.print.replaceAll(':', '').slice(0, 16).replace(/(.{4})(?=.)/g, '$1 ') };
});
