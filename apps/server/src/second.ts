/** The second step at sign-in: six digits from an authenticator app (TOTP, RFC 6238: SHA-1, 30 seconds). */
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';

const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const newSecret = (): string => {
  // 32 letters of 5 bits.
  return [...randomBytes(32)].map((b) => ABC[b & 31]).join('');
};
const bytesOf = (secret: string): Buffer => {
  const bits = [...secret].map((c) => ABC.indexOf(c).toString(2).padStart(5, '0')).join('');
  return Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
};

export const stepAt = (ms: number): number => Math.floor(ms / 30_000);
export function codeAt(secret: string, step: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', bytesOf(secret)).update(msg).digest();
  const at = h[19]! & 15;
  return String((h.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** The step this code belongs to, or null. A clock may be off by one step, and no code counts twice. */
export function checkCode(secret: string, code: string, after: number, now = Date.now()): number | null {
  const given = Buffer.from(code.replace(/\s/g, ''));
  let found: number | null = null;
  for (const step of [stepAt(now) - 1, stepAt(now), stepAt(now) + 1]) {
    const want = Buffer.from(codeAt(secret, step));
    if (given.length === want.length && timingSafeEqual(given, want) && step > after) found = step;
  }
  return found;
}

const keyFor = (serverSecret: string) => Buffer.from(hkdfSync('sha256', serverSecret, '', 'lremote-second-step', 32));
/** The database alone, for example a copy of it, does not give the secret away. */
export function lock(serverSecret: string, accountId: string, secret: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', keyFor(serverSecret), iv).setAAD(Buffer.from(accountId));
  return Buffer.concat([iv, c.update(secret, 'utf8'), c.final(), c.getAuthTag()]).toString('base64url');
}
export function unlock(serverSecret: string, accountId: string, text: string): string {
  const b = Buffer.from(text, 'base64url');
  const d = createDecipheriv('aes-256-gcm', keyFor(serverSecret), b.subarray(0, 12)).setAAD(Buffer.from(accountId));
  d.setAuthTag(b.subarray(-16));
  return Buffer.concat([d.update(b.subarray(12, -16)), d.final()]).toString('utf8');
}
