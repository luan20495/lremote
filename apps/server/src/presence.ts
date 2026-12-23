import { Injectable } from '@nestjs/common';
import type { ServerMessage } from '@noidesk/protocol';

export interface Conn {
  id: number;
  accountId: string;
  deviceId: string;
  role: 'ui' | 'host';
  /** App xin nhận điều khiển nhưng lúc nối thì thiết bị còn chờ duyệt. */
  wantsHost: boolean;
  send(m: ServerMessage): void;
  close(code: number, reason: string): void;
}

/** Ai đang nối tới máy chủ. Trong bộ nhớ, vì chỉ đúng khi máy chủ này còn chạy. */
@Injectable()
export class Presence {
  private readonly conns = new Map<number, Conn>();

  add(c: Conn): void {
    // Mỗi máy chỉ có một phần nhận điều khiển: nối mới thay nối cũ (mạng rớt rồi nối lại).
    if (c.role === 'host') for (const o of this.conns.values()) if (o.deviceId === c.deviceId && o.role === 'host') o.close(4009, 'replaced');
    this.conns.set(c.id, c);
  }
  /** Vừa được duyệt: cho nhận điều khiển ngay, không phải nối lại. */
  promote(deviceId: string): void {
    for (const c of this.conns.values()) if (c.deviceId === deviceId && c.wantsHost) c.role = 'host';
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
  kick(deviceId: string): void {
    for (const c of [...this.conns.values()]) {
      if (c.deviceId !== deviceId) continue;
      c.send({ t: 'signed-out' });
      c.close(4003, 'revoked');
    }
  }
}
