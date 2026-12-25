import { Inject, Injectable } from '@nestjs/common';
import { createHmac, createPublicKey, timingSafeEqual, verify, type KeyObject } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { CONFIG, SECRET, type Config } from './config.js';
import { fail } from './limits.js';
import { isOutside } from './origin.js';

/**
 * Cloudflare Access in front of the web page: Cloudflare mails a code before it shows anything of the site. This checks
 * Cloudflare's signature again, and gives the browser a pass of our own, because Cloudflare lets the calls under /api and /ws
 * through for the apps and says nothing there about who is asking.
 *
 * From the internet, with this on:
 * - a browser needs a pass for everything it does, and Cloudflare's code gives one for a day at most
 * - a device that the server does not know needs one too, whatever it is, before it may even try a password
 * - an app that the account knows goes on with its own key, so nobody is locked out of a machine far away
 */
export const PASS_COOKIE = '__Host-lremote-access';
export const PASS_HEADER = 'x-lremote-access';
const DAY = 86_400_000;

const part = (s: string): Record<string, unknown> => {
  const v: unknown = JSON.parse(Buffer.from(s, 'base64url').toString());
  if (!v || typeof v !== 'object') throw new Error('not an object');
  return v as Record<string, unknown>;
};

@Injectable()
export class Access {
  private keys = new Map<string, KeyObject>();
  private asked = 0;
  private asking: Promise<void> | null = null;

  constructor(@Inject(CONFIG) private readonly config: Config, @Inject(SECRET) private readonly secret: string) {}

  get on(): boolean {
    return this.config.access !== null;
  }

  /** A hosted server sees only outsiders. */
  outside(req: IncomingMessage): boolean {
    return this.config.trustProxy || isOutside(req, false);
  }
  /** Whether this request may do what only browsers and new devices are stopped from. */
  allows(req: IncomingMessage): boolean {
    return !this.on || !this.outside(req) || this.passUntil(req) > Date.now();
  }
  /** Until when that holds, for a connection that stays open. */
  lasts(req: IncomingMessage): number {
    return !this.on || !this.outside(req) ? Infinity : this.passUntil(req);
  }

  /** Until when the pass in a request is good. 0: there is none. */
  passUntil(req: IncomingMessage): number {
    const cookie = (req.headers.cookie ?? '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${PASS_COOKIE}=`));
    const [until = '', mac = ''] = String(req.headers[PASS_HEADER] ?? cookie?.slice(PASS_COOKIE.length + 1) ?? '').split('.');
    if (!/^\d{13}$/.test(until)) return 0;
    const [given, right] = [Buffer.from(mac, 'base64url'), this.mac(until)];
    return given.length === right.length && timingSafeEqual(given, right) ? Number(until) : 0;
  }
  // Bound to the application, so that a new one in Cloudflare ends the old passes.
  private mac = (until: string) => createHmac('sha256', this.secret).update(`access\n${this.config.access!.audience}\n${until}`).digest();

  /** For a request that came through Cloudflare's door: a pass that ends with Cloudflare's own, or null. */
  async passFor(req: IncomingMessage): Promise<{ pass: string; until: number } | null> {
    const token = req.headers['cf-access-jwt-assertion'];
    if (!this.on || typeof token !== 'string' || token.length > 10_000) return null;
    const ends = await this.check(token).catch((e: unknown) => (console.error('access:', e instanceof Error ? e.message : e), 0));
    if (ends <= Date.now()) return null;
    const until = Math.min(ends, Date.now() + DAY);
    return { pass: `${until}.${this.mac(String(until)).toString('base64url')}`, until };
  }

  /** When Cloudflare's token ends. Throws when it is not a good one. */
  private async check(token: string): Promise<number> {
    const [head = '', body = '', sig = '', more] = token.split('.');
    const { alg, kid } = part(head);
    if (more !== undefined || alg !== 'RS256' || typeof kid !== 'string') throw new Error('an unknown kind of token');
    if (!this.keys.has(kid)) await this.fetchKeys();
    const key = this.keys.get(kid);
    if (!key) throw new Error('a token with an unknown key');
    if (!verify('RSA-SHA256', Buffer.from(`${head}.${body}`), key, Buffer.from(sig, 'base64url'))) throw new Error('a token with a wrong signature');
    const c = part(body);
    const { issuer, audience } = this.config.access!;
    const now = Date.now() / 1000;
    if (!audience || c['iss'] !== issuer || ![c['aud']].flat().includes(audience)) throw new Error('a token for another application; check ACCESS_TEAM and ACCESS_AUD');
    if (typeof c['exp'] !== 'number' || c['exp'] < now || (typeof c['nbf'] === 'number' && c['nbf'] > now + 60)) throw new Error('a token out of its time');
    // A service token names no person, and nobody read a code for it.
    if (typeof c['email'] !== 'string' || !c['email']) throw new Error('a token without a person');
    return c['exp'] * 1000;
  }

  /** Cloudflare changes its keys every few weeks. At most once in ten seconds, however many made-up key names come in. */
  private fetchKeys(): Promise<void> {
    if (this.asking) return this.asking;
    if (Date.now() - this.asked < 10_000) return Promise.resolve();
    this.asked = Date.now();
    return (this.asking = (async () => {
      const r = await fetch(`${this.config.access!.issuer}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(8000), redirect: 'error' });
      if (!r.ok) throw new Error(`Cloudflare answered ${r.status} for its keys`);
      const { keys } = (await r.json()) as { keys: ({ kid: string } & Record<string, unknown>)[] };
      const next = new Map<string, KeyObject>();
      for (const k of keys) if (k['kty'] === 'RSA') next.set(k.kid, createPublicKey({ key: k as never, format: 'jwk' }));
      this.keys = next;
    })().finally(() => (this.asking = null)));
  }
}

export const accessNeeded = () => fail(403, 'access_needed', 'Từ internet cần xác nhận bằng mã Cloudflare gửi qua email trước. Tải lại trang, hoặc cập nhật LRemote trên máy này.');
