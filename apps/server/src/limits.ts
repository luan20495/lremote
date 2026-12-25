import { HttpException, Inject, Injectable, Optional } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { Db } from './db.js';

export const fail = (status: number, code: string, message: string) => new HttpException({ code, message }, status);

/**
 * Fixed-window counters in memory. Enough for one server; move to Redis when running several. Those that guard passwords
 * and codes are also written down, so that a restart gives nobody new tries.
 */
@Injectable()
export class RateLimiter {
  private readonly hits = new Map<string, { count: number; reset: number }>();
  /** One after the other, so that the last count is the one that stays. */
  private saving: Promise<unknown> = Promise.resolve();

  constructor(@Optional() @Inject(Db) private readonly db: Db | null = null) {}

  /** Takes back what was written down. Call before the first request. */
  async load(): Promise<void> {
    if (!this.db) return;
    await this.db.query('delete from limits where reset < $1', [Date.now()]);
    for (const r of await this.db.query('select key, count, reset from limits')) this.hits.set(r['key'], { count: r['count'], reset: Number(r['reset']) });
  }

  /** Like hit(), and remembered across restarts. The names are stored as a hash only. */
  hitForGood(key: string, max: number, windowMs: number): void {
    const name = kept(key);
    try {
      this.hit(name, max, windowMs);
    } finally {
      const h = this.hits.get(name);
      // Beyond the limit the exact number means nothing.
      if (h && h.count <= max + 1) this.save('insert into limits(key, count, reset) values ($1,$2,$3) on conflict (key) do update set count = excluded.count, reset = excluded.reset', [name, h.count, h.reset]);
    }
  }
  clearForGood(key: string): void {
    this.hits.delete(kept(key));
    this.save('delete from limits where key = $1', [kept(key)]);
  }
  private save(sql: string, params: unknown[]): void {
    if (this.db) this.saving = this.saving.then(() => this.db!.query(sql, params)).catch((e: Error) => console.error('limits:', e.message));
  }
  prune(): void {
    this.save('delete from limits where reset < $1', [Date.now()]);
  }
  /** Everything is written. */
  settled(): Promise<unknown> {
    return this.saving;
  }

  /** Whether hitForGood() with this limit would refuse now. */
  has(key: string, max: number): boolean {
    const h = this.hits.get(kept(key));
    return !!h && h.reset > Date.now() && h.count > max;
  }

  /** Counts without a limit; returns how many it has been in this window. */
  count(key: string, windowMs: number): number {
    this.hit(key, Infinity, windowMs);
    return this.hits.get(key)!.count;
  }

  hit(key: string, max: number, windowMs: number): void {
    if (max < 1) throw fail(429, 'rate_limited', 'Thử quá nhiều lần. Đợi vài phút rồi thử lại.');
    const now = Date.now();
    if (this.hits.size > 50_000) for (const [k, v] of this.hits) if (v.reset < now) this.hits.delete(k);
    const cur = this.hits.get(key);
    if (!cur || cur.reset < now) {
      this.hits.set(key, { count: 1, reset: now + windowMs });
      return;
    }
    if (++cur.count > max) throw fail(429, 'rate_limited', 'Thử quá nhiều lần. Đợi vài phút rồi thử lại.');
  }

}
const kept = (key: string) => `kept:${createHash('sha256').update(key).digest('base64url')}`;

/**
 * When strangers on the internet have used up an account's password tries for the day, an approved device can still
 * let one new device sign in from there within this window.
 */
@Injectable()
export class Pairing {
  static readonly MS = 10 * 60_000;
  private readonly windows = new Map<string, number>();

  open(accountId: string): number {
    const until = Date.now() + Pairing.MS;
    this.windows.set(accountId, until);
    return until;
  }
  until(accountId: string): number | null {
    const t = this.windows.get(accountId);
    return t && t > Date.now() ? t : null;
  }
  close(accountId: string): void {
    this.windows.delete(accountId);
  }
}

export interface TokenInfo {
  accountId: string;
  deviceId: string;
  expiresAt: number;
}

/** Single-use nonces and short-lived access tokens. After a server restart, apps get new tokens with their device key. */
@Injectable()
export class TokenStore {
  private readonly nonces = new Map<string, number>();
  private readonly tokens = new Map<string, TokenInfo>();
  static readonly TTL = 15 * 60_000;

  issueNonce(): string {
    const now = Date.now();
    if (this.nonces.size > 10_000) for (const [n, exp] of this.nonces) if (exp < now) this.nonces.delete(n);
    const nonce = randomBytes(24).toString('base64url');
    this.nonces.set(nonce, now + 120_000);
    return nonce;
  }

  useNonce(nonce: string): void {
    const exp = this.nonces.get(nonce);
    this.nonces.delete(nonce);
    if (!exp || exp < Date.now()) throw fail(401, 'bad_nonce', 'Yêu cầu đăng nhập đã hết hạn, thử lại.');
  }

  issueToken(accountId: string, deviceId: string): { token: string; expiresAt: number } {
    const now = Date.now();
    for (const [t, i] of this.tokens) if (i.expiresAt < now) this.tokens.delete(t);
    const token = randomBytes(32).toString('base64url');
    const expiresAt = now + TokenStore.TTL;
    this.tokens.set(token, { accountId, deviceId, expiresAt });
    return { token, expiresAt };
  }

  check(token: string): TokenInfo | null {
    const info = this.tokens.get(token);
    return info && info.expiresAt > Date.now() ? info : null;
  }

  dropDevice(deviceId: string): void {
    for (const [t, i] of this.tokens) if (i.deviceId === deviceId) this.tokens.delete(t);
  }
}
