import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import express, { type NextFunction, type Request, type Response } from 'express';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { hostname, networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { X509Certificate } from 'node:crypto';
import { APP_NAME } from '@lremote/protocol';
import { generate } from 'selfsigned';
import { Access, PASS_COOKIE, PASS_HEADER } from './access.js';
import { AuthController, AuthGuard, AuthService } from './auth.js';
import { Passwords } from './password.js';
import { ChannelController } from './channel.controller.js';
import { accessState, CONFIG, SECRET, serverSecret, type AccessState, type Config } from './config.js';
import { Db, openDb } from './db.js';
import { DeviceController } from './devices.controller.js';
import { DeviceService } from './devices.js';
import { Gateway } from './gateway.js';
import { Pairing, RateLimiter, TokenStore } from './limits.js';
import { isOutside, markOutside } from './origin.js';
import { Presence } from './presence.js';
import { RelayMeter } from './relay-meter.js';
import { TurnService } from './turn.js';

export interface Running {
  url: string;
  port: number;
  fingerprint: string | null;
  /** Where a tunnel client on this machine should point; null if not asked for or the port is taken. */
  tunnelPort: number | null;
  access: AccessState;
  /** Things only a person at the server machine may do. */
  emails(): Promise<string[]>;
  resetPassword(email: string, next: string): Promise<void>;
  close(): Promise<void>;
}

/** First 16 digits of the fingerprint: enough to compare by eye and, in practice, impossible to forge. */
export const shortPrint = (fingerprint: string) => fingerprint.replaceAll(':', '').slice(0, 16).replace(/(.{4})(?=.)/g, '$1 ');

/** Virtual adapters of WSL, Docker, Hyper-V, virtual machines and VPNs: other machines cannot reach us through them. */
const VIRTUAL = /vethernet|wsl|docker|hyper-v|virtual|vmware|vmnet|vbox|loopback|bluetooth|tailscale|zerotier|tap|tun|bridge|^br-|^veth|^virbr|^llw|^awdl/i;

/** Addresses for other machines to enter, the real network first. Virtual adapters only when there is nothing else. */
export function lanAddresses(nets = networkInterfaces()): string[] {
  const all = Object.entries(nets).flatMap(([name, list]) =>
    (list ?? []).filter((i) => !i.internal && i.family === 'IPv4' && !i.address.startsWith('169.254.')).map((i) => ({ name, ip: i.address })));
  const real = all.filter((x) => !VIRTUAL.test(x.name));
  const rank = (ip: string) => (ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : 2);
  return (real.length ? real : all).sort((x, y) => rank(x.ip) - rank(y.ip)).map((x) => x.ip);
}

async function selfSigned(config: Config): Promise<{ key: string; cert: string }> {
  const file = join(config.dataDir, 'tls.json');
  const keep = config.dataDir !== ':memory:';
  if (keep && existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')) as { key: string; cert: string };
  if (keep) mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
  const names = [...new Set(['localhost', hostname(), ...config.tlsNames])];
  const ips = ['127.0.0.1', ...lanAddresses()];
  const made = await generate([{ name: 'commonName', value: `${APP_NAME} LAN` }], {
    keyType: 'ec', algorithm: 'sha256', notAfterDate: new Date(Date.now() + 800 * 86_400_000),
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'subjectAltName', altNames: [...names.map((value) => ({ type: 2 as const, value })), ...ips.map((ip) => ({ type: 7 as const, ip }))] },
    ],
  });
  const out = { key: made.private, cert: made.cert };
  if (keep) writeFileSync(file, JSON.stringify(out), { mode: 0o600 });
  return out;
}

/** Loopback only. A taken port is not worth losing the whole server for. */
function tunnelListener(handler: (req: Request, res: Response) => void, port: number, gateway: Gateway): Promise<Server | null> {
  const server = createServer((req, res) => {
    markOutside(req);
    handler(req as Request, res as Response);
  });
  server.on('upgrade', markOutside);
  gateway.listen(server);
  return new Promise((resolve) => {
    server.once('error', (e: Error) => {
      console.error('tunnel port:', e.message);
      resolve(null);
    });
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

/** Throws when another program has the port. */
const mustBeFree = (port: number, host: string) => new Promise<void>((resolve, reject) => {
  const probe = createNetServer();
  probe.once('error', reject);
  probe.listen(port, host, () => probe.close(() => resolve()));
});

export async function start(config: Config): Promise<Running> {
  // Before the database is opened: whoever has the port may be a server that is still closing, and two of them would write to the same files.
  if (config.port) await mustBeFree(config.port, config.host);
  const db = await openDb(config.databaseUrl, config.dataDir);
  const secret = config.dataDir === ':memory:' ? 'test-secret' : serverSecret(config.dataDir);
  const tls = config.tls ? await selfSigned(config) : null;

  @Module({
    controllers: [AuthController, ChannelController, DeviceController],
    providers: [
      { provide: Db, useValue: db }, { provide: CONFIG, useValue: config }, { provide: SECRET, useValue: secret },
      Presence, TokenStore, RateLimiter, Pairing, DeviceService, Access, Passwords, AuthService, AuthGuard, RelayMeter, TurnService, Gateway,
    ],
  })
  class AppModule {}

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: ['error', 'warn'], bodyParser: false, ...(tls ? { httpsOptions: tls } : {}),
  });
  // A tunnel or Caddy on the same machine supplies the real IP in X-Forwarded-For; outsiders' own claims are not trusted.
  app.set('trust proxy', config.trustProxy ? 1 : 'loopback');
  app.disable('x-powered-by');
  app.use((q: Request, r: Response, next: NextFunction) => {
    r.setHeader('X-Content-Type-Options', 'nosniff');
    r.setHeader('X-Frame-Options', 'DENY');
    r.setHeader('Referrer-Policy', 'no-referrer');
    r.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    r.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    r.setHeader('Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    // Not with a self-signed certificate: HSTS would stop browsers from letting people past the warning.
    if ((config.trustProxy && !config.tls) || isOutside(q, config.trustProxy)) r.setHeader('Strict-Transport-Security', 'max-age=31536000');
    next();
  });
  // Nothing is decided by a cookie alone, so CORS only has to open for the desktop app and the addresses configured in advance.
  app.enableCors({ origin: config.allowedOrigins, methods: ['GET', 'POST', 'PATCH', 'DELETE'], allowedHeaders: ['authorization', 'content-type', PASS_HEADER], maxAge: 600 });
  app.use('/api/v1/channel', express.json({ limit: '256kb' }));
  app.use('/api', express.json({ limit: '32kb' }));
  app.use('/api', (_q: Request, r: Response, next: NextFunction) => {
    r.setHeader('Cache-Control', 'no-store');
    next();
  });
  const access = app.get(Access);
  // Cloudflare has shown its door before any page, and says so in a header. Calls under /api and /ws come through for the apps.
  app.use(async (q: Request, r: Response, next: NextFunction) => {
    if (!access.on || q.path.startsWith('/api') || !access.outside(q)) return next();
    const got = await access.passFor(q);
    if (got) r.cookie(PASS_COOKIE, got.pass, { httpOnly: true, secure: true, sameSite: 'strict', path: '/', expires: new Date(got.until) });
    else if (!access.allows(q)) return void r.status(403).type('text/plain; charset=utf-8').send(q.headers['cf-access-jwt-assertion']
      ? `Cloudflare đã nhận mã, nhưng máy chủ ${APP_NAME} chưa công nhận. Trên máy làm máy chủ, xem lại hai dòng ACCESS_TEAM và ACCESS_AUD, và máy đó có ra được internet không.`
      : 'Trang này chỉ mở sau khi nhập mã Cloudflare gửi qua email.');
    // Where an app sends its person for the code.
    if (q.path === '/access') return void r.setHeader('Cache-Control', 'no-store').type('text/plain; charset=utf-8').send('Đã xác nhận. Quay lại LRemote.');
    next();
  });
  if (config.webDir) {
    const dir = config.webDir;
    const page = express.static(dir, { index: 'index.html' });
    // Never for /api, which has not been checked above: /api/..%2f would be a way to the page.
    app.use((q: Request, r: Response, next: NextFunction) => (q.path.startsWith('/api') ? next() : page(q, r, next)));
    app.use((q: Request, r: Response, next: NextFunction) =>
      q.method === 'GET' && !q.path.startsWith('/api') && q.accepts('html') ? r.sendFile(join(dir, 'index.html')) : next());
  }
  await app.get(RateLimiter).load();
  await app.get(Passwords).load();
  void app.get(TurnService).endOld();
  const gateway = app.get(Gateway);
  gateway.start();
  gateway.listen(app.getHttpServer());
  await app.listen(config.port, config.host);
  const tunnel = config.tunnelPort === null ? null : await tunnelListener(app.getHttpAdapter().getInstance(), config.tunnelPort, gateway);
  const devices = app.get(DeviceService);
  const prune = () => {
    app.get(RateLimiter).prune();
    void devices.prune().catch((e: Error) => console.error('prune:', e.message));
  };
  prune();
  const daily = setInterval(prune, 86_400_000).unref();
  const port = (app.getHttpServer().address() as { port: number }).port;
  return {
    port,
    url: `${tls ? 'https' : 'http'}://localhost:${port}`,
    tunnelPort: tunnel ? (tunnel.address() as { port: number }).port : null,
    access: accessState(config),
    fingerprint: tls ? new X509Certificate(tls.cert).fingerprint256 : null,
    emails: () => app.get(AuthService).emails(),
    resetPassword: (email, next) => app.get(AuthService).resetPassword(email, next),
    close: async () => {
      clearInterval(daily);
      tunnel?.close();
      tunnel?.closeAllConnections();
      gateway.close();
      app.get(Passwords).close();
      await app.close();
      await app.get(RateLimiter).settled();
      await app.get(TurnService).close();
      await db.close();
    },
  };
}
