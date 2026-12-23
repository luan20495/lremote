import { HttpException, Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';

export const fail = (status: number, code: string, message: string) => new HttpException({ code, message }, status);

/** Đếm theo cửa sổ thời gian, trong bộ nhớ. Đủ cho một máy chủ; khi chạy nhiều máy thì chuyển sang Redis. */
@Injectable()
export class RateLimiter {
  private readonly hits = new Map<string, { count: number; reset: number }>();

  hit(key: string, max: number, windowMs: number): void {
    const now = Date.now();
    if (this.hits.size > 50_000) for (const [k, v] of this.hits) if (v.reset < now) this.hits.delete(k);
    const cur = this.hits.get(key);
    if (!cur || cur.reset < now) {
      this.hits.set(key, { count: 1, reset: now + windowMs });
      return;
    }
    if (++cur.count > max) throw fail(429, 'rate_limited', 'Thử quá nhiều lần. Đợi vài phút rồi thử lại.');
  }

  clear(key: string): void {
    this.hits.delete(key);
  }
}

export interface TokenInfo {
  accountId: string;
  deviceId: string;
  expiresAt: number;
}

/** Nonce dùng một lần và token truy cập ngắn hạn. Khởi động lại máy chủ thì app tự xin token mới bằng khoá thiết bị. */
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
