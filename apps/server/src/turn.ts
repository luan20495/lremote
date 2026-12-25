import { Inject, Injectable } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import type { IceAnswer } from '@lremote/protocol';
import { CONFIG } from './auth.js';
import type { Config } from './config.js';
import { Db } from './db.js';

type IceServer = IceAnswer['iceServers'][number];

const TTL = 12 * 3600;

/** STUN and TURN list for one device. TURN passwords are always temporary; the master secret never leaves the server. */
@Injectable()
export class TurnService {
  /** By device, so that taking one out can end its credentials and nobody else's. */
  private readonly cache = new Map<string, { at: number; servers: IceServer[] }>();
  private readonly asking = new Map<string, Promise<IceServer[]>>();

  constructor(@Inject(CONFIG) private readonly config: Config, @Inject(Db) private readonly db: Db) {}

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
    if (cloudflareTurn && metered) out.push(...(await this.cloudflare(deviceId)));
    return out;
  }

  /** A device that was taken out could go on relaying its own traffic for hours, on the owner's account. */
  async drop(deviceId: string): Promise<void> {
    const { cloudflareTurn } = this.config;
    this.cache.delete(deviceId);
    if (!cloudflareTurn) return;
    // Written down, because new ones are made every hour and each lasts for twelve, a restart of the server included.
    for (const { name: username } of await this.db.query('delete from relay_names where device_id = $1 returning name, until', [deviceId])) {
      const r = await fetch(`${this.config.cloudflareUrl}/v1/turn/keys/${cloudflareTurn.keyId}/credentials/${encodeURIComponent(username)}/revoke`, {
        method: 'POST', headers: { authorization: `Bearer ${cloudflareTurn.apiToken}` }, signal: AbortSignal.timeout(5000),
      }).catch(() => null);
      if (!r?.ok) console.error('TURN Cloudflare: could not end the credentials of a removed device', r?.status ?? '');
    }
  }

  private async cloudflare(deviceId: string): Promise<IceServer[]> {
    const old = this.cache.get(deviceId);
    if (old && Date.now() - old.at < this.config.turnKeepMs) return old.servers;
    const asking = this.asking.get(deviceId) ?? this.askCloudflare(deviceId).finally(() => this.asking.delete(deviceId));
    this.asking.set(deviceId, asking);
    try {
      return await asking;
    } catch (e) {
      // Without TURN the machines may still connect directly, so do not block the session.
      console.error('TURN Cloudflare:', e instanceof Error ? e.message : e);
      return old && Date.now() - old.at < (TTL - 3600) * 1000 ? old.servers : [];
    }
  }

  private async askCloudflare(deviceId: string): Promise<IceServer[]> {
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
    for (const name of new Set(servers.flatMap((s) => s.username ?? []))) await this.db.query('insert into relay_names(name, device_id, until) values ($1,$2,$3) on conflict (name) do nothing', [name, deviceId, Date.now() + TTL * 1000]);
    await this.db.query('delete from relay_names where until < $1', [Date.now()]);
    // Taken out while Cloudflare was answering.
    if ((await this.db.query('select status from devices where id = $1', [deviceId]))[0]?.['status'] !== 'approved') {
      await this.drop(deviceId);
      return [];
    }
    for (const [id, c] of this.cache) if (Date.now() - c.at > TTL * 1000) this.cache.delete(id);
    this.cache.set(deviceId, { at: Date.now(), servers });
    return servers;
  }
}
