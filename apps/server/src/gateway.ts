import { Inject, Injectable } from '@nestjs/common';
import { PROTOCOL_VERSION, type ClientMessage, type ServerMessage } from '@noidesk/protocol';
import type { IncomingMessage, Server } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { CONFIG } from './auth.js';
import type { Config } from './config.js';
import { DeviceService } from './devices.js';
import { TokenStore } from './limits.js';
import { Presence, type Conn } from './presence.js';
import { isUuid } from './validate.js';

interface Session {
  id: string;
  viewer: number;
  viewerDevice: string;
  host: number;
  hostDevice: string;
}

/**
 * Chuyển tin bắt tay giữa hai thiết bị cùng tài khoản. Máy chủ không đọc được hình hay phím:
 * chúng đi thẳng giữa hai máy qua WebRTC, hoặc qua TURN ở dạng đã mã hoá.
 */
@Injectable()
export class Gateway {
  private readonly sessions = new Map<string, Session>();
  private nextId = 1;
  private wss?: WebSocketServer;
  private timer?: NodeJS.Timeout;

  constructor(
    @Inject(Presence) private readonly presence: Presence,
    @Inject(DeviceService) private readonly devices: DeviceService,
    @Inject(TokenStore) private readonly tokens: TokenStore,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  attach(server: Server): void {
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
    server.on('upgrade', (req, socket, head) => {
      if (new URL(req.url ?? '/', 'http://x').pathname !== '/ws' || !this.originOk(req)) {
        socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
        return;
      }
      this.wss!.handleUpgrade(req, socket, head, (ws) => this.accept(ws));
    });
    const alive = new WeakSet<WebSocket>();
    this.wss.on('connection', (ws: WebSocket) => {
      alive.add(ws);
      ws.on('pong', () => alive.add(ws));
    });
    this.timer = setInterval(() => {
      for (const ws of this.wss!.clients) {
        if (!alive.has(ws)) ws.terminate();
        else {
          alive.delete(ws);
          ws.ping();
        }
      }
    }, 20_000);
  }

  close(): void {
    clearInterval(this.timer);
    for (const ws of this.wss?.clients ?? []) ws.terminate();
    this.wss?.close();
  }

  private originOk(req: IncomingMessage): boolean {
    const origin = req.headers.origin;
    if (!origin) return true; // App gốc và công cụ dòng lệnh không gửi Origin.
    if (this.config.allowedOrigins.includes(origin)) return true;
    try {
      return new URL(origin).host === req.headers.host;
    } catch {
      return false;
    }
  }

  private accept(ws: WebSocket): void {
    this.wss!.emit('connection', ws);
    let conn: Conn | null = null;
    let busy = Promise.resolve();
    let budget = 400;
    let endReason = 'disconnected';
    const refill = setInterval(() => (budget = 400), 10_000);
    const giveUp = setTimeout(() => ws.close(4001, 'auth timeout'), 10_000);
    const send = (m: ServerMessage) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(m));

    ws.on('error', () => ws.terminate());
    ws.on('message', (data, binary) => {
      if (binary || --budget < 0) return ws.close(4008, 'too many messages');
      let m: ClientMessage;
      try {
        m = JSON.parse(data.toString()) as ClientMessage;
        if (!m || typeof m !== 'object') throw new Error();
      } catch {
        return ws.close(4000, 'bad message');
      }
      // Xử lý lần lượt để tin bắt tay không đảo thứ tự.
      busy = busy.then(async () => {
        if (conn) return this.handle(conn, m);
        if (m.t !== 'auth') return ws.close(4001, 'auth first');
        if (m.v !== PROTOCOL_VERSION) {
          send({ t: 'error', code: 'unsupported_version' });
          return ws.close(4010, 'unsupported version');
        }
        const info = typeof m.token === 'string' ? this.tokens.check(m.token) : null;
        const device = info && (await this.devices.row(info.accountId, info.deviceId));
        if (!info || !device || device.status === 'revoked') return ws.close(4001, 'unauthorized');
        if (ws.readyState !== ws.OPEN) return;
        clearTimeout(giveUp);
        const role = m.role === 'host' && device.status === 'approved' && device.can_host ? 'host' : 'ui';
        conn = { id: this.nextId++, accountId: info.accountId, deviceId: device.id, role, wantsHost: m.role === 'host' && device.can_host, send, close: (code, r) => {
          endReason = r;
          ws.close(code, r);
          // Không chờ một máy đã bị thu hồi đóng kết nối cho đúng phép.
          setTimeout(() => ws.terminate(), 500).unref();
        } };
        this.presence.add(conn);
        send({ t: 'ready' });
        await this.devices.touch(device.id);
        this.devices.changed(info.accountId);
      }).catch((e: unknown) => {
        console.error('gateway:', e instanceof Error ? e.message : e);
        ws.close(1011, 'internal');
      });
    });
    ws.on('close', () => {
      clearTimeout(giveUp);
      clearInterval(refill);
      void busy.then(async () => {
        if (!conn) return;
        this.presence.remove(conn.id);
        for (const s of [...this.sessions.values()]) if (s.viewer === conn.id || s.host === conn.id) await this.end(s, conn.id, endReason);
        await this.devices.touch(conn.deviceId);
        this.devices.changed(conn.accountId);
      }).catch((e: unknown) => console.error('gateway close:', e));
    });
  }

  private async handle(c: Conn, m: ClientMessage): Promise<void> {
    switch (m.t) {
      case 'ping':
        return c.send({ t: 'pong' });
      case 'session.open': {
        if (!isUuid(m.sessionId) || !isUuid(m.hostId)) return c.send({ t: 'error', code: 'invalid' });
        const err = (code: string) => c.send({ t: 'error', code, sessionId: m.sessionId });
        const me = await this.devices.row(c.accountId, c.deviceId);
        if (me?.status !== 'approved') return err('device_pending');
        const target = await this.devices.row(c.accountId, m.hostId);
        const host = target?.status === 'approved' ? this.presence.host(m.hostId) : undefined;
        if (!host || host.accountId !== c.accountId) return err('host_offline');
        if (host.deviceId === c.deviceId) return err('same_device');
        if (this.sessions.has(m.sessionId)) return err('invalid');
        this.sessions.set(m.sessionId, { id: m.sessionId, viewer: c.id, viewerDevice: c.deviceId, host: host.id, hostDevice: host.deviceId });
        await this.devices.openSession(c.accountId, m.sessionId, host.deviceId, c.deviceId);
        return host.send({ t: 'session.incoming', sessionId: m.sessionId, from: c.deviceId });
      }
      case 'signal': {
        const s = this.sessions.get(m.sessionId);
        if (!s || typeof m.body !== 'string' || typeof m.sig !== 'string') return;
        const to = s.viewer === c.id ? s.host : s.host === c.id ? s.viewer : null;
        if (to === null) return;
        this.presence.get(to)?.send({ t: 'signal', sessionId: s.id, from: c.deviceId, body: m.body, sig: m.sig });
        return;
      }
      case 'session.end': {
        const s = this.sessions.get(m.sessionId);
        if (s && (s.viewer === c.id || s.host === c.id)) await this.end(s, c.id, String(m.reason ?? 'ended').slice(0, 40));
        return;
      }
      default:
        return c.send({ t: 'error', code: 'invalid' });
    }
  }

  private async end(s: Session, by: number, reason: string): Promise<void> {
    if (!this.sessions.delete(s.id)) return;
    this.presence.get(s.viewer === by ? s.host : s.viewer)?.send({ t: 'session.ended', sessionId: s.id, reason });
    await this.devices.closeSession(s.id, reason);
  }
}
