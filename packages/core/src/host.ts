import type { DisplayInfo, Grant, HostControl, InputEvent, ServerMessage } from '@lremote/protocol';
import type { LRemoteClient } from './client.js';
import type { AskDoor } from './door.js';
import { Emitter } from './emitter.js';
import type { FileSink, FileSource } from './file-link.js';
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
  /** Whether every session starts with the question who is there. Missing: no. */
  asksWho?(publicKey: string, knows: boolean): Promise<boolean>;
  /** A place for one more controlling device. Changes nothing that anyone could see before its begin(). */
  seat(p: { id: string; name: string }): HostSeat;
  canInput(): Promise<boolean>;
  clipboardEnabled(): Promise<boolean>;
  writeClipboard(text: string): void;
  /** Files in both directions. A controlling device never names a path here: it adds new files to one folder, and it gets what a person chose on this screen. */
  files?: {
    enabled(): Promise<boolean>;
    accept(name: string, size: number, from: string): Promise<FileSink>;
    /** Opens a window to choose files, in the picture. null: one is open already. */
    pick(to: { id: string; name: string }): Promise<FileSource[] | null>;
  };
  locked?(): Promise<boolean>;
}

/** What one controlling device has on this machine. Several sit side by side, and none may disturb another. */
export interface HostSeat {
  /** Throws if screen recording is not permitted yet. */
  capture(displayId: string, fps: number): Promise<MediaStream>;
  /** A second capture of the same screen on a thread of its own, for screens that one alone cannot follow. null or missing: not here. */
  second?(displayId: string, fps: number): Promise<MediaStream | null>;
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
/** A connection that breaks off comes back by itself, and nobody should have to scan again for that. */
const RETURN_MS = 10 * 60_000;

/** The side that receives control, from several devices of the account at the same time. */
export class HostAgent extends Emitter<Events> {
  sessions: HostSession[] = [];
  /** @internal */
  readonly relay = new RelayBudget();
  /** Devices whose session broke off, and until when they may come back without being asked again. */
  private readonly brokeOff = new Map<string, number>();
  /** @internal */
  mayReturn = (deviceId: string) => Date.now() < (this.brokeOff.get(deviceId) ?? 0);
  /** @internal */
  askAgain = (deviceId: string) => void this.brokeOff.delete(deviceId);

  constructor(
    readonly client: LRemoteClient,
    readonly bridge: HostBridge,
    readonly opts: { platform: string; rtc?: RTCConfiguration; /** See door.ts. */ door?: AskDoor },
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
    if (!id) this.brokeOff.clear();
    for (const s of [...this.sessions]) if (!id || s.id === id) s.end(reason);
  }
  /** Something was copied on this machine, or `from` put it into the clipboard here. */
  pushClipboard(text: string, from?: HostSession): void {
    for (const s of this.sessions) if (s !== from) s.sendClipboard(text);
  }
  async refreshInfo(): Promise<void> {
    await Promise.all(this.sessions.flatMap((s) => [s.sendInfo(), s.files?.hello()]));
  }
  /**
   * The relay's limits are for this machine, not for each session: what the plan allows one is divided among all that
   * use the relay now. Sessions that nobody uses leave most of their part to the others.
   * @internal
   */
  shareRelay(): void {
    const sum = this.sessions.reduce((n, s) => n + s.relayWeight, 0);
    for (const s of this.sessions) s.setRelayShare(sum ? s.relayWeight / sum : 1);
  }
  /** @internal */
  changed(): void {
    this.emit('active', this.sessions.flatMap((s) => (s.active ? [{ name: s.peerName, deviceId: s.peerId }] : [])));
  }
  /** @internal A try to come back that failed before it began neither uses up the ten minutes nor makes them longer. */
  closed(s: HostSession, how: 'broke-off' | 'never-began' | 'chosen'): void {
    if (how === 'broke-off') this.brokeOff.set(s.peerId, Date.now() + RETURN_MS);
    else if (how === 'chosen') this.brokeOff.delete(s.peerId);
    this.client.keep(s.id, false);
    if (!this.sessions.includes(s)) return;
    this.sessions = this.sessions.filter((x) => x !== s);
    this.shareRelay();
    if (s.active) this.changed();
  }
}
