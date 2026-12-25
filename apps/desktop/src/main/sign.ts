import { BrowserWindow, screen } from 'electron';
import { pageUrl, preload } from './windows.js';

/** The sign shows the name for this long, then shrinks so it does not cover what people work on. */
const SIGN_MS = 5000;
const FULL = { width: 460, height: 44 };
const SMALL = { width: 72, height: 10 };

/** The red sign on one display, with the names of all who control this machine. */
export class Sign {
  private readonly win: BrowserWindow;
  private timer: NodeJS.Timeout | null = null;
  /** Stays at its full size until then. */
  private away = 0;
  private closed = false;

  /** `gone` is called when the sign goes away for any reason but close(): there is no hidden control. */
  constructor(readonly displayId: string, private names: string, gone: () => void) {
    const win = (this.win = new BrowserWindow({
      ...FULL, minWidth: 1, minHeight: 1, frame: false, transparent: true, resizable: false, movable: true, minimizable: false, maximizable: false,
      closable: false, fullscreenable: false, focusable: false, skipTaskbar: true, alwaysOnTop: true, hasShadow: false, show: false,
      ...(process.platform === 'darwin' ? { type: 'panel' as const } : {}),
      webPreferences: { preload: preload('prompt'), sandbox: true, contextIsolation: true },
    }));
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    this.place();
    win.once('ready-to-show', () => win.showInactive());
    const lost = () => !this.closed && gone();
    win.on('closed', lost);
    win.webContents.on('render-process-gone', lost);
    win.on('hide', lost);
    // The names may change while the page loads.
    win.webContents.once('did-finish-load', () => win.webContents.send('banner:names', this.names));
    void win.loadURL(pageUrl('banner', { name: names }));
    this.followPointer();
    this.open();
  }

  /** Someone came or went. Shows itself in full again when there is a new name. */
  setNames(names: string, more: boolean): void {
    this.names = names;
    if (this.win.isDestroyed()) return;
    this.win.webContents.send('banner:names', names);
    if (more) this.open();
  }
  private open(): void {
    this.away = Date.now() + SIGN_MS;
    this.resize(false);
  }
  owns(sender: Electron.WebContents): boolean {
    return !this.win.isDestroyed() && this.win.webContents === sender;
  }
  close(): void {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    if (!this.win.isDestroyed()) this.win.destroy();
  }

  private small = false;
  private shaped = false;
  /** Where the sign can be seen. The window may be larger, see place(). */
  private seen: Electron.Rectangle = { x: 0, y: 0, ...FULL };
  /** Where the person dragged the sign to, as a distance from the middle of the screen. */
  private shift = 0;

  /** Puts it where its display is now. */
  place(): void {
    const { win } = this;
    if (win.isDestroyed()) return;
    const { workArea: a } = screen.getAllDisplays().find((x) => String(x.id) === this.displayId) ?? screen.getPrimaryDisplay();
    const { width, height } = this.small ? SMALL : FULL;
    const x = Math.round(a.x + (a.width - width) / 2 + this.shift);
    this.seen = { x: Math.max(a.x, Math.min(a.x + a.width - width, x)), y: a.y + (this.small ? 0 : 8), width, height };
    win.setBounds(this.seen);
    if (process.platform === 'darwin') return;
    // Resizing the window itself lets clicks reach what is underneath. If the system insists on a larger one, as
    // Windows does (72×39 for 72×10), cut it to shape. Leave the shape alone otherwise: an empty one makes the window ignore clicks on Linux, despite the documentation.
    const b = win.getBounds();
    const cut = b.width > width + 2 || b.height > height + 2;
    if (cut || this.shaped) win.setShape([{ x: 0, y: 0, width, height }]);
    this.shaped = cut;
  }

  private resize(small: boolean): void {
    const { win } = this;
    if (this.small === small || win.isDestroyed()) return;
    if (!this.small) {
      const { workArea: a } = screen.getDisplayMatching(win.getBounds());
      const b = win.getBounds();
      this.shift = b.x + b.width / 2 - (a.x + a.width / 2);
    }
    this.small = small;
    win.webContents.send('banner:small', small);
    this.place();
  }

  /** Watches the pointer instead of hover events, which windows without focus do not get on every system. It also sees the remote pointer. */
  private followPointer(): void {
    const { win } = this;
    let over = 0;
    this.timer = setInterval(() => {
      if (win.isDestroyed()) return;
      const p = screen.getCursorScreenPoint();
      // The full-size sign can be dragged, so ask the window; the small one stays where it was put.
      const b = this.small ? this.seen : win.getBounds();
      const inside = p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height;
      over = inside ? over + 1 : 0;
      if (this.small) {
        // Rest on it for a moment: passing by on the way to a browser tab must not open it.
        if (over >= 3) {
          this.away = Date.now() + 2000;
          this.resize(false);
        }
      } else if (inside) this.away = Math.max(this.away, Date.now() + 2000);
      else if (Date.now() > this.away) this.resize(true);
    }, 120);
  }
}
