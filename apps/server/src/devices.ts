import { Inject, Injectable } from '@nestjs/common';
import { approvalMessage, verifyNamed, type DeviceRegistration, type DeviceStatus, type DeviceView, type HistoryItem, type Passkey } from '@lremote/protocol';
import { Db, type Query } from './db.js';
import { fail, TokenStore } from './limits.js';
import { Presence } from './presence.js';

export interface DeviceRow {
  id: string;
  name: string;
  platform: DeviceView['platform'];
  can_host: boolean;
  public_key: string;
  status: DeviceStatus;
  approved_by: string | null;
  approval_sig: string | null;
  created_at: Date | string;
  /** The last time with the password. Counts for browsers only. */
  signed_in_at: Date | string;
  last_seen_at: Date | string | null;
  passkey: Passkey | null;
}

const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);

@Injectable()
export class DeviceService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(Presence) private readonly presence: Presence,
    @Inject(TokenStore) private readonly tokens: TokenStore,
  ) {}

  /** A device that was just approved can receive control at once on its existing connection. */
  promoted(id: string): void {
    this.presence.promote(id);
  }

  /** Writes down what concerns the safety of the account, and tells the other devices at once. */
  async notable(accountId: string, by: string | null, kind: string, detail: string | null, place: string | null): Promise<void> {
    await this.log(accountId, by, kind, detail, place);
    this.tell(accountId, by, kind, detail, place);
  }
  tell(accountId: string, by: string | null, kind: string, detail: string | null, place: string | null): void {
    this.presence.alert(accountId, by, { t: 'alert', kind, detail, place });
  }

  changed(accountId: string): void {
    this.presence.toAccount(accountId, { t: 'devices' });
  }

  async row(accountId: string, id: string): Promise<DeviceRow | null> {
    return ((await this.db.query('select * from devices where account_id = $1 and id = $2', [accountId, id]))[0] as DeviceRow) ?? null;
  }

  private toView(r: DeviceRow): DeviceView {
    const p = this.presence.of(r.id);
    return {
      id: r.id, name: r.name, platform: r.platform, canHost: r.can_host, publicKey: r.public_key, status: r.status,
      approvedBy: r.approved_by, approvalSig: r.approval_sig, createdAt: iso(r.created_at)!, lastSeenAt: iso(r.last_seen_at),
      online: p.online, hosting: p.hosting, passkey: r.passkey,
    };
  }

  async view(accountId: string, id: string): Promise<DeviceView> {
    const r = await this.row(accountId, id);
    if (!r) throw fail(404, 'not_found', 'Không có thiết bị này.');
    return this.toView(r);
  }

  /** Includes revoked devices: apps need their keys to check the signature chain. */
  async list(accountId: string): Promise<DeviceView[]> {
    return (await this.db.query('select * from devices where account_id = $1 order by created_at', [accountId])).map((r) => this.toView(r as DeviceRow));
  }

  async insert(q: Query, accountId: string, id: string, d: DeviceRegistration, status: DeviceStatus): Promise<void> {
    await q('insert into devices(id, account_id, name, platform, can_host, public_key, status) values ($1,$2,$3,$4,$5,$6,$7)',
      [id, accountId, d.name, d.platform, d.canHost, d.publicKey, status]);
  }

  async setPasskey(who: { accountId: string; device: DeviceRow }, k: Passkey, place: string): Promise<void> {
    await this.db.query('update devices set passkey = $2 where id = $1', [who.device.id, JSON.stringify(k)]);
    await this.notable(who.accountId, who.device.id, 'passkey.set', who.device.name, place);
    this.changed(who.accountId);
  }

  async approve(accountId: string, approver: DeviceRow, id: string, signature: string, place: string): Promise<void> {
    const target = await this.row(accountId, id);
    if (!target || target.status !== 'pending') throw fail(409, 'not_pending', 'Thiết bị này không còn chờ duyệt.');
    if (!(await verifyNamed(approver.public_key, (n) => approvalMessage(accountId, target.id, target.public_key, n), signature))) {
      throw fail(400, 'bad_signature', 'Chữ ký duyệt không đúng.');
    }
    const done = await this.db.query(
      "update devices set status = 'approved', approved_by = $2, approval_sig = $3 where id = $1 and status = 'pending' returning id", [id, approver.id, signature]);
    if (!done.length) throw fail(409, 'not_pending', 'Thiết bị này không còn chờ duyệt.');
    this.promoted(id);
    await this.notable(accountId, approver.id, 'device.approved', target.name, place);
    this.changed(accountId);
  }

  async revoke(accountId: string, by: DeviceRow, id: string, cascade: boolean, place: string | null = null): Promise<void> {
    if (!(await this.row(accountId, id))) throw fail(404, 'not_found', 'Không có thiết bị này.');
    const rows = await this.db.query(
      cascade
        ? `with recursive t as (select id from devices where id = $2 and account_id = $1
             union select d.id from devices d join t on d.approved_by = t.id)
           update devices set status = 'revoked' where id in (select id from t) and status <> 'revoked' returning id, name`
        : "update devices set status = 'revoked' where account_id = $1 and id = $2 and status <> 'revoked' returning id, name",
      [accountId, id]);
    for (const r of rows) {
      this.tokens.dropDevice(r['id']);
      this.presence.kick(r['id']);
      await this.notable(accountId, by.id, 'device.revoked', r['name'], place);
    }
    this.changed(accountId);
  }

  async rename(accountId: string, id: string, name: string): Promise<void> {
    await this.db.query('update devices set name = $3 where account_id = $1 and id = $2', [accountId, id, name]);
    this.changed(accountId);
  }

  async touch(id: string): Promise<void> {
    await this.db.query('update devices set last_seen_at = now() where id = $1', [id]);
  }

  async log(accountId: string, deviceId: string | null, kind: string, detail: string | null, place: string | null = null): Promise<void> {
    await this.db.query('insert into events(account_id, device_id, kind, detail, place) values ($1,$2,$3,$4,$5)', [accountId, deviceId, kind, detail, place]);
  }

  /** Keeps the history from growing forever. */
  async prune(): Promise<void> {
    await this.db.query("delete from events where at < now() - interval '180 days'");
    await this.db.query("delete from remote_sessions where opened_at < now() - interval '180 days'");
    await this.db.query('delete from relay_usage where day < current_date - 180');
  }

  async history(accountId: string): Promise<HistoryItem[]> {
    // Wrong passwords count as one item a day and place, or whoever tries many of them would push everything else out of sight.
    const [done, failed] = await Promise.all([
      this.db.query("select e.at, e.kind, e.detail, e.place, d.name from events e left join devices d on d.id = e.device_id where e.account_id = $1 and e.kind not like 'login.%' order by e.id desc limit 200", [accountId]),
      this.db.query("select max(at) as at, kind, coalesce(place, detail) as place, count(*)::int as n from events where account_id = $1 and kind like 'login.%' group by kind, coalesce(place, detail), date_trunc('day', at) order by 1 desc limit 50", [accountId]),
    ]);
    return [
      ...done.map((r) => ({ at: iso(r['at'])!, kind: r['kind'] as string, deviceName: r['name'] as string | null, detail: r['detail'] as string | null, place: r['place'] as string | null })),
      ...failed.map((r) => ({ at: iso(r['at'])!, kind: r['kind'] as string, deviceName: null, detail: null, place: r['place'] as string | null, count: r['n'] as number })),
    ].sort((a, b) => b.at.localeCompare(a.at));
  }

  async openSession(accountId: string, id: string, hostId: string, viewerId: string, place: string | null): Promise<void> {
    await this.db.query('insert into remote_sessions(id, account_id, host_id, viewer_id) values ($1,$2,$3,$4)', [id, accountId, hostId, viewerId]);
    await this.log(accountId, viewerId, 'session.opened', (await this.row(accountId, hostId))?.name ?? null, place);
  }

  /**
   * A session that ended only because a side was out of reach, or that was running when the server stopped.
   * Null if someone ended it, or if either device may no longer take part.
   */
  async lostSession(accountId: string, id: string): Promise<{ hostId: string; viewerId: string } | null> {
    const r = (await this.db.query(
      `select s.host_id, s.viewer_id from remote_sessions s join devices h on h.id = s.host_id join devices v on v.id = s.viewer_id
       where s.id = $1 and s.account_id = $2 and (s.ended_at is null or s.end_reason = 'disconnected') and h.status = 'approved' and v.status = 'approved'`, [id, accountId]))[0];
    return r ? { hostId: r['host_id'], viewerId: r['viewer_id'] } : null;
  }

  async reopenSession(id: string): Promise<void> {
    await this.db.query('update remote_sessions set ended_at = null, end_reason = null where id = $1', [id]);
  }

  async closeSession(id: string, reason: string): Promise<void> {
    const r = (await this.db.query(
      'update remote_sessions set ended_at = now(), end_reason = $2 where id = $1 and ended_at is null returning account_id, viewer_id, host_id', [id, reason]))[0];
    if (r) await this.log(r['account_id'], r['viewer_id'], 'session.ended', (await this.row(r['account_id'], r['host_id']))?.name ?? null);
  }
}
