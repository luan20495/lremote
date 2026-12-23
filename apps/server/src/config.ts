import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export interface Config {
  port: number;
  host: string;
  dataDir: string;
  /** Để trống thì dùng PGlite (PostgreSQL nhúng) trong dataDir: chạy thử không cần cài gì thêm. */
  databaseUrl: string | null;
  /** 'self': tự tạo chứng chỉ, dùng trong mạng LAN. null: HTTP, chỉ dùng trên localhost hoặc sau Caddy. */
  tls: 'self' | null;
  tlsNames: string[];
  trustProxy: boolean;
  /** Có mã thì ai có mã mới tạo được tài khoản. Không có thì chỉ tài khoản đầu tiên được tạo. */
  signupCode: string | null;
  stunUrls: string[];
  turnUrls: string[];
  turnSecret: string | null;
  /** TURN của Cloudflare: máy chủ xin mật khẩu tạm qua API, không phải tự dựng TURN. */
  cloudflareTurn: { keyId: string; apiToken: string } | null;
  /** Chỉ kiểm thử mới đổi. */
  cloudflareUrl: string;
  webDir: string | null;
  allowedOrigins: string[];
  /** Nhân giới hạn theo IP. Chỉ kiểm thử mới đổi. */
  ipLimitScale: number;
}

const list = (v: string | undefined) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const dataDir = resolve(env['DATA_DIR'] ?? './data');
  const turnUrls = list(env['TURN_URLS']);
  const turnSecret = env['TURN_SECRET'] || null;
  if (turnUrls.length && !turnSecret) throw new Error('Có TURN_URLS thì phải đặt TURN_SECRET');
  if (turnSecret && turnSecret.length < 16) throw new Error('TURN_SECRET cần ít nhất 16 ký tự');
  const cfKey = env['CF_TURN_KEY_ID'] || null;
  const cfToken = env['CF_TURN_API_TOKEN'] || null;
  if (!cfKey !== !cfToken) throw new Error('CF_TURN_KEY_ID và CF_TURN_API_TOKEN phải đi cùng nhau');
  if (cfKey && !/^[\w-]{8,100}$/.test(cfKey)) throw new Error('CF_TURN_KEY_ID không hợp lệ');
  const tls = env['TLS'] === 'self' ? 'self' : null;
  const trustProxy = env['TRUST_PROXY'] === '1';
  const host = env['HOST'] ?? (tls ? '0.0.0.0' : '127.0.0.1');
  if (!tls && !trustProxy && !['127.0.0.1', '::1', 'localhost'].includes(host)) {
    throw new Error('Không mở HTTP trần ra mạng: mật khẩu sẽ đi không mã hoá. Đặt TLS=self, hoặc chạy sau Caddy với TRUST_PROXY=1.');
  }
  return {
    port: Number(env['PORT'] ?? 8787),
    host,
    dataDir,
    databaseUrl: env['DATABASE_URL'] || null,
    tls,
    tlsNames: list(env['TLS_NAMES']),
    trustProxy,
    signupCode: env['SIGNUP_CODE'] || null,
    stunUrls: list(env['STUN_URLS']),
    turnUrls,
    turnSecret,
    cloudflareTurn: cfKey && cfToken ? { keyId: cfKey, apiToken: cfToken } : null,
    cloudflareUrl: 'https://rtc.live.cloudflare.com',
    webDir: env['WEB_DIR'] ? resolve(env['WEB_DIR']) : null,
    // Bearer token chứ không phải cookie, nên cho phép các gốc cố định của app điện thoại là an toàn.
    allowedOrigins: ['app://noidesk', 'capacitor://localhost', 'https://localhost', ...list(env['ALLOWED_ORIGINS'])],
    ipLimitScale: 1,
  };
}

/** Muối riêng của máy chủ, sinh một lần, để băm mã khôi phục. */
export function serverSecret(dataDir: string): string {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const file = join(dataDir, 'server.key');
  if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString('hex'), { mode: 0o600 });
  return readFileSync(file, 'utf8').trim();
}
