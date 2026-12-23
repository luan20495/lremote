import { Inject, Injectable } from '@nestjs/common';
import { PROTOCOL_VERSION, type ClientMessage, type ServerMessage } from '@noidesk/protocol';
import type { Request, Response } from 'express';
import { randomBytes } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { CONFIG } from './auth.js';
import type { Config } from './config.js';
import { DeviceService, type DeviceRow } from './devices.js';
import { fail, RateLimiter, TokenStore } from './limits.js';
import { limitKey, upgradeAddress } from './origin.js';
import { Presence, type Conn } from './presence.js';
import { isUuid } from './validate.js';

type Side = 'viewer' | 'host';
interface Who {
  accountId: string;
  device: DeviceRow;
}
interface Session {
  id: string;
  /** The connection serving each side; null while that side is offline and may still come back. */
  viewer: number | null;
  viewerDevice: string;
  host: number | null;
  hostDevice: string;
  /** Messages that arrived while a side was offline, delivered when it returns. */
  waiting: Record<Side, ServerMessage[]>;
  timer: Partial<Record<Side, NodeJS.Timeout>>;
}
/** Wi-Fi to 4G, sleep and wake: wait this long before treating a side as gone. */
const GRACE_MS = 45_000;
/** Sockets that have not signed in yet. Strangers can open these, so there is a ceiling. */
const MAX_STRANGERS = 200;

/**
 * Passes handshake messages between two devices of the same account. The server cannot read frames or keys:
 * they go straight between the machines over WebRTC, or through TURN in encrypted form.
 */
@Injectable()
export class Gateway {
  private readonly sessions = new Map<string, Session>();
  private nextId = 1;
  private strangers = 0;
  private wss?: WebSocketServer;
  private timer?: NodeJS.Timeout;
  /** Message links over HTTPS, by a secret key known only to whoever opened the link. */
  private readonly channels = new Map<string, { receive(m: unknown): void; close(): void }>();

  constructor(
    @Inject(Presence) private readonly presence: Presence,
    @Inject(DeviceService) private readonly devices: DeviceService,
    @Inject(TokenStore) private readonly tokens: TokenStore,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  /** Serves WebSocket on one more listener. */
  listen(server: Server): void {
    server.on('upgrade', (req, socket, head) => {
      // Node leaves the socket unguarded during an upgrade; a reset here must not stop the server.
      socket.on('error', () => socket.destroy());
      if (new URL(req.url ?? '/', 'http://x').pathname !== '/ws' || !this.originOk(req)) {
        socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
        return;
      }
      try {
        this.limiter.hit(`ws:${limitKey(upgradeAddress(req, this.config.trustProxy))}`, 300 * this.config.ipLimitScale, 900_000);
        if (this.strangers >= MAX_STRANGERS) throw new Error();
      } catch {
        socket.end('HTTP/1.1 429 Too Many Requests\r\n\r\n');
        return;
      }
      this.wss!.handleUpgrade(req, socket, head, (ws) => this.accept(ws));
    });
  }

  start(): void {
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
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
    for (const c of [...this.channels.values()]) c.close();
  }

  /**
   * Fallback message link for browsers that cannot open a WebSocket: Safari often refuses wss with a self-signed
   * certificate even after the person accepted the page, and some proxies block WebSocket. Viewers only.
   */
  async openChannel(req: Request, res: Response): Promise<void> {
    this.limiter.hit(`channel:${limitKey(req.ip)}`, 300 * this.config.ipLimitScale, 900_000);
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    const who = await this.identify(token);
    if (!who) throw fail(401, 'unauthorized', 'Cần đăng nhập lại.');
    if (res.destroyed) return;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'x-accel-buffering': 'no' });
    const key = randomBytes(24).toString('base64url');
    const write = (m: unknown) => !res.writableEnded && res.write(`data: ${JSON.stringify(m)}\n\n`);
    let endReason = 'disconnected';
    let budget = 400;
    const refill = setInterval(() => (budget = 400), 10_000);
    const close = () => res.end();
    let silent = setTimeout(close, 45_000);
    const conn = this.conn(who, 'ui', write, (_code, reason) => {
      endReason = reason;
      write({ t: 'closed', reason });
      close();
    });
    // Presence first; every message, and leaving too, queues behind it.
    write({ t: 'channel', key });
    let busy = this.enter(conn).catch((e: unknown) => {
      console.error('channel:', e instanceof Error ? e.message : e);
      close();
    });
    this.channels.set(key, {
      close,
      receive: (m) => {
        clearTimeout(silent);
        silent = setTimeout(close, 45_000);
        if (--budget < 0 || !m || typeof m !== 'object') return close();
        busy = busy.then(() => this.handle(conn, m as ClientMessage)).catch((e: unknown) => {
          console.error('channel:', e instanceof Error ? e.message : e);
          close();
        });
      },
    });
    res.on('close', () => {
      clearInterval(refill);
      clearTimeout(silent);
      this.channels.delete(key);
      void busy.then(() => this.leave(conn, endReason)).catch((e: unknown) => console.error('channel close:', e));
    });
  }

  /** Upstream messages of an HTTPS link. The key stands in for the token and dies with the link. */
  receive(body: unknown): boolean {
    const b = body as { key?: unknown; messages?: unknown } | null;
    const ch = typeof b?.key === 'string' ? this.channels.get(b.key) : undefined;
    if (!ch || !Array.isArray(b!.messages) || b!.messages.length > 200) return false;
    for (const m of b!.messages) ch.receive(m);
    return true;
  }

  private async identify(token: unknown): Promise<Who | null> {
    const info = typeof token === 'string' ? this.tokens.check(token) : null;
    const device = info && (await this.devices.row(info.accountId, info.deviceId));
    return info && device && device.status !== 'revoked' ? { accountId: info.accountId, device } : null;
  }

  private conn(who: Who, asked: unknown, send: Conn['send'], close: Conn['close']): Conn {
    const wantsHost = asked === 'host' && who.device.can_host;
    return { id: this.nextId++, accountId: who.accountId, deviceId: who.device.id, role: wantsHost && who.device.status === 'approved' ? 'host' : 'ui', wantsHost, send, close };
  }

  private async enter(c: Conn): Promise<void> {
    this.presence.add(c);
    c.send({ t: 'ready' });
    await this.devices.touch(c.deviceId);
    this.devices.changed(c.accountId);
  }

  private async leave(c: Conn, reason: string): Promise<void> {
    this.presence.remove(c.id);
    for (const s of [...this.sessions.values()]) {
      const side: Side | null = s.viewer === c.id ? 'viewer' : s.host === c.id ? 'host' : null;
      if (!side) continue;
      s[side] = null;
      if (reason === 'revoked') await this.end(s, side, 'revoked');
      else s.timer[side] = setTimeout(() => void this.end(s, side, 'disconnected').catch(() => undefined), GRACE_MS).unref();
    }
    await this.devices.touch(c.deviceId);
    this.devices.changed(c.accountId);
  }

  private originOk(req: IncomingMessage): boolean {
    const origin = req.headers.origin;
    if (!origin) return true; // Native apps and command-line tools send no Origin.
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
    this.strangers++;
    let stranger = true;
    const met = () => {
      if (stranger) this.strangers--;
      stranger = false;
    };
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
      // One at a time, so handshake messages keep their order.
      busy = busy.then(async () => {
        if (conn) return this.handle(conn, m);
        if (m.t !== 'auth') return ws.close(4001, 'auth first');
        if (m.v !== PROTOCOL_VERSION) {
          send({ t: 'error', code: 'unsupported_version' });
          return ws.close(4010, 'unsupported version');
        }
        const who = await this.identify(m.token);
        if (!who) return ws.close(4001, 'unauthorized');
        if (ws.readyState !== ws.OPEN) return;
        clearTimeout(giveUp);
        met();
        conn = this.conn(who, m.role, send, (code, r) => {
          endReason = r;
          ws.close(code, r);
          // Do not wait for a revoked machine to close the connection politely.
          setTimeout(() => ws.terminate(), 500).unref();
        });
        await this.enter(conn);
      }).catch((e: unknown) => {
        console.error('gateway:', e instanceof Error ? e.message : e);
        ws.close(1011, 'internal');
      });
    });
    ws.on('close', () => {
      met();
      clearTimeout(giveUp);
      clearInterval(refill);
      void busy.then(() => (conn ? this.leave(conn, endReason) : undefined)).catch((e: unknown) => console.error('gateway close:', e));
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
        this.sessions.set(m.sessionId, { id: m.sessionId, viewer: c.id, viewerDevice: c.deviceId, host: host.id, hostDevice: host.deviceId, waiting: { viewer: [], host: [] }, timer: {} });
        await this.devices.openSession(c.accountId, m.sessionId, host.deviceId, c.deviceId);
        return host.send({ t: 'session.incoming', sessionId: m.sessionId, from: c.deviceId });
      }
      case 'session.resume': {
        if (!isUuid(m.sessionId)) return c.send({ t: 'error', code: 'invalid' });
        const s = this.sessions.get(m.sessionId);
        // Only the session's own device may take its place back.
        const side: Side | null = s?.viewerDevice === c.deviceId ? 'viewer' : s?.hostDevice === c.deviceId && c.role === 'host' ? 'host' : null;
        if (!s || !side) return c.send({ t: 'session.ended', sessionId: m.sessionId, reason: 'disconnected' });
        s[side] = c.id;
        clearTimeout(s.timer[side]);
        for (const w of s.waiting[side].splice(0)) c.send(w);
        return;
      }
      case 'signal': {
        const s = this.sessions.get(m.sessionId);
        if (!s || typeof m.body !== 'string' || typeof m.sig !== 'string') return;
        const to: Side | null = s.viewer === c.id ? 'host' : s.host === c.id ? 'viewer' : null;
        if (!to) return;
        const out: ServerMessage = { t: 'signal', sessionId: s.id, from: c.deviceId, body: m.body, sig: m.sig };
        const id = s[to];
        if (id !== null) this.presence.get(id)?.send(out);
        else if (s.waiting[to].length < 100) s.waiting[to].push(out);
        return;
      }
      case 'session.end': {
        const s = this.sessions.get(m.sessionId);
        const side: Side | null = s?.viewer === c.id ? 'viewer' : s?.host === c.id ? 'host' : null;
        if (s && side) await this.end(s, side, String(m.reason ?? 'ended').slice(0, 40));
        return;
      }
      default:
        return c.send({ t: 'error', code: 'invalid' });
    }
  }

  private async end(s: Session, by: Side, reason: string): Promise<void> {
    if (!this.sessions.delete(s.id)) return;
    clearTimeout(s.timer.viewer);
    clearTimeout(s.timer.host);
    const other = by === 'viewer' ? s.host : s.viewer;
    if (other !== null) this.presence.get(other)?.send({ t: 'session.ended', sessionId: s.id, reason });
    await this.devices.closeSession(s.id, reason);
  }
}
