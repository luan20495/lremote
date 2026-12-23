import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import express, { type NextFunction, type Request, type Response } from 'express';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname, networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { X509Certificate } from 'node:crypto';
import { generate } from 'selfsigned';
import { AuthController, AuthGuard, AuthService, CONFIG, SECRET } from './auth.js';
import { ChannelController } from './channel.controller.js';
import { serverSecret, type Config } from './config.js';
import { Db, openDb } from './db.js';
import { DeviceController } from './devices.controller.js';
import { DeviceService } from './devices.js';
import { Gateway } from './gateway.js';
import { RateLimiter, TokenStore } from './limits.js';
import { Presence } from './presence.js';
import { TurnService } from './turn.js';

export interface Running {
  url: string;
  port: number;
  fingerprint: string | null;
  /** Việc chỉ người ngồi ở máy chủ được làm. */
  emails(): Promise<string[]>;
  resetPassword(email: string, next: string): Promise<void>;
  close(): Promise<void>;
}

/** 16 chữ số đầu của vân tay, đủ để so bằng mắt mà không ai làm giả nổi trong thực tế. */
export const shortPrint = (fingerprint: string) => fingerprint.replaceAll(':', '').slice(0, 16).replace(/(.{4})(?=.)/g, '$1 ');

/** Card mạng ảo của WSL, Docker, Hyper-V, máy ảo, VPN: máy khác trong nhà không tới được qua đó. */
const VIRTUAL = /vethernet|wsl|docker|hyper-v|virtual|vmware|vmnet|vbox|loopback|bluetooth|tailscale|zerotier|tap|tun|bridge|^br-|^veth|^virbr|^llw|^awdl/i;

/** Địa chỉ để máy khác nhập, địa chỉ mạng thật đứng trước. Chỉ trả về card ảo khi không còn gì khác. */
export function lanAddresses(nets = networkInterfaces()): string[] {
  const all = Object.entries(nets).flatMap(([name, list]) =>
    (list ?? []).filter((i) => !i.internal && i.family === 'IPv4' && !i.address.startsWith('169.254.')).map((i) => ({ name, ip: i.address })));
  const real = all.filter((x) => !VIRTUAL.test(x.name));
  const rank = (ip: string) => (ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : 2);
  return (real.length ? real : all).sort((x, y) => rank(x.ip) - rank(y.ip)).map((x) => x.ip);
}

async function selfSigned(config: Config): Promise<{ key: string; cert: string }> {
  const file = join(config.dataDir, 'tls.json');
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')) as { key: string; cert: string };
  mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
  const names = [...new Set(['localhost', hostname(), ...config.tlsNames])];
  const ips = ['127.0.0.1', ...lanAddresses()];
  const made = await generate([{ name: 'commonName', value: 'NoiDesk LAN' }], {
    keyType: 'ec', algorithm: 'sha256', notAfterDate: new Date(Date.now() + 800 * 86_400_000),
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'subjectAltName', altNames: [...names.map((value) => ({ type: 2 as const, value })), ...ips.map((ip) => ({ type: 7 as const, ip }))] },
    ],
  });
  const out = { key: made.private, cert: made.cert };
  writeFileSync(file, JSON.stringify(out), { mode: 0o600 });
  return out;
}

export async function start(config: Config): Promise<Running> {
  const db = await openDb(config.databaseUrl, config.dataDir);
  const secret = config.dataDir === ':memory:' ? 'test-secret' : serverSecret(config.dataDir);
  const tls = config.tls ? await selfSigned(config) : null;

  @Module({
    controllers: [AuthController, ChannelController, DeviceController],
    providers: [
      { provide: Db, useValue: db }, { provide: CONFIG, useValue: config }, { provide: SECRET, useValue: secret },
      Presence, TokenStore, RateLimiter, DeviceService, AuthService, AuthGuard, TurnService, Gateway,
    ],
  })
  class AppModule {}

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: ['error', 'warn'], bodyParser: false, ...(tls ? { httpsOptions: tls } : {}),
  });
  // Tunnel hay Caddy chạy cùng máy thì đọc IP thật từ X-Forwarded-For; người ngoài tự khai thì không tin.
  app.set('trust proxy', config.trustProxy ? 1 : 'loopback');
  app.disable('x-powered-by');
  app.use((_q: Request, r: Response, next: NextFunction) => {
    r.setHeader('X-Content-Type-Options', 'nosniff');
    r.setHeader('X-Frame-Options', 'DENY');
    r.setHeader('Referrer-Policy', 'no-referrer');
    r.setHeader('Content-Security-Policy',
      "default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    // Chứng chỉ tự ký thì không: HSTS làm trình duyệt không cho qua cảnh báo nữa.
    if (config.trustProxy && !config.tls) r.setHeader('Strict-Transport-Security', 'max-age=31536000');
    next();
  });
  // Không dùng cookie, nên CORS chỉ cần mở cho app máy tính và các địa chỉ được khai trước.
  app.enableCors({ origin: config.allowedOrigins, methods: ['GET', 'POST', 'PATCH', 'DELETE'], allowedHeaders: ['authorization', 'content-type'], maxAge: 600 });
  app.use('/api/v1/channel', express.json({ limit: '256kb' }));
  app.use('/api', express.json({ limit: '32kb' }));
  app.use('/api', (_q: Request, r: Response, next: NextFunction) => {
    r.setHeader('Cache-Control', 'no-store');
    next();
  });
  if (config.webDir) {
    const dir = config.webDir;
    app.use(express.static(dir, { index: 'index.html' }));
    app.use((q: Request, r: Response, next: NextFunction) =>
      q.method === 'GET' && !q.path.startsWith('/api') && q.accepts('html') ? r.sendFile(join(dir, 'index.html')) : next());
  }
  const gateway = app.get(Gateway);
  gateway.attach(app.getHttpServer());
  await app.listen(config.port, config.host);
  const port = (app.getHttpServer().address() as { port: number }).port;
  return {
    port,
    url: `${tls ? 'https' : 'http'}://localhost:${port}`,
    fingerprint: tls ? new X509Certificate(tls.cert).fingerprint256 : null,
    emails: () => app.get(AuthService).emails(),
    resetPassword: (email, next) => app.get(AuthService).resetPassword(email, next),
    close: async () => {
      gateway.close();
      await app.close();
      await db.close();
    },
  };
}
