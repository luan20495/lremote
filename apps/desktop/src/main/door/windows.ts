/** Which window asked for which port, so that a port never outlives the session it was opened for. */
import type { Opened } from './door.js';

interface Socket { address: string; port: number }
export interface Window {
  isDestroyed(): boolean;
  once(event: 'destroyed' | 'render-process-gone', f: () => void): unknown;
}
interface Door {
  open(mine: Socket[]): Promise<Opened | null>;
  close(inner: number): Promise<void>;
}

export class WindowPorts<W extends Window> {
  private readonly windows = new Map<W, Set<number>>();
  constructor(private readonly door: Door) {}

  /** `allowed` is asked again once the router has answered: the session may have ended meanwhile. */
  async open(w: W, mine: Socket[], most: number, allowed: () => boolean): Promise<Opened | null> {
    // A window holds one session, and for a moment also the port of the route before.
    if ((this.windows.get(w)?.size ?? 0) >= most) return null;
    const got = await this.door.open(mine);
    if (!got) return null;
    if (w.isDestroyed() || !allowed()) {
      await this.door.close(got.inner);
      return null;
    }
    if (!this.windows.has(w)) {
      this.windows.set(w, new Set());
      // A window that is closed or breaks down cannot give its ports back itself.
      const gone = () => {
        this.windows.get(w)?.forEach((p) => void this.door.close(p));
        this.windows.delete(w);
      };
      w.once('destroyed', gone);
      w.once('render-process-gone', gone);
    }
    this.windows.get(w)!.add(got.inner);
    return got;
  }
  /** Needs no permission: the session may be over already, and a window closes only what it opened itself. */
  async close(w: W, inner: number): Promise<void> {
    if (this.windows.get(w)?.delete(inner)) await this.door.close(inner);
  }
}
