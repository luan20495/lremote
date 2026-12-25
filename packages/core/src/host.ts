import type { DisplayInfo, Grant, HostControl, InputEvent, ServerMessage } from '@lremote/protocol';
import type { LRemoteClient } from './client.js';
import { Emitter } from './emitter.js';
import { HostSession } from './host-session.js';

/** `secure`: Windows shows the lock screen or an administrator prompt, and capture() now gives pictures of that, or no longer does. */
export type GuardNews = { key: string } | { on: boolean } | { secure: boolean };
/** Leaves out the picture when the viewer already has it. */
export type HostCursor = Omit<Extract<HostControl, { t: 'cursor' }>, 't'>;
export type Consent = 'yes' | 'denied' | 'timeout';

/** The part that depends on the operating system. The desktop app and the simulator each have one. */
export interface HostBridge {
  displays(): Promise<DisplayInfo[]>;
  /** Throws if screen recording is not permitted yet. */
  capture(displayId: string, fps: number): Promise<MediaStream>;
  consent(p: { deviceId: string; publicKey: string; name: string; code: string }): Promise<Consent>;
  /** Turns on the "being controlled" sign. Only from here on may input() have any effect. */
  begin(p: { name: string; displayId: string }): Promise<void>;
  setDisplay(displayId: string): Promise<void>;
  /** Releases every key and turns the sign off. */
  end(): Promise<void>;
  input(events: InputEvent[]): void;
  /**
   * Windows: a helper that also reaches administrator windows, and takes events only from viewers it knows; see guard.ts.
   * `listen` is called before begin() and reports the helper's key, and later whether it accepted the viewer.
   */
  guard?: {
    listen(fn: ((m: GuardNews) => void) | null): void;
    grant(deviceKey: string, g: Grant): void;
    pass(event: ArrayBuffer): void;
  };
  canInput(): Promise<boolean>;
  clipboardEnabled(): Promise<boolean>;
  writeClipboard(text: string): void;
  locked?(): Promise<boolean>;
  refused?(): Promise<boolean>;
  /** Reports the shape of the pointer now and whenever it changes, until called with null or the session ends. */
  watchCursor?(report: ((c: HostCursor) => void) | null): void;
}

interface Events {
  active: { name: string; deviceId: string } | null;
}

/** The side that receives control. One session at a time. */
export class HostAgent extends Emitter<Events> {
  private current: HostSession | null = null;

  constructor(
    readonly client: LRemoteClient,
    readonly bridge: HostBridge,
    readonly opts: { platform: string; rtc?: RTCConfiguration },
  ) {
    super();
    client.on('message', (m) => void this.onMessage(m).catch((e: unknown) => console.error('host:', e)));
    client.on('devices', () => void this.recheck().catch(() => undefined));
    client.on('signedOut', () => this.stop('revoked'));
    client.on('network', () => void this.current?.restart());
  }

  private async onMessage(m: ServerMessage): Promise<void> {
    if (m.t === 'relay.left') this.current?.setRelayLeft(m.bytes);
    else if (m.t === 'session.incoming') {
      // A closed browser tab says no goodbye. Do not keep people out for the 45 seconds a lost session may take to return.
      if (this.current && (this.current.peerId === m.from || this.current.lost)) this.current.end('replaced');
      if (this.current) return this.client.send({ t: 'session.end', sessionId: m.sessionId, reason: 'busy' });
      this.client.keep(m.sessionId, true);
      const s = (this.current = new HostSession(this, m.sessionId, m.from));
      await s.start();
    } else if ('sessionId' in m && this.current && m.sessionId === this.current.id) this.current.push(m);
  }

  /** Ends at once if the controlling device is revoked mid-session, even if it has already left the server. */
  private async recheck(): Promise<void> {
    const s = this.current;
    if (!s) return;
    const list = await this.client.devices();
    if (this.current === s && !(await this.client.trusts(s.peerId, list))) s.end('revoked');
  }

  /** The person at the machine pressed stop. */
  stop(reason = 'host-stopped'): void {
    this.current?.end(reason);
  }
  pushClipboard(text: string): void {
    this.current?.sendClipboard(text);
  }
  async refreshInfo(): Promise<void> {
    await this.current?.sendInfo();
  }
  /** @internal */
  closed(s: HostSession): void {
    this.client.keep(s.id, false);
    if (this.current !== s) return;
    this.current = null;
    this.emit('active', null);
  }
}
