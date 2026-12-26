/** The switch for the router and the ports of the windows that asked for one. */
import { app, ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { saveSettings, settings } from '../settings.js';
import { RouterDoor, type Kept } from './door.js';
import { WindowPorts } from './windows.js';

const file = () => join(app.getPath('userData'), 'router-ports.json');
const isPort = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 1023 && (v as number) < 65536;
const memory = {
  read(): Kept[] {
    try {
      return (JSON.parse(readFileSync(file(), 'utf8')) as (Partial<Kept> | null)[]).flatMap((k) => (typeof k?.router === 'string' && isPort(k.outer) ? [{ router: k.router, outer: k.outer }] : [])).slice(-20);
    } catch {
      return [];
    }
  },
  write(all: Kept[]): void {
    try {
      writeFileSync(file(), JSON.stringify(all), { mode: 0o600 });
    } catch (e) {
      console.warn('router ports:', (e as Error).message);
    }
  },
};

export class DoorService {
  private readonly door: RouterDoor;
  private readonly ports: WindowPorts<WebContents>;

  /** `allowed`: whether this window is one of the app's own that hold a session. */
  constructor(changed: () => void, allowed: (e: IpcMainInvokeEvent) => boolean, most: (w: WebContents) => number) {
    this.door = new RouterDoor({ changed, memory });
    this.ports = new WindowPorts(this.door);
    const of = (e: IpcMainInvokeEvent) => {
      if (!allowed(e)) throw new Error('not allowed');
      return e.sender;
    };
    ipcMain.handle('door:open', async (e, mine: unknown) => {
      const w = of(e);
      if (!settings().door || !Array.isArray(mine)) return null;
      const sockets = (mine as ({ address?: unknown; port?: unknown } | null)[]).slice(0, 20).flatMap((m) => (typeof m?.address === 'string' && isPort(m.port) ? [{ address: m.address, port: m.port }] : []));
      return this.ports.open(w, sockets, most(w), () => !w.isDestroyed() && allowed(e));
    });
    ipcMain.handle('door:close', (e, inner: unknown) => (isPort(inner) ? this.ports.close(e.sender, inner) : undefined));
  }

  get state(): RouterDoor['state'] {
    return this.door.state;
  }
  /** Asks again where the last answer may be out of date: Wi-Fi often comes up after the app. */
  lookAgain(): void {
    if (settings().door && ['no-router', 'silent'].includes(this.state.is)) void this.door.on().catch(() => undefined);
  }
  start(): void {
    setTimeout(() => this.lookAgain(), 60_000).unref();
    void (settings().door ? this.door.on() : this.door.clean()).catch((e: unknown) => console.warn('router:', e));
  }
  async set(on: boolean): Promise<void> {
    saveSettings({ door: on });
    await (on ? this.door.on() : this.door.off());
  }
  /** The app closes. False: nothing to wait for. */
  end(): Promise<void> | false {
    return this.door.holdsPorts && this.door.off();
  }
}
