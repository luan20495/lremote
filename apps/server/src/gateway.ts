import { Inject, Injectable } from '@nestjs/common';
import { PROTOCOL_VERSION, type ClientMessage, type ServerMessage } from '@lremote/protocol';
import type { Request, Response } from 'express';
import { randomBytes } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { Access } from './access.js';
import { webSignInOver } from './auth.js';
import { CONFIG, type Config } from './config.js';
import { DeviceService, type DeviceRow } from './devices.js';
import { fail, RateLimiter, TokenStore } from './limits.js';
import { isOutside, limitKey, networkKey, placeOf, upgradeAddress } from './origin.js';
import { Presence, type Conn } from './presence.js';
import { RelayMeter } from './relay-meter.js';
import { TurnService } from './turn.js';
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
  /** The host counts its TURN traffic. */
  meters: boolean;
  /** When it last reported any. */
  relayedAt: number;
}
/**
 * Sockets that have not signed in yet. Strangers can open these, so there is a ceiling: for each address, for each network, for all of the
 * internet together, and, with room to spare, for all including the local network.
 */
const MAX_STRANGERS = { address: 6, network: 12, outside: 150, all: 200 };
const SIGN_IN_MS = 10_000;
/** Before signing in there is one short message to send. Anything larger or more only costs the server memory. */
const STRANGER_BYTES = 4096;
const STRANGER_MESSAGES = 10;

/**
 * Passes handshake messages between two devices of the same account. The server cannot read frames or keys:
 * they go straight between the machines over WebRTC, or through TURN in encrypted form.
 */
@Injectable()
export class Gateway {
  private readonly sessions = new Map<string, Session>();
  private nextId = 1;
  private readonly strangers = new Map<string, number>();
  private strangersOutside = 0;
  private strangersAll = 0;
  private closed = false;
  private wss?: WebSocketServer;
  private timer?: NodeJS.Timeout;
  /** Message links over HTTPS, by a secret key known only to whoever opened the link. */
  private readonly channels = new Map<string, { receive(m: unknown): void; close(): void }>();

  constructor(
    @Inject(Presence) private readonly presence: Presence,
    @Inject(DeviceService) private readonly devices: DeviceService,
    @Inject(TokenStore) private readonly tokens: TokenStore,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
    @Inject(RelayMeter) private readonly meter: RelayMeter,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(TurnService) private readonly turn: TurnService,
    @Inject(Access) private readonly access: Access,
  ) {}

  /** Serves WebSocket on one more listener. */
  listen(server: Server): void {
    server.on('upgrade', (req, socket, head) => {
      // Node leaves the socket unguarded during an upgrade; a reset here must not stop the server.
      socket.on('error', () => socket.destroy());
      // Do not parse this as a URL: addresses such as // are invalid, and an error here would stop the whole server.
      if ((req.url ?? '').split('?')[0] !== '/ws' || !this.originOk(req)) {
        socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
        return;
      }
      const address = upgradeAddress(req, this.config.trustProxy);
      const [key, outside] = [limitKey(address), isOutside(req, this.config.trustProxy)];
      const network = networkKey(key);
      const full = (k: string, most: number) => (this.strangers.get(k) ?? 0) >= most * this.config.ipLimitScale;
      try {
        this.limiter.hit(`ws:${key}`, 300 * this.config.ipLimitScale, 900_000);
        if (full(key, MAX_STRANGERS.address) || full(network, MAX_STRANGERS.network) || this.strangersAll >= MAX_STRANGERS.all || (outside && this.strangersOutside >= MAX_STRANGERS.outside)) throw new Error();
      } catch {
        socket.end('HTTP/1.1 429 Too Many Requests\r\n\r\n');
        return;
      }
      this.wss!.handleUpgrade(req, socket, head, (ws) => this.accept(ws, { keys: [...new Set([key, network])], outside, place: placeOf(address, req, outside), passUntil: this.access.lasts(req) }));
    });
  }

  /** Whether TURN traffic of this device would be counted right now. */
  metered(deviceId: string): boolean {
    for (const s of this.sessions.values()) if (s.meters && (s.hostDevice === deviceId || s.viewerDevice === deviceId)) return true;
    return false;
  }

  start(): void {
    this.meter.onLimit = () => {
      for (const s of [...this.sessions.values()]) if (Date.now() - s.relayedAt < 60_000) void this.end(s, null, 'relay-limit').catch((e: unknown) => console.error('relay limit:', e));
    };
    this.presence.onRevoked = (deviceId) => {
      void this.turn.drop(deviceId);
      for (const s of [...this.sessions.values()]) {
        const side: Side | null = s.viewerDevice === deviceId ? 'viewer' : s.hostDevice === deviceId ? 'host' : null;
        if (side) void this.end(s, side, 'revoked').catch((e: unknown) => console.error('revoke:', e));
      }
    };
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
    this.closed = true;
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
    const conn = this.conn(who, 'ui', false, placeOf(req.ip, req, isOutside(req, this.config.trustProxy)), this.access.lasts(req), write, (_code, reason) => {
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

  private conn(who: Who, asked: unknown, meters: boolean, place: string, passUntil: number, send: Conn['send'], close: Conn['close']): Conn {
    const wantsHost = asked === 'host' && who.device.can_host;
    return { id: this.nextId++, accountId: who.accountId, deviceId: who.device.id, role: wantsHost && who.device.status === 'approved' ? 'host' : 'ui', wantsHost, meters, approved: who.device.status === 'approved', place, passUntil, send, close };
  }

  private async enter(c: Conn): Promise<void> {
    this.presence.add(c);
    c.send({ t: 'ready' });
    await this.devices.touch(c.deviceId);
    this.devices.changed(c.accountId);
  }

  private async leave(c: Conn, reason: string): Promise<void> {
    this.presence.remove(c.id);
    // The whole server is stopping: the sessions are taken up again when it is back.
    if (this.closed) return;
    for (const s of [...this.sessions.values()]) {
      const side: Side | null = s.viewer === c.id ? 'viewer' : s.host === c.id ? 'host' : null;
      if (!side) continue;
      s[side] = null;
      if (reason === 'revoked') await this.end(s, side, 'revoked');
      else this.expect(s, side);
    }
    await this.devices.touch(c.deviceId);
    this.devices.changed(c.accountId);
  }

  /** Gives a side that is out of reach some time to come back. */
  private expect(s: Session, side: Side): void {
    clearTimeout(s.timer[side]);
    s.timer[side] = setTimeout(() => void this.end(s, side, 'disconnected').catch(() => undefined), this.config.sessionGraceMs).unref();
  }

  /**
   * Two machines that talk directly do not need this server, so their session outlives a long loss of the link to it, or its restart.
   * Take such a session up again, or a later change of route could not be negotiated.
   */
  private async recover(c: Conn, id: string): Promise<Session | undefined> {
    const lost = await this.devices.lostSession(c.accountId, id);
    const again = this.sessions.get(id);
    if (again || !lost) return again;
    const mine: Side | null = lost.viewerId === c.deviceId ? 'viewer' : lost.hostId === c.deviceId && c.role === 'host' ? 'host' : null;
    if (!mine) return undefined;
    const s: Session = { id, viewer: null, viewerDevice: lost.viewerId, host: null, hostDevice: lost.hostId, waiting: { viewer: [], host: [] }, timer: {}, meters: mine === 'host' && c.meters, relayedAt: 0 };
    this.sessions.set(id, s);
    await this.devices.reopenSession(id);
    const other: Side = mine === 'viewer' ? 'host' : 'viewer';
    if (this.sessions.get(id) === s && s[other] === null) {
      this.expect(s, other);
      this.presence.toDevice(other === 'viewer' ? s.viewerDevice : s.hostDevice, { t: 'session.back', sessionId: id });
    }
    return s;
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

  private accept(ws: WebSocket, from: { keys: string[]; outside: boolean; place: string; passUntil: number }): void {
    this.wss!.emit('connection', ws);
    let conn: Conn | null = null;
    let busy = Promise.resolve();
    let budget = 400;
    let early = 0;
    let endReason = 'disconnected';
    const refill = setInterval(() => (budget = 400), 10_000);
    const count = (n: 1 | -1) => {
      for (const key of from.keys) {
        const left = (this.strangers.get(key) ?? 0) + n;
        if (left > 0) this.strangers.set(key, left);
        else this.strangers.delete(key);
      }
      this.strangersAll += n;
      if (from.outside) this.strangersOutside += n;
    };
    count(1);
    let stranger = true;
    const met = () => {
      if (stranger) count(-1);
      stranger = false;
    };
    // At once: a polite close would wait for an answer that such a visitor need not give, and keep the place taken.
    const giveUp = setTimeout(() => ws.terminate(), SIGN_IN_MS);
    const send = (m: ServerMessage) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(m));

    ws.on('error', () => ws.terminate());
    ws.on('message', (data, binary) => {
      if (binary || --budget < 0) return ws.close(4008, 'too many messages');
      if (!conn && (++early > STRANGER_MESSAGES || (data as Buffer).length > STRANGER_BYTES)) return ws.terminate();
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
        conn = this.conn(who, m.role, m.meters === true, from.place, from.passUntil, send, (code, r) => {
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
        if (webSignInOver(me, this.config)) return err('sign_in_again');
        if (me.platform === 'web' && c.passUntil < Date.now()) return err('access_needed');
        const target = await this.devices.row(c.accountId, m.hostId);
        const host = target?.status === 'approved' ? this.presence.host(m.hostId) : undefined;
        if (!host || host.accountId !== c.accountId) return err('host_offline');
        if (host.deviceId === c.deviceId) return err('same_device');
        if (this.sessions.has(m.sessionId)) return err('invalid');
        this.sessions.set(m.sessionId, { id: m.sessionId, viewer: c.id, viewerDevice: c.deviceId, host: host.id, hostDevice: host.deviceId, waiting: { viewer: [], host: [] }, timer: {}, meters: host.meters, relayedAt: 0 });
        await this.devices.openSession(c.accountId, m.sessionId, host.deviceId, c.deviceId, c.place);
        return host.send({ t: 'session.incoming', sessionId: m.sessionId, from: c.deviceId });
      }
      case 'session.resume': {
        if (!isUuid(m.sessionId)) return c.send({ t: 'error', code: 'invalid' });
        const s = this.sessions.get(m.sessionId) ?? (await this.recover(c, m.sessionId));
        // Only the session's own device may take its place back.
        const side: Side | null = s?.viewerDevice === c.deviceId ? 'viewer' : s?.hostDevice === c.deviceId && c.role === 'host' ? 'host' : null;
        if (!s || !side) return c.send({ t: 'session.ended', sessionId: m.sessionId, reason: 'disconnected' });
        s[side] = c.id;
        if (side === 'host') s.meters = c.meters;
        clearTimeout(s.timer[side]);
        for (const w of s.waiting[side].splice(0)) c.send(w);
        return;
      }
      case 'signal': {
        const s = this.sessions.get(m.sessionId);
        if (!s || typeof m.body !== 'string' || typeof m.sig !== 'string') return;
        const to: Side | null = s.viewer === c.id ? 'host' : s.host === c.id ? 'viewer' : null;
        if (!to) return;
        return this.pass(s, to, { t: 'signal', sessionId: s.id, from: c.deviceId, body: m.body, sig: m.sig });
      }
      case 'relay': {
        // The session may be over already; its last bytes still count.
        if (c.role !== 'host' || !Number.isSafeInteger(m.bytes) || m.bytes <= 0) return;
        const s = this.sessions.get(m.sessionId);
        if (s?.host === c.id) s.relayedAt = Date.now();
        const left = await this.meter.add(m.bytes);
        if (left !== null) c.send({ t: 'relay.left', bytes: left });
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

  /** The viewer of this session has just proved the password. False: no such session, or somebody else's. */
  confirmed(id: string, viewerDevice: string): boolean {
    const s = this.sessions.get(id);
    if (s?.viewerDevice !== viewerDevice) return false;
    this.pass(s, 'host', { t: 'session.confirmed', sessionId: id });
    return true;
  }
  /** Keeps it while that side is off the link. */
  private pass(s: Session, to: Side, m: ServerMessage): void {
    const id = s[to];
    if (id !== null) this.presence.get(id)?.send(m);
    else if (s.waiting[to].length < 100) s.waiting[to].push(m);
  }

  /** `by`: the side that already knows, or null to tell both. */
  private async end(s: Session, by: Side | null, reason: string): Promise<void> {
    if (!this.sessions.delete(s.id)) return;
    clearTimeout(s.timer.viewer);
    clearTimeout(s.timer.host);
    for (const side of ['viewer', 'host'] as const) {
      const id = s[side];
      if (side !== by && id !== null) this.presence.get(id)?.send({ t: 'session.ended', sessionId: s.id, reason });
    }
    await this.devices.closeSession(s.id, reason);
  }
}
