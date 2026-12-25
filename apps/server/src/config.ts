import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export interface Config {
  port: number;
  host: string;
  dataDir: string;
  /** Second listener, plain HTTP on this machine only, for a tunnel client running here. Everything on it counts as coming from outside. */
  tunnelPort: number | null;
  /** Empty: PGlite (embedded PostgreSQL) in dataDir, so a trial needs no other software. */
  databaseUrl: string | null;
  /** 'self': own certificate, for a LAN. null: HTTP, only on localhost or behind Caddy. */
  tls: 'self' | null;
  tlsNames: string[];
  trustProxy: boolean;
  /** If set, only people with the code can create an account. If not, only the first account can be created. */
  signupCode: string | null;
  stunUrls: string[];
  turnUrls: string[];
  turnSecret: string | null;
  /** Cloudflare TURN: the server gets temporary credentials through the API, with no TURN server to run. */
  cloudflareTurn: { keyId: string; apiToken: string } | null;
  /** Bytes that may go through Cloudflare TURN in 31 days. Cloudflare charges above 1,000 GB a month and has no cap of its own. */
  relayLimit: number;
  /** Changed only by tests. */
  cloudflareUrl: string;
  webDir: string | null;
  allowedOrigins: string[];
  /** Wi-Fi to 4G, sleep and wake: how long a side may be out of reach before it counts as gone. Changed only by tests. */
  sessionGraceMs: number;
  /** Password tries a day that one account takes from unknown devices on the internet, all of them together. Changed only by tests. */
  strangerTries: number;
  /** The same for unknown devices in the server's own network. */
  localTries: number;
  /** How long Cloudflare's credentials are handed out again before new ones are asked for. Changed only by tests. */
  turnKeepMs: number;
  /** When to ask again after Cloudflare has not confirmed that credentials ended. Changed only by tests. */
  turnRetryMs: number;
  /** How long a browser stays signed in. Changed only by tests. */
  webSignInMs: number;
  /** How long the code of the second step may take before the devices hear that someone has the password. Changed only by tests. */
  codeWaitMs: number;
  /** Multiplier for per-IP limits. Changed only by tests. */
  ipLimitScale: number;
}

const list = (v: string | undefined) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const dataDir = resolve(env['DATA_DIR'] ?? './data');
  const turnUrls = list(env['TURN_URLS']);
  const turnSecret = env['TURN_SECRET'] || null;
  if (turnUrls.length && !turnSecret) throw new Error('TURN_URLS requires TURN_SECRET');
  if (turnSecret && turnSecret.length < 16) throw new Error('TURN_SECRET needs at least 16 characters');
  const cfKey = env['CF_TURN_KEY_ID'] || null;
  const cfToken = env['CF_TURN_API_TOKEN'] || null;
  if (!cfKey !== !cfToken) throw new Error('CF_TURN_KEY_ID and CF_TURN_API_TOKEN must be set together');
  if (cfKey && !/^[\w-]{8,100}$/.test(cfKey)) throw new Error('invalid CF_TURN_KEY_ID');
  const relayGb = Number((env['RELAY_LIMIT_GB'] || '900').replace(',', '.'));
  if (!Number.isFinite(relayGb) || relayGb < 0) throw new Error('RELAY_LIMIT_GB must be a number of GB');
  const tls = env['TLS'] === 'self' ? 'self' : null;
  const trustProxy = env['TRUST_PROXY'] === '1';
  const host = env['HOST'] ?? (tls ? '0.0.0.0' : '127.0.0.1');
  if (!tls && !trustProxy && !['127.0.0.1', '::1', 'localhost'].includes(host)) {
    throw new Error('Refusing plain HTTP on the network: passwords would travel unencrypted. Set TLS=self, or run behind Caddy with TRUST_PROXY=1.');
  }
  return {
    port: Number(env['PORT'] ?? 8787),
    host,
    dataDir,
    tunnelPort: env['TUNNEL_PORT'] ? Number(env['TUNNEL_PORT']) : null,
    databaseUrl: env['DATABASE_URL'] || null,
    tls,
    tlsNames: list(env['TLS_NAMES']),
    trustProxy,
    signupCode: env['SIGNUP_CODE'] || null,
    stunUrls: list(env['STUN_URLS']),
    turnUrls,
    turnSecret,
    cloudflareTurn: cfKey && cfToken ? { keyId: cfKey, apiToken: cfToken } : null,
    relayLimit: relayGb * 1e9,
    cloudflareUrl: 'https://rtc.live.cloudflare.com',
    webDir: env['WEB_DIR'] ? resolve(env['WEB_DIR']) : null,
    // Bearer tokens, not cookies, so allowing the phone app's fixed origins is safe.
    allowedOrigins: ['app://lremote', 'app://noidesk', 'capacitor://localhost', 'https://localhost', ...list(env['ALLOWED_ORIGINS'])],
    sessionGraceMs: 45_000,
    turnKeepMs: 3_600_000,
    turnRetryMs: 60_000,
    strangerTries: 100,
    localTries: 100,
    webSignInMs: 86_400_000,
    codeWaitMs: 5 * 60_000,
    ipLimitScale: 1,
  };
}

/** The server's own secret, generated once, used to hash recovery codes. */
/** Injects what serverSecret() gives. */
export const SECRET = Symbol('SECRET');
export function serverSecret(dataDir: string): string {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const file = join(dataDir, 'server.key');
  if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString('hex'), { mode: 0o600 });
  return readFileSync(file, 'utf8').trim();
}
