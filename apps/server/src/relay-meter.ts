import { Inject, Injectable } from '@nestjs/common';
import type { RelayUsage } from '@lremote/protocol';
import { CONFIG } from './auth.js';
import type { Config } from './config.js';
import { Db } from './db.js';

/** Longer than any month, so the limit holds whatever day a bill starts on. */
const DAYS = 31;

/**
 * Keeps metered TURN under a limit, because Cloudflare charges for traffic above its monthly allowance and has no cap
 * of its own. The controlled machine reports what went through; the total lives in the database and survives restarts.
 */
@Injectable()
export class RelayMeter {
  /** Called when the limit is reached, and again if traffic is still reported after that. */
  onLimit: () => void = () => {};

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  async usage(): Promise<RelayUsage | null> {
    if (!this.config.cloudflareTurn) return null;
    const r = await this.db.query(`select coalesce(sum(bytes), 0)::float8 as used from relay_usage where day > current_date - ${DAYS}`);
    return { used: r[0]!['used'] as number, limit: this.config.relayLimit, days: DAYS };
  }

  /** Bytes left, or null when nothing is metered. */
  async left(): Promise<number | null> {
    const u = await this.usage();
    return u && Math.max(0, Math.floor(u.limit - u.used));
  }

  async add(bytes: number): Promise<number | null> {
    if (!this.config.cloudflareTurn) return null;
    await this.db.query('insert into relay_usage as r (day, bytes) values (current_date, $1) on conflict (day) do update set bytes = r.bytes + excluded.bytes', [bytes]);
    const left = await this.left();
    if (left === 0) this.onLimit();
    return left;
  }
}
