import { Inject, Injectable } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import type { IceAnswer } from '@lremote/protocol';
import { CONFIG } from './auth.js';
import type { Config } from './config.js';

type IceServer = IceAnswer['iceServers'][number];

const TTL = 12 * 3600;

/** STUN and TURN list for one device. TURN passwords are always temporary; the master secret never leaves the server. */
@Injectable()
export class TurnService {
  private cache: { at: number; servers: IceServer[] } | null = null;
  private asking: Promise<IceServer[]> | null = null;

  constructor(@Inject(CONFIG) private readonly config: Config) {}

  /** `metered`: Cloudflare's TURN may be used, because the session counts its traffic and the limit is not reached. */
  async servers(deviceId: string, metered: boolean): Promise<IceServer[]> {
    const { stunUrls, turnUrls, turnSecret, cloudflareTurn } = this.config;
    const out: IceServer[] = [];
    if (stunUrls.length) out.push({ urls: stunUrls });
    if (turnUrls.length && turnSecret) {
      // coturn's use-auth-secret scheme.
      const username = `${Math.floor(Date.now() / 1000) + TTL}:${deviceId}`;
      out.push({ urls: turnUrls, username, credential: createHmac('sha1', turnSecret).update(username).digest('base64') });
    }
    if (cloudflareTurn && metered) out.push(...(await this.cloudflare()));
    return out;
  }

  private async cloudflare(): Promise<IceServer[]> {
    if (this.cache && Date.now() - this.cache.at < 3_600_000) return this.cache.servers;
    this.asking ??= this.askCloudflare().finally(() => (this.asking = null));
    try {
      return await this.asking;
    } catch (e) {
      // Without TURN the machines may still connect directly, so do not block the session.
      console.error('TURN Cloudflare:', e instanceof Error ? e.message : e);
      return this.cache && Date.now() - this.cache.at < (TTL - 3600) * 1000 ? this.cache.servers : [];
    }
  }

  private async askCloudflare(): Promise<IceServer[]> {
    const { keyId, apiToken } = this.config.cloudflareTurn!;
    const r = await fetch(`${this.config.cloudflareUrl}/v1/turn/keys/${keyId}/credentials/generate-ice-servers`, {
      method: 'POST', headers: { authorization: `Bearer ${apiToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ttl: TTL }), signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) throw new Error(`returned ${r.status}`);
    const data = (await r.json()) as { iceServers?: unknown };
    const list = Array.isArray(data.iceServers) ? data.iceServers : data.iceServers ? [data.iceServers] : [];
    const servers = (list as { urls?: string | string[]; username?: string; credential?: string }[]).flatMap((s) => {
      const urls = [s.urls ?? []].flat().filter((u) => /^(stun|turns?):/.test(u));
      return urls.length ? [{ urls, ...(s.username && s.credential ? { username: s.username, credential: s.credential } : {}) }] : [];
    });
    if (!servers.length) throw new Error('no servers in the response');
    this.cache = { at: Date.now(), servers };
    return servers;
  }
}
