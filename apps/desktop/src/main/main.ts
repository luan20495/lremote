import { APP_NAME, isKey } from '@lremote/core';
import { FIELD_TRIALS } from '@lremote/core/field-trials';
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, Notification, net, powerMonitor, powerSaveBlocker, protocol, screen, session, shell, systemPreferences, Tray, utilityProcess, type UtilityProcess, type WebContents } from 'electron';
import { X509Certificate } from 'node:crypto';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { HostControl, permissions, requestPermission } from './host-session.js';
import { adminInput, changeAdminInput, listedDevices } from './admin-input.js';
import { askServer, changeService, localServer, serverConfigFile, serverSettings, serviceStatus, startLocalServer, stopLocalServer, withService } from './local-server.js';
import { useDataFolder } from './data-folder.js';
import { chooseFiles } from './choose-files.js';
import { FileStore } from './file-store.js';
import { askForPass } from './pass.js';
import { askPerson } from './who.js';
import type { FromMacKeys } from './mac-keys-process.js';
import { accessUndecided, cleanPatch, saveSettings, settings } from './settings.js';
import { macPermissionNames } from './mac-names.js';
import { Tunnel } from './tunnel.js';
import { RELEASES, VERSION } from './update/place.js';
import { Updater } from './update/updater.js';
import { DoorService } from './door/service.js';
import { DIST, ORIGIN, pageUrl, preload } from './windows.js';

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
app.commandLine.appendSwitch('force-fieldtrials', FIELD_TRIALS);
// Use real local IPs instead of .local names, so direct links work even when the router blocks mDNS.
// CalculateNativeWinOcclusion: Windows must not stop drawing a window because it seems covered.
app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns,CalculateNativeWinOcclusion');
app.setName(APP_NAME);
app.setAppUserModelId('uk.toolsmcp.lremote');

const testData = process.argv.find((a) => a.startsWith('--data='))?.slice(7);
const oldData = process.argv.find((a) => a.startsWith('--old-data='))?.slice(11);
const free = testData && !app.isPackaged
  ? useDataFolder(testData, oldData ?? '')
  : useDataFolder(join(app.getPath('appData'), APP_NAME), join(app.getPath('appData'), 'NoiDesk'));

let ui: BrowserWindow | null = null;
let agent: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
/** State of the receiving side, reported by the agent window. */
let agentState: { signedIn: boolean; link: string } = { signedIn: false, link: 'offline' };
const remotes = new Set<BrowserWindow>();
/** Certificates just rejected, waiting for the person to compare fingerprints. */
const rejected = new Map<string, string>();

/** Without an id, everyone who controls this machine. */
const stopSession = (id?: string) => {
  // Cut mouse and keyboard right here, without waiting for the agent window to answer.
  host.end(id);
  agent?.webContents.send('host:stop', id);
};
const host = new HostControl({
  stop: stopSession,
  changed: () => {
    broadcast();
    updateTray();
  },
  clip: (text) => agent?.webContents.send('host:clip', text),
  info: () => agent?.webContents.send('host:permissions'),
  cursor: (c) => agent?.webContents.send('host:cursor', c),
});

const status = () => ({ settings: { ...settings(), pins: undefined }, permissions: permissions(), controlledBy: host.controlledBy, agent: agentState, server: localServer(), service: serviceStatus(), admin: adminInput(), autostart: app.getLoginItemSettings().openAtLogin, update: updater.state, tunnel: tunnel.status, door: door.state });
const door = new DoorService(() => broadcast(), (e) => ([...remotes].some((r) => r.webContents === e.sender) || (fromAgent(e.sender) && !!host.controlledBy)) && !!e.senderFrame?.url.startsWith(`${ORIGIN}/`), (w) => (fromAgent(w) ? 8 : 2));
/** The server's listener for the tunnel, inside this app or in the service. */
const tunnel = new Tunnel(() => localServer()?.tunnel ?? null, () => broadcast());
const updater = new Updater({ changed: () => broadcast(), closing: () => { quitting = true; stopSession(); } }, () => settings().lookForUpdates);
/** Every window looks at its link to the server now, instead of waiting for its next try. */
const wake = () => {
  agent?.webContents.send('host:resume');
  for (const w of [ui, ...remotes]) w?.webContents.send('app:resume');
};
let serverUp = false;
const broadcast = () => {
  const up = !!localServer();
  if (up && !serverUp) wake();
  serverUp = up;
  try {
    tunnel.follow();
  } catch (e) {
    // Whatever it is, the windows must still hear how things stand.
    console.error('tunnel:', e);
  }
  if (!quitting) ui?.webContents.send('status', status());
};

// --- Windows ---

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
    width: 980, height: 700, minWidth: 720, minHeight: 520, title: APP_NAME, backgroundColor: '#101418', show: false,
    webPreferences: { preload: preload('ui'), sandbox: true, contextIsolation: true },
  });
  guard(ui);
  ui.once('ready-to-show', () => ui?.show());
  ui.on('close', (e) => {
    // While control is allowed, closing the window only hides it; the tray icon always stays.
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
  awaySince = 0; // What the one before was away for does not count against this one.
  if (!settings().hosting) return broadcast();
  const win = (agent = new BrowserWindow({
    show: false, webPreferences: { preload: preload('agent'), sandbox: true, contextIsolation: true, backgroundThrottling: false },
  }));
  guard(win);
  // If the receiving side crashes, release every key, turn the sign off and start it again.
  win.webContents.on('render-process-gone', () => {
    host.end();
    if (!quitting) setTimeout(startAgent, 1000);
  });
  win.on('closed', () => host.end());
  void win.loadURL(pageUrl('agent'));
  host.warmUp();
  broadcast(); // The window must not go on showing how the one before was connected.
}

/**
 * Nobody at this machine sees that it cannot be controlled, and those far away cannot help it. So start that side again
 * when it stays away. One that hangs after it was connected is not noticed here.
 */
const AWAY_MS = (!app.isPackaged && Number(process.env['LREMOTE_AWAY_MS'])) || 60_000;
let awaySince = 0;
let awayFor = AWAY_MS;
function watchAgent(): void {
  // A session goes on without the server, so it must not be cut off here.
  if (quitting || !settings().hosting || agentState.link === 'online' || host.controlledBy) {
    awaySince = 0;
    return;
  }
  awaySince ||= Date.now();
  if (Date.now() - awaySince < awayFor) return;
  console.warn(`the receiving side has been away for ${Math.round((Date.now() - awaySince) / 1000)} s, starting it again`);
  awayFor = Math.min(awayFor * 2, 600_000);
  startAgent();
}
/** For a new reason to be there, such as a sign-in, so the waits begin anew as well. */
function restartAgent(): void {
  awayFor = AWAY_MS;
  startAgent();
}

function openRemote(deviceId: string, name: string): void {
  const win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 560, minHeight: 320, title: name, backgroundColor: '#000000',
    // Throttled in the background like any page, because only then the page hears that it is hidden, and the picture can pause.
    webPreferences: { preload: preload('ui'), sandbox: true, contextIsolation: true },
  });
  guard(win);
  // Let Cmd+W, Ctrl+R and the like go to the other machine instead of acting here.
  win.webContents.setIgnoreMenuShortcuts(true);
  win.setMenuBarVisibility(false);
  remotes.add(win);
  win.on('focus', updateMacKeys);
  win.on('blur', updateMacKeys);
  win.on('page-title-updated', (e) => e.preventDefault());
  const { id } = win.webContents;
  win.on('closed', () => {
    remotes.delete(win);
    setWatching(id, false);
    updateMacKeys();
  });
  void win.loadURL(pageUrl('remote', { device: deviceId, name }));
}

/** Sends the shortcuts that macOS keeps for itself to the other machine, while a remote window is in front in full screen. */
let macKeys: { process: UtilityProcess; win: BrowserWindow } | null = null;
function updateMacKeys(): void {
  if (process.platform !== 'darwin') return;
  const win = [...remotes].find((w) => !w.isDestroyed() && w.isFocused() && w.isSimpleFullScreen()) ?? null;
  if (macKeys?.win === win) return;
  macKeys?.process.kill();
  macKeys = null;
  if (!win || !systemPreferences.isTrustedAccessibilityClient(false)) return;
  const p = utilityProcess.fork(join(DIST, 'mac-keys-process.mjs'), [], { serviceName: `${APP_NAME} Shortcuts`, stdio: 'pipe' });
  p.stderr?.on('data', (d: Buffer) => console.error('shortcuts:', d.toString().trim()));
  p.on('message', (m: FromMacKeys) => macKeys?.process === p && win.webContents.send('remote:key', m.code, m.down));
  p.on('exit', () => macKeys?.process === p && (macKeys = null));
  macKeys = { process: p, win };
}

function updateTray(): void {
  if (!tray) return;
  const by = host.controlledBy;
  const mac = process.platform === 'darwin';
  const img = nativeImage.createFromPath(join(DIST, by ? 'tray-active.png' : mac ? 'trayTemplate.png' : 'tray.png'));
  if (mac && !by) img.setTemplateImage(true);
  tray.setImage(img);
  tray.setToolTip(by ? `${APP_NAME}: ${by} đang điều khiển máy này` : APP_NAME);
  tray.setContextMenu(Menu.buildFromTemplate([
    ...(by ? [{ label: `${by} đang điều khiển máy này`, enabled: false }, { label: 'Ngắt điều khiển', click: () => stopSession() }, { type: 'separator' as const }] : []),
    { label: `Mở ${APP_NAME}`, click: showUi },
    { label: 'Cho phép điều khiển máy này', type: 'checkbox', checked: settings().hosting, click: (i) => setHosting(i.checked) },
    { type: 'separator' },
    { label: 'Thoát', click: () => app.quit() },
  ]));
}

/** Nobody can connect to a sleeping machine, so the person can choose to keep it awake. */
let awake: number | null = null;
function applyAwake(): void {
  const want = (settings().hosting || settings().runServer) && settings().keepAwake;
  if (want && awake === null) awake = powerSaveBlocker.start('prevent-app-suspension');
  else if (!want && awake !== null) {
    powerSaveBlocker.stop(awake);
    awake = null;
  }
}
/** Someone watching another machine may not touch this one for a long time. Sleeping would end the session. */
const watching = new Map<number, number>();
function setWatching(id: number, on: boolean): void {
  const blocker = watching.get(id);
  if (on && blocker === undefined) watching.set(id, powerSaveBlocker.start('prevent-display-sleep'));
  else if (!on && blocker !== undefined) {
    powerSaveBlocker.stop(blocker);
    watching.delete(id);
  }
}
let locked = false;

function setHosting(on: boolean): void {
  if (!on) stopSession();
  saveSettings({ hosting: on });
  applyAwake();
  restartAgent();
  updateTray();
}

// --- Commands from the interface. Each group is accepted only from its own window. ---

const fromUi = (w: WebContents) => w === ui?.webContents || [...remotes].some((r) => r.webContents === w);
const fromAgent = (w: WebContents) => w === agent?.webContents;
function handle<A extends unknown[]>(who: (w: WebContents) => boolean, channel: string, fn: (...args: A) => unknown): void {
  ipcMain.handle(channel, (e, ...args) => {
    if (!who(e.sender) || !e.senderFrame?.url.startsWith(`${ORIGIN}/`)) throw new Error('not allowed');
    return fn(...(args as A));
  });
}
function listen<A extends unknown[]>(who: (w: WebContents) => boolean, channel: string, fn: (...args: A) => void): void {
  ipcMain.on(channel, (e, ...args) => {
    if (who(e.sender) && e.senderFrame?.url.startsWith(`${ORIGIN}/`)) fn(...(args as A));
  });
}

const PLATFORM = process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'windows' : 'linux';
handle(fromUi, 'app:info', () => ({ platform: PLATFORM, name: hostname().replace(/\.local$/, ''), version: VERSION, ...(process.platform === 'darwin' ? { macNames: macPermissionNames(process.getSystemVersion()) } : {}) }));
handle(fromUi, 'app:status', status);
handle(fromUi, 'app:settings', (p: unknown) => {
  const patch = cleanPatch(p);
  if (patch.lookForUpdates === false && settings().lookForUpdates && host.controlledBy) throw new Error('Máy đang bị điều khiển từ xa. Kết thúc phiên rồi đổi ngay trên máy này.');
  if (((patch.access === 'direct' && settings().access !== 'direct') || (patch.askWho === false && settings().askWho)) && host.controlledBy) throw new Error('Máy đang bị điều khiển từ xa. Kết thúc phiên rồi đổi ngay trên máy này.');
  const { hosting, ...rest } = patch;
  saveSettings(rest);
  // Devices in control hear at once what they may still do.
  if (patch.clipboard !== undefined || patch.files !== undefined) agent?.webContents.send('host:permissions');
  applyAwake();
  if (hosting !== undefined && hosting !== settings().hosting) setHosting(hosting);
  broadcast();
  return status();
});
/** Start-with-Windows entries were called com.noidesk.app before 0.1.5, and the program NoiDesk.exe before 0.1.3. */
function fixAutostart(): void {
  if (process.platform !== 'win32' || !app.isPackaged) return;
  const name = 'com.noidesk.app';
  for (const path of [process.execPath, join(dirname(process.execPath), 'NoiDesk.exe')]) {
    const old = app.getLoginItemSettings({ path }).launchItems.find((i) => i.name === name);
    if (!old) continue;
    app.setLoginItemSettings({ openAtLogin: false, path, name });
    if (old.enabled) app.setLoginItemSettings({ openAtLogin: true, args: ['--hidden'] });
  }
}
handle(fromUi, 'app:autostart', (on: unknown) => {
  app.setLoginItemSettings({ openAtLogin: on === true, args: ['--hidden'] });
  return status();
});
/** Can only be turned on while nobody controls the machine, so a remote session cannot grant itself direct access. */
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
handle(fromUi, 'app:server-settings', () => serverSettings());
handle(fromUi, 'app:who', (name: unknown) => askPerson(String(name)));
handle(fromUi, 'app:stop-server', () => stopLocalServer());
/** Off by default, and only for someone at the PC: Windows shows its administrator prompt where a remote session cannot reach it. */
handle(fromUi, 'app:service', async (what: unknown) => {
  if (!ui || (what !== 'on' && what !== 'off' && what !== 'update' && what !== 'config')) return;
  if (host.controlledBy) throw new Error('Máy đang bị điều khiển từ xa. Kết thúc phiên rồi làm ngay trên máy này.');
  if (what === 'on') {
    const { response } = await dialog.showMessageBox(ui, {
      type: 'question', message: 'Cho máy chủ tự chạy khi PC bật?',
      detail: 'LRemote cài một dịch vụ Windows, nên máy chủ chạy cả khi chưa ai đăng nhập. Windows sẽ hỏi quyền quản trị một lần. Máy chủ ngừng khoảng một phút, còn tài khoản và thiết bị đã duyệt vẫn giữ nguyên.\n\nKhi bật mục này, PC không tự ngủ.',
      buttons: ['Bật', 'Huỷ'], defaultId: 0, cancelId: 1,
    });
    if (response !== 0 || host.controlledBy) return;
  }
  await changeService(what, broadcast);
});
/**
 * `to`: this machine's key and the keys of the devices allowed in; null turns it off. The window has asked the person, and
 * Windows asks once more, where only someone at the PC can answer, or a device that already has these rights.
 */
handle(fromUi, 'app:admin-input', async (to: { host: string; devices: string[] } | null) => {
  if (host.controlledBy && !adminInput().on) throw new Error('Máy đang bị điều khiển từ xa. Kết thúc phiên rồi làm ngay trên máy này.');
  if (!to) return changeAdminInput(null, broadcast);
  if (!isKey(to.host) || !Array.isArray(to.devices) || !to.devices.length || !to.devices.every(isKey)) return;
  const { on, outdated } = serviceStatus();
  const change = (server: boolean) => changeAdminInput({ host: to.host, devices: to.devices, server }, broadcast);
  await (on && outdated ? withService(broadcast, () => change(true)) : change(false));
});
handle(fromUi, 'app:server-emails', () => askServer({ do: 'emails' }));
/** Resetting a password needs no old password, so someone must be at the server machine itself. */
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
 * Full screen on a Mac uses the simple kind: no separate Space, and Esc still goes to the other machine.
 * Returns the menu bar height, because macOS shows it over the window when the pointer touches the top edge.
 */
ipcMain.handle('app:mac-fullscreen', (e, on: unknown) => {
  const win = [...remotes].find((r) => r.webContents === e.sender);
  if (!win || process.platform !== 'darwin') return 0;
  const d = screen.getDisplayMatching(win.getBounds());
  const menu = Math.max(24, d.workArea.y - d.bounds.y);
  win.setSimpleFullScreen(on === true);
  updateMacKeys();
  return menu;
});
/** Pictures per second of the display that shows this window. */
ipcMain.handle('app:refresh-rate', (e) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  return (fromUi(e.sender) && win && Math.round(screen.getDisplayMatching(win.getBounds()).displayFrequency)) || 60;
});
ipcMain.handle('app:watching', (e, on: unknown) => {
  if ([...remotes].some((r) => r.webContents === e.sender)) setWatching(e.sender.id, on === true);
});
handle(fromUi, 'app:permission', async (kind: unknown) => {
  const url = await requestPermission(kind);
  if (url) await shell.openExternal(url);
});
handle(fromUi, 'app:identity-changed', () => restartAgent());
// Asked for by a person who reads that this machine is out of reach. A session that goes on without the server must not end by it.
/** Opens this machine's server to the internet, so only for someone who sits here. Closing it works from anywhere. */
handle(fromUi, 'app:tunnel', (on: unknown) => {
  if (on === true && host.controlledBy) throw new Error('Máy đang bị điều khiển từ xa. Kết thúc phiên rồi bật ngay trên máy này.');
  saveSettings({ tunnel: on === true });
  broadcast();
});
handle(fromUi, 'app:tunnel-config', async () => {
  if (!ui || host.controlledBy) return;
  const { filePaths } = await dialog.showOpenDialog(ui, { title: 'Chọn tệp cấu hình của đường hầm', properties: ['openFile'], filters: [{ name: 'YAML', extensions: ['yml', 'yaml'] }] });
  if (!filePaths[0] || host.controlledBy) return;
  saveSettings({ tunnelConfig: filePaths[0] });
  tunnel.stop();
  broadcast();
});
/** Changes something on this person's router, so only for someone who sits here. Switching it off works from anywhere. */
handle(fromUi, 'app:door', async (on: unknown) => {
  if (on === true && host.controlledBy) throw new Error('Máy đang bị điều khiển từ xa. Kết thúc phiên rồi bật ngay trên máy này.');
  await door.set(on === true);
});
handle(fromUi, 'app:look-for-update', () => updater.look(true));
/** Also from afar: it takes nothing but a newer version signed by the maker, and gives nobody more rights. */
handle(fromUi, 'app:update', () => updater.install());
handle(fromUi, 'app:releases', () => shell.openExternal(RELEASES));
handle(fromUi, 'app:reach-again', () => {
  if (!host.controlledBy) restartAgent();
});
handle(fromUi, 'app:stop-session', () => stopSession());
handle(fromUi, 'app:connect', (id: unknown, name: unknown) => {
  if (typeof id === 'string' && typeof name === 'string') openRemote(id, name.slice(0, 80));
});
handle(fromUi, 'app:pass', (server: unknown) => askForPass(String(server), ui));
handle(fromUi, 'app:pin-cert', (origin: unknown, fingerprint: unknown) => {
  const key = new URL(String(origin)).host;
  if (rejected.get(key) !== fingerprint) return false;
  saveSettings({ pins: { ...settings().pins, [key]: String(fingerprint) } });
  return true;
});
// --- Files. The windows of both sides use the same store, each only for what it opened itself. ---

const files = new FileStore(() => (!app.isPackaged && process.env['LREMOTE_DOWNLOADS']) || app.getPath('downloads'));
const ownWindow = (w: WebContents) => fromUi(w) || fromAgent(w);
function handleFile<A extends unknown[]>(channel: string, fn: (owner: number, ...args: A) => unknown): void {
  ipcMain.handle(channel, (e, ...args) => {
    if (!ownWindow(e.sender) || !e.senderFrame?.url.startsWith(`${ORIGIN}/`)) throw new Error('not allowed');
    if (!fileOwners.has(e.sender.id)) {
      fileOwners.add(e.sender.id);
      const { id } = e.sender;
      const gone = () => void files.release(id);
      e.sender.once('destroyed', gone);
      e.sender.on('render-process-gone', gone);
    }
    return fn(e.sender.id, ...(args as A));
  });
}
const fileOwners = new Set<number>();
handleFile('files:create', (o, name: unknown, size: unknown) => files.create(o, String(name), Number(size)));
handleFile('files:write', (o, id: string, data: unknown) => {
  if (!(data instanceof Uint8Array)) throw new Error('no data');
  return files.write(o, id, data);
});
handleFile('files:finish', async (o, id: string, from: unknown) => {
  const name = await files.finish(o, id);
  if (typeof from === 'string') announceFile(from.slice(0, 80), name, id);
  return name;
});
handleFile('files:abort', (o, id: string) => files.abort(o, id));
handleFile('files:read', (o, id: string, at: number, length: number) => files.read(o, id, at, length));
handleFile('files:close', (o, id: string) => files.close(o, id));
handleFile('files:show', (_o, id: string) => {
  const path = files.path(id);
  if (path) shell.showItemInFolder(path);
});
handle(fromAgent, 'host:admin-devices', listedDevices);
handle(fromAgent, 'host:files-enabled', () => settings().files);
handle(fromAgent, 'host:pick-files', async (id: string, name: unknown) => {
  if (!agent || !settings().files || !host.controlledBy) return [];
  const paths = await chooseFiles(host.display(id), String(name).slice(0, 80));
  return paths && files.choose(agent.webContents.id, paths);
});
/** Several files that arrive together are one piece of news. */
let news: { from: string; names: string[]; id: string; timer: NodeJS.Timeout } | null = null;
function announceFile(from: string, name: string, id: string): void {
  clearTimeout(news?.timer);
  const names = news?.from === from ? [...news.names, name] : [name];
  news = { from, names, id, timer: setTimeout(() => {
    news = null;
    const n = new Notification({ title: names.length === 1 ? `Đã nhận file từ ${from}` : `Đã nhận ${names.length} file từ ${from}`, body: `${names.slice(0, 3).join(', ')}${names.length > 3 ? '…' : ''}\nNằm trong thư mục Tải về.` });
    n.on('click', () => {
      const path = files.path(id);
      if (path) shell.showItemInFolder(path);
    });
    n.show();
  }, 1500) };
}

handle(fromUi, 'clip:read', () => clipboard.readText());
handle(fromUi, 'clip:write', (t: unknown) => typeof t === 'string' && clipboard.writeText(t));

handle(fromAgent, 'host:displays', () => host.displays());
/** The display that the next getDisplayMedia() of the agent window may capture. */
let secondTimer: NodeJS.Timeout | undefined;
let second: Awaited<ReturnType<typeof host.displays>>[number] | null = null;
handle(fromAgent, 'host:allow-second', async (id: unknown) => {
  // Never without the sign, which is there from begin() on.
  second = process.platform !== 'darwin' && host.controlledBy ? (await host.displays()).find((d) => d.id === id) ?? null : null;
  if (!host.controlledBy) second = null;
  // It is asked for at once; later it would be somebody else's.
  clearTimeout(secondTimer);
  secondTimer = setTimeout(() => (second = null), 5000);
  return !!second;
});
handle(fromAgent, 'host:consent', (p: Parameters<typeof host.consent>[0]) => host.consent(p));
handle(fromAgent, 'host:begin', (id: string, p: Parameters<typeof host.begin>[1]) => agent?.webContents.postMessage('host:input-port', id, [host.begin(id, p)]));
handle(fromAgent, 'host:display', (id: string, displayId: string) => host.setDisplay(id, displayId));
handle(fromAgent, 'host:end', (id: string) => host.end(id));
handle(fromAgent, 'host:can-input', () => permissions().input);
handle(fromAgent, 'host:locked', () => locked);
handle(fromAgent, 'host:refused', (id: string) => host.refused(id));
handle(fromAgent, 'host:clipboard-enabled', () => settings().clipboard);
/** Once a device has come with an app that knows the question, it never gets around it again with an older one. */
handle(fromAgent, 'host:asks-who', (publicKey: unknown, knows: unknown) => {
  const { answers, askWho } = settings();
  const known = answers.includes(String(publicKey));
  if (knows === true && !known && isKey(publicKey)) {
    saveSettings({ answers: [...answers, publicKey].slice(-500) });
    broadcast();
  }
  return askWho && (knows === true || known);
});
const notify = (title: string, body: string) => {
  const n = new Notification({ title, body });
  n.on('click', showUi);
  n.show();
};
listen(fromAgent, 'host:pending', (name: unknown) => notify('Thiết bị mới xin vào', `“${String(name).slice(0, 80)}” muốn dùng tài khoản của bạn. So mã giống hệt rồi mới duyệt.`));
listen(fromAgent, 'host:alert', (title: unknown, body: unknown) => notify(String(title).slice(0, 100), String(body).slice(0, 400)));
listen(fromAgent, 'host:watch-cursor', (on: unknown) => host.watchCursor(on === true));
listen(fromAgent, 'host:clip-write', (t: string) => host.writeClipboard(t));
listen(fromAgent, 'host:state', (s: typeof agentState) => {
  agentState = s;
  // Also a short moment counts, which the next look would miss.
  if (s.link === 'online') {
    awaySince = 0;
    awayFor = AWAY_MS;
  }
  broadcast();
});
listen((w) => host.ownsSign(w), 'prompt:stop', () => stopSession());

// --- Start-up ---

if (!free || !app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', showUi);
  app.on('activate', showUi);
  app.on('before-quit', () => {
    quitting = true;
    host.end();
    tunnel.end();
    updater.quit();
  });
  // A port in the router is worth a moment more. Asked again, it holds none.
  app.on('will-quit', (e) => {
    const closing = door.end();
    if (!closing) return;
    e.preventDefault();
    void closing.finally(() => app.exit());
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
    // Awake after sleep: the old link is dead, so reopen it at once instead of waiting.
    powerMonitor.on('resume', wake);
    powerMonitor.on('resume', () => door.lookAgain());
    protocol.handle('app', (req) => {
      const u = new URL(req.url);
      const file = u.pathname.slice(1);
      if (u.host !== new URL(ORIGIN).host || !/^[\w@-]+(\.[\w-]+)+$/.test(file)) return new Response(null, { status: 404 });
      return net.fetch(pathToFileURL(join(DIST, file)).toString());
    });
    const ses = session.defaultSession;
    ses.webRequest.onHeadersReceived({ urls: [`${ORIGIN}/*`] }, (d, cb) => cb({ responseHeaders: { ...d.responseHeaders, 'Content-Security-Policy': [CSP] } }));
    // Only the agent window may capture the screen; only the viewing windows may lock keys and go full screen.
    const allow = (w: WebContents | null, p: string) =>
      !!w && ((fromAgent(w) && ['media', 'display-capture'].includes(p)) || (fromUi(w) && ['fullscreen', 'keyboardLock', 'pointerLock'].includes(p)));
    ses.setPermissionRequestHandler((w, p, cb) => cb(allow(w, p)));
    ses.setPermissionCheckHandler((w, p) => allow(w, p));
    ses.setDisplayMediaRequestHandler((r, cb) => {
      const d = agent && r.frame === agent.webContents.mainFrame && host.controlledBy ? second : null;
      second = null;
      // Null: the request fails, and the session goes on with one capture.
      cb(d ? { video: { id: d.sourceId, name: d.label } } : (null as unknown as Electron.Streams));
    });
    if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
    fixAutostart();
    tray = new Tray(nativeImage.createFromPath(join(DIST, 'tray.png')));
    tray.on('double-click', showUi);
    updateTray();
    tunnel.endLeftOver();
    const up = settings().runServer ? startLocalServer(broadcast).catch((e: Error) => console.error(e.message)) : Promise.resolve();
    // A service may still be starting; the receiving side keeps trying by itself.
    void (settings().service ? Promise.resolve() : up).then(startAgent);
    if (accessUndecided()) showUi();
    else if (!process.argv.includes('--hidden') && !app.getLoginItemSettings().wasOpenedAtLogin) showUi();
    setInterval(watchAgent, 5000);
    updater.start();
    door.start();
    // macOS does not tell us when permissions change in System Settings.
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

const CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob: mediastream:; connect-src https: wss: http://localhost:* ws://localhost:* http://127.0.0.1:* ws://127.0.0.1:*; base-uri 'none'; frame-ancestors 'none'";
/** Certificates the system does not trust pass only if their fingerprint is the one the person confirmed for that server. */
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
