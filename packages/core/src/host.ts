import type { DisplayInfo, Grant, HostControl, InputEvent, ServerMessage } from '@lremote/protocol';
import type { LRemoteClient } from './client.js';
import { Emitter } from './emitter.js';
import { HostSession } from './host-session.js';
import { RelayBudget } from './relay-count.js';

/** `secure`: Windows shows the lock screen or an administrator prompt, and capture() now gives pictures of that, or no longer does. */
export type GuardNews = { key: string } | { on: boolean } | { secure: boolean };
/** Leaves out the picture when the viewer already has it. */
export type HostCursor = Omit<Extract<HostControl, { t: 'cursor' }>, 't'>;
export type Consent = 'yes' | 'denied' | 'timeout';

/** The part that depends on the operating system. The desktop app and the simulator each have one. */
export interface HostBridge {
  displays(): Promise<DisplayInfo[]>;
  consent(p: { deviceId: string; publicKey: string; name: string; code: string }): Promise<Consent>;
  /** A place for one more controlling device. Changes nothing that anyone could see before its begin(). */
  seat(p: { id: string; name: string }): HostSeat;
  canInput(): Promise<boolean>;
  clipboardEnabled(): Promise<boolean>;
  writeClipboard(text: string): void;
  locked?(): Promise<boolean>;
}

/** What one controlling device has on this machine. Several sit side by side, and none may disturb another. */
export interface HostSeat {
  /** Throws if screen recording is not permitted yet. */
  capture(displayId: string, fps: number): Promise<MediaStream>;
  /** Puts the name on the "being controlled" sign. Only from here on may input() have any effect. */
  begin(displayId: string): Promise<void>;
  /** The display that input() refers to. Releases every key this device holds. */
  setDisplay(displayId: string): Promise<void>;
  /** Releases every key this device holds, and turns the sign off when it was the last one. */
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
  /** Whether this device is trying to use a window that takes no input from the app. */
  refused?(): Promise<boolean>;
  /** Reports the shape of the pointer now and whenever it changes, until called with null or the session ends. */
  watchCursor?(report: ((c: HostCursor) => void) | null): void;
}

interface Events {
  /** The devices in control, whenever one comes or goes. */
  active: { name: string; deviceId: string }[];
}

/**
 * Devices that may control one machine at a time. Everyone gets a picture of their own, which costs processor time and
 * upload, and graphics cards encode only so many at once.
 */
export const MAX_SESSIONS = 8;

/** The side that receives control, from several devices of the account at the same time. */
export class HostAgent extends Emitter<Events> {
  sessions: HostSession[] = [];
  /** @internal */
  readonly relay = new RelayBudget();

  constructor(
    readonly client: LRemoteClient,
    readonly bridge: HostBridge,
    readonly opts: { platform: string; rtc?: RTCConfiguration },
  ) {
    super();
    client.on('message', (m) => void this.onMessage(m).catch((e: unknown) => console.error('host:', e)));
    client.on('devices', () => void this.recheck().catch(() => undefined));
    client.on('signedOut', () => this.stop('revoked'));
    client.on('network', () => this.sessions.forEach((s) => void s.restart()));
  }

  private async onMessage(m: ServerMessage): Promise<void> {
    if (m.t === 'relay.left') {
      this.relay.left = m.bytes;
      this.shareRelay();
    } else if (m.t === 'session.incoming') {
      // A closed browser tab says no goodbye, so a device that comes back takes its own place.
      this.sessions.find((s) => s.peerId === m.from)?.end('replaced');
      // Nor does a lost one keep others out for the 45 seconds it may take to return.
      if (this.sessions.length >= MAX_SESSIONS) this.sessions.find((s) => s.lost)?.end('replaced');
      if (this.sessions.length >= MAX_SESSIONS) return this.client.send({ t: 'session.end', sessionId: m.sessionId, reason: 'busy' });
      this.client.keep(m.sessionId, true);
      const s = new HostSession(this, m.sessionId, m.from);
      this.sessions.push(s);
      await s.start();
    } else if ('sessionId' in m) this.sessions.find((s) => s.id === m.sessionId)?.push(m);
  }

  /** Ends at once if a controlling device is revoked mid-session, even if it has already left the server. */
  private async recheck(): Promise<void> {
    if (!this.sessions.length) return;
    const list = await this.client.devices();
    for (const s of [...this.sessions]) if (!(await this.client.trusts(s.peerId, list))) s.end('revoked');
  }

  /** The person at the machine pressed stop. `id`: only this session. */
  stop(reason = 'host-stopped', id?: string): void {
    for (const s of [...this.sessions]) if (!id || s.id === id) s.end(reason);
  }
  /** Something was copied on this machine, or `from` put it into the clipboard here. */
  pushClipboard(text: string, from?: HostSession): void {
    for (const s of this.sessions) if (s !== from) s.sendClipboard(text);
  }
  async refreshInfo(): Promise<void> {
    await Promise.all(this.sessions.map((s) => s.sendInfo()));
  }
  /**
   * The relay's limits are for this machine, not for each session: what the plan allows one is divided among all that
   * use the relay now. Sessions that nobody uses leave most of their part to the others.
   * @internal
   */
  shareRelay(): void {
    const all = this.sessions.map((s) => s.video);
    const sum = all.reduce((n, v) => n + v.relayWeight, 0);
    for (const v of all) v.setRelayShare(this.relay.left, sum ? v.relayWeight / sum : 1);
  }
  /** @internal */
  changed(): void {
    this.emit('active', this.sessions.flatMap((s) => (s.active ? [{ name: s.peerName, deviceId: s.peerId }] : [])));
  }
  /** @internal */
  closed(s: HostSession): void {
    this.client.keep(s.id, false);
    if (!this.sessions.includes(s)) return;
    this.sessions = this.sessions.filter((x) => x !== s);
    this.shareRelay();
    if (s.active) this.changed();
  }
}
