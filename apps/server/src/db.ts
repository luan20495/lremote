import { PGlite } from '@electric-sql/pglite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';

/** Columns are typed where a row is used; PostgreSQL knows them, TypeScript cannot. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Row = Record<string, any>;
export type Query = <T extends Row = Row>(sql: string, params?: unknown[]) => Promise<T[]>;

/** A thin layer so the same SQL runs on real PostgreSQL and on PGlite. */
export abstract class Db {
  abstract query: Query;
  abstract transaction<T>(fn: (q: Query) => Promise<T>): Promise<T>;
  abstract close(): Promise<void>;
}

const MIGRATIONS: string[] = [
  `
  create table accounts (
    id uuid primary key,
    email text not null unique,
    password_hash text not null,
    created_at timestamptz not null default now()
  );
  create table devices (
    id uuid primary key,
    account_id uuid not null references accounts(id) on delete cascade,
    name text not null,
    platform text not null,
    can_host boolean not null,
    public_key text not null unique,
    status text not null check (status in ('pending','approved','revoked')),
    approved_by uuid references devices(id) on delete set null,
    approval_sig text,
    created_at timestamptz not null default now(),
    last_seen_at timestamptz
  );
  create index devices_account on devices(account_id);
  create table recovery_codes (
    account_id uuid not null references accounts(id) on delete cascade,
    code_hash text not null,
    used_at timestamptz,
    primary key (account_id, code_hash)
  );
  create table remote_sessions (
    id uuid primary key,
    account_id uuid not null references accounts(id) on delete cascade,
    host_id uuid not null references devices(id) on delete cascade,
    viewer_id uuid not null references devices(id) on delete cascade,
    opened_at timestamptz not null default now(),
    ended_at timestamptz,
    end_reason text
  );
  create table events (
    id bigserial primary key,
    account_id uuid not null references accounts(id) on delete cascade,
    device_id uuid references devices(id) on delete set null,
    kind text not null,
    detail text,
    at timestamptz not null default now()
  );
  create index events_account on events(account_id, at desc);
  `,
  `
  create table relay_usage (
    day date primary key,
    bytes bigint not null
  );
  `,
  `
  alter table events add column place text;
  alter table devices add column signed_in_at timestamptz not null default now();
  alter table accounts add column second_secret text;
  alter table accounts add column second_step bigint not null default 0;
  create table limits (
    key text primary key,
    count int not null,
    reset bigint not null
  );
  create table relay_names (
    name text primary key,
    device_id uuid not null,
    until bigint not null
  );
  `,
  `
  alter table accounts add column record text;
  alter table accounts add column salt text;
  alter table accounts add column moved boolean not null default false;
  create table kept (
    name text primary key,
    value text not null
  );
  `,
  'alter table devices add column passkey jsonb;',
];

async function migrate(db: Db, exec: (sql: string) => Promise<unknown>): Promise<void> {
  await exec('create table if not exists schema_version (version int primary key)');
  const done = (await db.query('select coalesce(max(version), 0)::int as v from schema_version'))[0]!['v'] as number;
  for (let i = done; i < MIGRATIONS.length; i++) {
    await exec(`begin; ${MIGRATIONS[i]} insert into schema_version values (${i + 1}); commit;`);
  }
}

class PgDb extends Db {
  private readonly pool: pg.Pool;
  constructor(url: string) {
    super();
    this.pool = new pg.Pool({ connectionString: url, max: 10 });
    this.pool.on('error', (e) => console.error('PostgreSQL:', e.message));
  }
  query: Query = async (sql, params = []) => (await this.pool.query(sql, params)).rows;
  async transaction<T>(fn: (q: Query) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try {
      await c.query('begin');
      const out = await fn(async (sql, params = []) => (await c.query(sql, params)).rows);
      await c.query('commit');
      return out;
    } catch (e) {
      await c.query('rollback');
      throw e;
    } finally {
      c.release();
    }
  }
  exec = (sql: string) => this.pool.query(sql);
  close = () => this.pool.end();
}

class LiteDb extends Db {
  constructor(private readonly lite: PGlite) {
    super();
  }
  query: Query = async (sql, params = []) => (await this.lite.query(sql, params)).rows as never;
  transaction<T>(fn: (q: Query) => Promise<T>): Promise<T> {
    return this.lite.transaction((tx) => fn(async (sql, params = []) => (await tx.query(sql, params)).rows as never));
  }
  exec = (sql: string) => this.lite.exec(sql);
  close = () => this.lite.close();
}

export async function openDb(url: string | null, dataDir: string): Promise<Db> {
  if (url) {
    const db = new PgDb(url);
    await migrate(db, db.exec);
    return db;
  }
  const dir = dataDir === ':memory:' ? undefined : join(dataDir, 'pglite');
  if (dir) mkdirSync(dir, { recursive: true });
  const db = new LiteDb(await PGlite.create(dir));
  await migrate(db, db.exec);
  return db;
}
