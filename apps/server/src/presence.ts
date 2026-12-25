import { Injectable } from '@nestjs/common';
import type { ServerMessage } from '@lremote/protocol';

export interface Conn {
  id: number;
  accountId: string;
  deviceId: string;
  role: 'ui' | 'host';
  /** The app asked to receive control, but its device was still pending when it connected. */
  wantsHost: boolean;
  /** It counts its TURN traffic. */
  meters: boolean;
  /** The device was approved when it connected, or has been since. */
  approved: boolean;
  /** Where it connects from, for the history. */
  place: string | null;
  /** Cloudflare's door, see access.ts: until when a browser on this connection may start sessions. */
  passUntil: number;
  send(m: ServerMessage): void;
  close(code: number, reason: string): void;
}

/** Who is connected to the server. In memory, since it only holds while this server runs. */
@Injectable()
export class Presence {
  private readonly conns = new Map<number, Conn>();
  /** Called when a device is revoked, connected or not. */
  onRevoked: (deviceId: string) => void = () => {};

  add(c: Conn): void {
    // One receiving side per machine: a new connection replaces the old one after a dropped network.
    if (c.role === 'host') for (const o of this.conns.values()) if (o.deviceId === c.deviceId && o.role === 'host') o.close(4009, 'replaced');
    this.conns.set(c.id, c);
  }
  /** Just approved: allow control at once, without reconnecting. */
  promote(deviceId: string): void {
    for (const c of this.conns.values()) {
      if (c.deviceId !== deviceId) continue;
      c.approved = true;
      if (c.wantsHost) c.role = 'host';
    }
  }
  remove(id: number): void {
    this.conns.delete(id);
  }
  get(id: number): Conn | undefined {
    return this.conns.get(id);
  }
  host(deviceId: string): Conn | undefined {
    let found: Conn | undefined;
    for (const c of this.conns.values()) if (c.deviceId === deviceId && c.role === 'host') found = c;
    return found;
  }
  of(deviceId: string): { online: boolean; hosting: boolean } {
    let online = false;
    let hosting = false;
    for (const c of this.conns.values()) {
      if (c.deviceId !== deviceId) continue;
      online = true;
      if (c.role === 'host') hosting = true;
    }
    return { online, hosting };
  }
  toAccount(accountId: string, m: ServerMessage): void {
    for (const c of this.conns.values()) if (c.accountId === accountId) c.send(m);
  }
  /** Not to devices that still wait for approval, nor to the one that did it. */
  alert(accountId: string, except: string | null, m: ServerMessage): void {
    for (const c of this.conns.values()) if (c.accountId === accountId && c.approved && c.deviceId !== except) c.send(m);
  }
  toDevice(deviceId: string, m: ServerMessage): void {
    for (const c of this.conns.values()) if (c.deviceId === deviceId) c.send(m);
  }
  kick(deviceId: string): void {
    this.onRevoked(deviceId);
    for (const c of [...this.conns.values()]) {
      if (c.deviceId !== deviceId) continue;
      c.send({ t: 'signed-out' });
      c.close(4003, 'revoked');
    }
  }
}
