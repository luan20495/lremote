import { APP_NAME, type Consent, type DisplayInfo, type InputEvent } from '@noidesk/core';
import { app, BrowserWindow, clipboard, desktopCapturer, ipcMain, powerSaveBlocker, screen, systemPreferences, type Display } from 'electron';
import { execFile } from 'node:child_process';
import { createBackend, Injector } from './input/index.js';
import { settings } from './settings.js';
import { pageUrl, preload } from './windows.js';

/**
 * Session state on the controlled machine. It lives in the main process because this is the only place
 * that can touch the mouse and keyboard: without a session showing its sign, every input is dropped.
 */
export class HostControl {
  private injector: Injector | null = null;
  private banner: BrowserWindow | null = null;
  private blocker: number | null = null;
  private clipTimer: NodeJS.Timeout | null = null;
  private lastClip = '';
  private peer: string | null = null;

  constructor(private readonly hooks: { stop(): void; changed(): void; clip(text: string): void }) {}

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
            width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor),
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

  begin(p: { name: string; displayId: string }): void {
    this.injector ??= new Injector(createBackend());
    this.peer = p.name;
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
  }

  private bounds(d: Display): Electron.Rectangle {
    if (process.platform === 'darwin') return d.bounds; // CGEvent works in points, the same as Electron's coordinates.
    if (process.platform === 'win32') return screen.dipToScreenRect(null, d.bounds);
    const { x, y, width, height } = d.bounds;
    const k = d.scaleFactor;
    return { x: x * k, y: y * k, width: width * k, height: height * k };
  }

  setDisplay(id: string): void {
    const d = screen.getAllDisplays().find((x) => String(x.id) === id);
    if (!d) return;
    this.displayId = id;
    this.injector?.releaseAll();
    this.injector?.setRect(this.bounds(d));
    if (this.banner && !this.banner.isDestroyed()) this.place(this.banner);
  }

  input(events: InputEvent[]): void {
    if (!this.peer || !this.injector) return;
    for (const e of events) this.injector.apply(e);
  }

  writeClipboard(text: string): void {
    if (!this.peer || !settings().clipboard) return;
    this.lastClip = text;
    void clipboard.writeText(text);
  }

  end(): void {
    if (!this.peer) return;
    this.injector?.releaseAll();
    this.peer = null;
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

  private place(win: BrowserWindow): void {
    const d = screen.getAllDisplays().find((x) => String(x.id) === this.displayId) ?? screen.getPrimaryDisplay();
    const { width, height } = win.getBounds();
    win.setBounds({ x: Math.round(d.workArea.x + (d.workArea.width - width) / 2), y: d.workArea.y + 8, width, height });
  }

  private showBanner(name: string): void {
    const win = (this.banner = new BrowserWindow({
      width: 460, height: 44, frame: false, transparent: true, resizable: false, movable: true, minimizable: false, maximizable: false,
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
