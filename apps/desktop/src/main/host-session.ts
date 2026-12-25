import { APP_NAME, type Consent, type DisplayInfo, type InputEvent } from '@lremote/core';
import { app, BrowserWindow, clipboard, desktopCapturer, ipcMain, MessageChannelMain, powerSaveBlocker, screen, systemPreferences, utilityProcess, type Display, type MessagePortMain, type UtilityProcess } from 'electron';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { createBackend, Crew, Injector, type Backend, type Rect } from './input/index.js';
import type { FromCursor } from './cursor-process.js';
import type { FromInput, ToInput } from './input-process.js';
import { settings } from './settings.js';
import { listNames } from './names.js';
import { Sign } from './sign.js';
import { DIST, pageUrl, preload } from './windows.js';

/** One controlling device. Its id is that of its session. */
interface Seat {
  name: string;
  displayId: string;
  /** It is trying to use a window that Windows keeps input away from. */
  refused: boolean;
  /** Set when the input goes through this process; see HostControl.own. */
  own: { injector: Injector; port: MessagePortMain } | null;
}

/**
 * Session state on the controlled machine. It lives in the main process, which alone opens and closes the way to
 * the mouse and keyboard: without a session showing its sign, every input is dropped.
 */
export class HostControl {
  /** Presses keys and buttons; see input-process.ts for why it is a separate process. */
  private helper: UtilityProcess | null = null;
  private helperTrusted: boolean | null = null;
  /** Used only when macOS trusts the app but not its helper. */
  private own: { backend: Backend; crew: Crew } | null = null;
  private readonly seats = new Map<string, Seat>();
  private cursor: UtilityProcess | null = null;
  /** One on every display that somebody looks at. */
  private signs: Sign[] = [];
  private blocker: number | null = null;
  private clipTimer: NodeJS.Timeout | null = null;
  private lastClip = '';

  /** `stop` without an id ends every session. */
  constructor(private readonly hooks: { stop(id?: string): void; changed(): void; clip(text: string): void; info(): void; cursor(c: FromCursor & { scale?: number }): void }) {}

  /** Call once the app is ready. */
  watchDisplays(): void {
    screen.on('display-metrics-changed', () => {
      for (const [id, s] of this.seats) this.setDisplay(id, s.displayId);
    });
    screen.on('display-removed', (_e, d) => {
      for (const [id, s] of [...this.seats]) if (s.displayId === String(d.id)) this.hooks.stop(id);
    });
  }

  /** The names of all devices in control. */
  get controlledBy(): string | null {
    return this.seats.size ? listNames([...this.seats.values()].map((s) => s.name)) : null;
  }
  refused(id: string): boolean {
    return this.seats.get(id)?.refused ?? false;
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
      else {
        const s = this.seats.get(m.seat);
        if (!s) return;
        s.refused = m.refused;
        this.hooks.info();
      }
    });
    h.on('exit', () => {
      if (this.helper !== h) return;
      this.helper = this.helperTrusted = null;
      // Nobody can click any more, so end the sessions instead of pretending. The next one starts a new helper.
      if (this.seats.size) this.hooks.stop();
    });
  }

  private tell(m: ToInput, ports: MessagePortMain[] = []): void {
    this.helper?.postMessage(m, ports);
  }

  /** Sends the shape of the pointer to hooks.cursor, for viewers that draw it themselves. */
  watchCursor(on: boolean): void {
    const wanted = on && this.seats.size > 0;
    if (wanted === !!this.cursor) return;
    this.cursor?.kill();
    this.cursor = null;
    if (!wanted) return;
    const c = (this.cursor = utilityProcess.fork(join(DIST, 'cursor-process.mjs'), [], { serviceName: `${APP_NAME} Pointer`, stdio: 'pipe' }));
    c.stderr?.on('data', (d: Buffer) => console.error('pointer:', d.toString().trim()));
    c.on('exit', () => this.cursor === c && (this.cursor = null));
    c.on('message', (m: FromCursor) => {
      if (this.cursor !== c) return;
      const shown = new Set([...this.seats.values()].map((s) => s.displayId));
      const display = shown.size === 1 ? screen.getAllDisplays().find((d) => shown.has(String(d.id))) : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      const scale = display?.scaleFactor ?? 1;
      this.hooks.cursor(m.id !== null && !('png' in m) ? { ...m, scale } : m);
    });
  }

  /** Returns the port on which the window that talks to the network sends this device's input. It never passes through this process. */
  begin(id: string, p: { name: string; displayId: string }): MessagePortMain {
    this.end(id);
    this.warmUp();
    const { port1, port2 } = new MessageChannelMain();
    const seat: Seat = { name: p.name, displayId: p.displayId, refused: false, own: null };
    this.seats.set(id, seat);
    const rect = this.rectOf(p.displayId);
    if (process.platform === 'darwin' && this.helperTrusted === false && systemPreferences.isTrustedAccessibilityClient(false)) {
      const { backend, crew } = (this.own ??= { backend: createBackend(), crew: new Crew() });
      const injector = new Injector(backend, undefined, crew);
      seat.own = { injector, port: port1 };
      if (rect) injector.setRect(rect);
      port1.on('message', (e) => this.seats.get(id) === seat && injector.apply(e.data as InputEvent));
      port1.start();
    } else this.tell({ seat: id, do: 'begin', rect, viewer: p.name }, [port1]);
    this.updateSigns(true);
    if (process.platform === 'darwin') execFile('/usr/bin/caffeinate', ['-u', '-t', '2'], () => undefined);
    if (this.seats.size === 1) this.first();
    this.hooks.changed();
    return port2;
  }

  /** The display that this device looks at. */
  display(id: string): string | undefined {
    return this.seats.get(id)?.displayId;
  }

  /** What every session needs, once for all of them. */
  private first(): void {
    this.blocker = powerSaveBlocker.start('prevent-display-sleep');
    // Send only what is copied DURING the session, not what was there before.
    let first = true;
    this.clipTimer = setInterval(() => {
      if (!settings().clipboard) return;
      void clipboard.readText().then((t) => {
        if (!this.seats.size || !t || t === this.lastClip) return;
        this.lastClip = t;
        if (!first) this.hooks.clip(t);
      }, () => undefined).finally(() => (first = false));
    }, 800);
  }

  /** `more`: a name was added. */
  private updateSigns(more = false): void {
    const names = this.controlledBy;
    const shown = new Set([...this.seats.values()].map((s) => s.displayId));
    const [keep, drop] = [this.signs.filter((s) => shown.has(s.displayId)), this.signs.filter((s) => !shown.has(s.displayId))];
    const missing = [...shown].filter((id) => !keep.some((s) => s.displayId === id));
    this.signs = [...keep, ...missing.map((id) => new Sign(id, names!, () => this.hooks.stop()))];
    for (const s of keep) s.setNames(names!, more);
    for (const s of drop) s.close();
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

  /** Lets go of everything the device holds, because it may have been meant for another place. */
  setDisplay(id: string, displayId: string): void {
    const [seat, rect] = [this.seats.get(id), this.rectOf(displayId)];
    if (!seat || !rect) return;
    seat.displayId = displayId;
    if (seat.own) {
      seat.own.injector.releaseAll();
      seat.own.injector.setRect(rect);
    } else this.tell({ seat: id, do: 'rect', rect });
    this.updateSigns();
    for (const s of this.signs) s.place();
  }

  writeClipboard(text: string): void {
    if (!this.seats.size || !settings().clipboard) return;
    this.lastClip = text;
    void clipboard.writeText(text);
  }

  /** Without an id, all of them. */
  end(id?: string): void {
    const gone = [...this.seats].filter(([x]) => !id || x === id);
    if (!gone.length) return;
    for (const [x, seat] of gone) {
      this.seats.delete(x);
      this.tell({ seat: x, do: 'end' });
      seat.own?.port.close();
      seat.own?.injector.leave();
    }
    this.updateSigns();
    if (!this.seats.size) this.last();
    this.hooks.changed();
  }

  private last(): void {
    this.watchCursor(false);
    if (this.clipTimer) clearInterval(this.clipTimer);
    if (this.blocker !== null) powerSaveBlocker.stop(this.blocker);
    this.clipTimer = null;
    this.blocker = null;
  }

  ownsSign(sender: Electron.WebContents): boolean {
    return this.signs.some((s) => s.owns(sender));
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
