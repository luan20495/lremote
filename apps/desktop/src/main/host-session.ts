import { APP_NAME, type Consent, type DisplayInfo, type InputEvent } from '@lremote/core';
import { app, BrowserWindow, clipboard, desktopCapturer, ipcMain, MessageChannelMain, powerSaveBlocker, screen, systemPreferences, utilityProcess, type Display, type MessagePortMain, type UtilityProcess } from 'electron';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { createBackend, Injector, type Rect } from './input/index.js';
import type { FromCursor } from './cursor-process.js';
import type { FromInput, ToInput } from './input-process.js';
import { settings } from './settings.js';
import { DIST, pageUrl, preload } from './windows.js';

/** The sign shows the name for this long, then shrinks so it does not cover what people work on. */
const SIGN_MS = 5000;
const FULL = { width: 460, height: 44 };
const SMALL = { width: 72, height: 10 };

/**
 * Session state on the controlled machine. It lives in the main process, which alone opens and closes the way to
 * the mouse and keyboard: without a session showing its sign, every input is dropped.
 */
export class HostControl {
  /** Presses keys and buttons; see input-process.ts for why it is a separate process. */
  private helper: UtilityProcess | null = null;
  private helperTrusted: boolean | null = null;
  /** Used only when macOS trusts the app but not its helper. */
  private own: { injector: Injector; port: MessagePortMain | null } | null = null;
  /** The person controlling is trying to use a window that Windows keeps input away from. */
  refused = false;
  private cursor: UtilityProcess | null = null;
  private signTimer: NodeJS.Timeout | null = null;
  private banner: BrowserWindow | null = null;
  private blocker: number | null = null;
  private clipTimer: NodeJS.Timeout | null = null;
  private lastClip = '';
  private peer: string | null = null;

  constructor(private readonly hooks: { stop(): void; changed(): void; clip(text: string): void; info(): void; cursor(c: FromCursor & { scale?: number }): void }) {}

  /** Call once the app is ready. */
  watchDisplays(): void {
    screen.on('display-metrics-changed', () => this.displayId && this.setDisplay(this.displayId));
    screen.on('display-removed', (_e, d) => String(d.id) === this.displayId && this.hooks.stop());
  }
  private displayId: string | null = null;

  get controlledBy(): string | null {
    return this.peer;
  }

  async displays(): Promise<(DisplayInfo & { sourceId: string })[]> {
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
    const primary = screen.getPrimaryDisplay().id;
    return screen.getAllDisplays().flatMap((d, i) => {
      const src = sources.find((s) => s.display_id === String(d.id)) ?? (sources.length === 1 || !sources.some((s) => s.display_id) ? sources[i] : undefined);
      return src
        ? [{
            id: String(d.id), sourceId: src.id, label: d.label || `Màn hình ${i + 1}`, primary: d.id === primary,
            width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor), hz: Math.round(d.displayFrequency) || 60,
          }]
        : [];
    });
  }

  /** The core has already checked the signature and the approval chain. Asks the person at the machine, unless it is in direct mode. Closing the window or 30 seconds of silence means no. */
  async consent(p: { deviceId: string; publicKey: string; name: string; code: string }): Promise<Consent> {
    if (settings().access === 'direct') return 'yes';
    if (Object.hasOwn(settings().unattended, p.deviceId) && settings().unattended[p.deviceId] === p.publicKey) return 'yes';
    return new Promise((resolve) => {
      const area = screen.getPrimaryDisplay().workArea;
      const [width, height] = [420, 300];
      const win = new BrowserWindow({
        width, height, x: Math.round(area.x + (area.width - width) / 2), y: Math.round(area.y + (area.height - height) / 3),
        resizable: false, minimizable: false, maximizable: false, fullscreenable: false, alwaysOnTop: true, show: false,
        title: APP_NAME, webPreferences: { preload: preload('prompt'), sandbox: true, contextIsolation: true },
      });
      win.setMenuBarVisibility(false);
      win.setAlwaysOnTop(true, 'screen-saver');
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      let done = false;
      const finish = (r: Consent) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        ipcMain.removeListener('prompt:answer', onAnswer);
        if (!win.isDestroyed()) win.destroy();
        resolve(r);
      };
      const onAnswer = (e: Electron.IpcMainEvent, yes: unknown) => {
        if (e.sender === win.webContents) finish(yes === true ? 'yes' : 'denied');
      };
      const timer = setTimeout(() => finish('timeout'), 30_000);
      ipcMain.on('prompt:answer', onAnswer);
      win.on('closed', () => finish('denied'));
      // showInactive: an Enter the person was already typing must not press Allow by accident.
      win.once('ready-to-show', () => win.showInactive());
      void win.loadURL(pageUrl('consent', { name: p.name, code: p.code }));
    });
  }

  /** Starts the input process ahead of time, so the first click of a session does not wait for it. */
  warmUp(): void {
    if (this.helper) return;
    const h = (this.helper = utilityProcess.fork(join(DIST, 'input-process.mjs'), [], { serviceName: `${APP_NAME} Input`, stdio: 'pipe' }));
    h.stderr?.on('data', (d: Buffer) => console.error('input:', d.toString().trim()));
    h.on('message', (m: FromInput) => {
      if ('trusted' in m) this.helperTrusted = m.trusted;
      else if ('stop' in m) this.hooks.stop();
      else if (this.peer) {
        this.refused = m.refused;
        this.hooks.info();
      }
    });
    h.on('exit', () => {
      if (this.helper !== h) return;
      this.helper = this.helperTrusted = null;
      // Nobody can click any more, so end the session instead of pretending. The next one starts a new helper.
      if (this.peer) this.hooks.stop();
    });
  }

  private tell(m: ToInput, ports: MessagePortMain[] = []): void {
    this.helper?.postMessage(m, ports);
  }

  /** Sends the shape of the pointer to hooks.cursor, for viewers that draw it themselves. */
  watchCursor(on: boolean): void {
    this.cursor?.kill();
    this.cursor = null;
    if (!on || !this.peer) return;
    const c = (this.cursor = utilityProcess.fork(join(DIST, 'cursor-process.mjs'), [], { serviceName: `${APP_NAME} Pointer`, stdio: 'pipe' }));
    c.stderr?.on('data', (d: Buffer) => console.error('pointer:', d.toString().trim()));
    c.on('message', (m: FromCursor) => {
      if (this.cursor !== c) return;
      const scale = screen.getAllDisplays().find((d) => String(d.id) === this.displayId)?.scaleFactor ?? 1;
      this.hooks.cursor(m.id !== null && !('png' in m) ? { ...m, scale } : m);
    });
  }

  /** Returns the port on which the window that talks to the network sends the input. It never passes through this process. */
  begin(p: { name: string; displayId: string }): MessagePortMain {
    this.end();
    this.warmUp();
    const { port1, port2 } = new MessageChannelMain();
    this.peer = p.name;
    this.refused = false;
    const rect = this.rectOf(p.displayId);
    if (process.platform === 'darwin' && this.helperTrusted === false && systemPreferences.isTrustedAccessibilityClient(false)) {
      const own = (this.own ??= { injector: new Injector(createBackend()), port: null });
      own.port = port1;
      if (rect) own.injector.setRect(rect);
      port1.on('message', (e) => this.peer && own.port === port1 && own.injector.apply(e.data as InputEvent));
      port1.start();
    } else this.tell({ do: 'begin', rect, viewer: p.name }, [port1]);
    this.setDisplay(p.displayId);
    this.showBanner(p.name);
    this.blocker = powerSaveBlocker.start('prevent-display-sleep');
    if (process.platform === 'darwin') execFile('/usr/bin/caffeinate', ['-u', '-t', '2'], () => undefined);
    // Send only what is copied DURING the session, not what was there before.
    let first = true;
    this.clipTimer = setInterval(() => {
      if (!settings().clipboard) return;
      void clipboard.readText().then((t) => {
        if (!this.peer || !t || t === this.lastClip) return;
        this.lastClip = t;
        if (!first) this.hooks.clip(t);
      }, () => undefined).finally(() => (first = false));
    }, 800);
    this.hooks.changed();
    return port2;
  }

  private rectOf(id: string): Rect | null {
    const d = screen.getAllDisplays().find((x) => String(x.id) === id);
    return d ? this.bounds(d) : null;
  }

  private bounds(d: Display): Electron.Rectangle {
    if (process.platform === 'darwin') return d.bounds; // CGEvent works in points, the same as Electron's coordinates.
    if (process.platform === 'win32') return screen.dipToScreenRect(null, d.bounds);
    const { x, y, width, height } = d.bounds;
    const k = d.scaleFactor;
    return { x: x * k, y: y * k, width: width * k, height: height * k };
  }

  setDisplay(id: string): void {
    const rect = this.rectOf(id);
    if (!rect) return;
    this.displayId = id;
    if (this.own?.port) {
      this.own.injector.releaseAll();
      this.own.injector.setRect(rect);
    } else this.tell({ do: 'rect', rect });
    if (this.banner && !this.banner.isDestroyed()) this.place(this.banner);
  }

  writeClipboard(text: string): void {
    if (!this.peer || !settings().clipboard) return;
    this.lastClip = text;
    void clipboard.writeText(text);
  }

  end(): void {
    if (!this.peer) return;
    this.tell({ do: 'end' });
    this.cursor?.kill();
    this.cursor = null;
    if (this.own?.port) {
      this.own.port.close();
      this.own.port = null;
      this.own.injector.releaseAll();
    }
    this.peer = null;
    this.refused = false;
    if (this.signTimer) clearInterval(this.signTimer);
    this.signTimer = null;
    this.displayId = null;
    if (this.clipTimer) clearInterval(this.clipTimer);
    if (this.blocker !== null) powerSaveBlocker.stop(this.blocker);
    this.clipTimer = null;
    this.blocker = null;
    const b = this.banner;
    this.banner = null;
    if (b && !b.isDestroyed()) b.destroy();
    this.hooks.changed();
  }

  private small = false;
  private shaped = false;
  /** Where the sign can be seen. The window may be larger, see place(). */
  private sign: Electron.Rectangle = { x: 0, y: 0, ...FULL };
  /** Where the person dragged the sign to, as a distance from the middle of the screen. */
  private shift = 0;

  private place(win: BrowserWindow): void {
    const { workArea: a } = screen.getAllDisplays().find((x) => String(x.id) === this.displayId) ?? screen.getPrimaryDisplay();
    const { width, height } = this.small ? SMALL : FULL;
    const x = Math.round(a.x + (a.width - width) / 2 + this.shift);
    this.sign = { x: Math.max(a.x, Math.min(a.x + a.width - width, x)), y: a.y + (this.small ? 0 : 8), width, height };
    win.setBounds(this.sign);
    if (process.platform === 'darwin') return;
    // Resizing the window itself lets clicks reach what is underneath. If the system insists on a larger one, as
    // Windows does (72×39 for 72×10), cut it to shape. Leave the shape alone otherwise: an empty one makes the window ignore clicks on Linux, despite the documentation.
    const b = win.getBounds();
    const cut = b.width > width + 2 || b.height > height + 2;
    if (cut || this.shaped) win.setShape([{ x: 0, y: 0, width, height }]);
    this.shaped = cut;
  }

  private resizeSign(win: BrowserWindow, small: boolean): void {
    if (this.small === small || win.isDestroyed()) return;
    if (!this.small) {
      const { workArea: a } = screen.getDisplayMatching(win.getBounds());
      const b = win.getBounds();
      this.shift = b.x + b.width / 2 - (a.x + a.width / 2);
    }
    this.small = small;
    win.webContents.send('banner:small', small);
    this.place(win);
  }

  /** Watches the pointer instead of hover events, which windows without focus do not get on every system. It also sees the remote pointer. */
  private followPointer(win: BrowserWindow): void {
    let away = Date.now() + SIGN_MS;
    let over = 0;
    this.signTimer = setInterval(() => {
      if (win.isDestroyed()) return;
      const p = screen.getCursorScreenPoint();
      // The full-size sign can be dragged, so ask the window; the small one stays where it was put.
      const b = this.small ? this.sign : win.getBounds();
      const inside = p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height;
      over = inside ? over + 1 : 0;
      if (this.small) {
        // Rest on it for a moment: passing by on the way to a browser tab must not open it.
        if (over >= 3) {
          away = Date.now() + 2000;
          this.resizeSign(win, false);
        }
      } else if (inside) away = Math.max(away, Date.now() + 2000);
      else if (Date.now() > away) this.resizeSign(win, true);
    }, 120);
  }

  private showBanner(name: string): void {
    this.small = false;
    this.shift = 0;
    this.shaped = false;
    const win = (this.banner = new BrowserWindow({
      ...FULL, minWidth: 1, minHeight: 1, frame: false, transparent: true, resizable: false, movable: true, minimizable: false, maximizable: false,
      closable: false, fullscreenable: false, focusable: false, skipTaskbar: true, alwaysOnTop: true, hasShadow: false, show: false,
      ...(process.platform === 'darwin' ? { type: 'panel' as const } : {}),
      webPreferences: { preload: preload('prompt'), sandbox: true, contextIsolation: true },
    }));
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    this.place(win);
    win.once('ready-to-show', () => win.showInactive());
    // If the sign goes away the session must stop too: there is no hidden control.
    win.on('closed', () => this.banner === win && this.hooks.stop());
    win.webContents.on('render-process-gone', () => this.banner === win && this.hooks.stop());
    win.on('hide', () => this.banner === win && this.hooks.stop());
    void win.loadURL(pageUrl('banner', { name }));
    this.followPointer(win);
  }

  ownsBanner(sender: Electron.WebContents): boolean {
    return this.banner?.webContents === sender;
  }
}

export interface Permissions {
  /** Whether this operating system requires permissions. */
  needed: boolean;
  screen: boolean;
  input: boolean;
}

export function permissions(): Permissions {
  if (process.platform !== 'darwin') return { needed: false, screen: true, input: true };
  return {
    needed: true,
    screen: systemPreferences.getMediaAccessStatus('screen') === 'granted',
    input: systemPreferences.isTrustedAccessibilityClient(false),
  };
}

export async function requestPermission(kind: unknown): Promise<string | null> {
  if (process.platform !== 'darwin') return null;
  if (kind === 'input') {
    systemPreferences.isTrustedAccessibilityClient(true);
    return 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility';
  }
  // Call it once so macOS lists the app under Screen Recording.
  await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } }).catch(() => []);
  return 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture';
}

export const appVersion = () => app.getVersion();
