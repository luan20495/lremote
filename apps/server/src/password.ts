import { Inject, Injectable } from '@nestjs/common';
import { newSalt, opaque, type ProofAnswer } from '@lremote/protocol';
import { createHmac, randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { SECRET } from './config.js';
import { Db } from './db.js';
import { fail } from './limits.js';
import { lock, unlock } from './second.js';
import { str } from './validate.js';
import type { HashDone, HashJob } from './hash-worker.js';

/** The desktop app puts the worker's whole code here when it bundles the server, because its files live in an archive. */
declare const HASH_WORKER: string | undefined;

/**
 * Who comes first. stranger: a sign-in from the internet by a device nobody knows; door: the same while an approved device is
 * letting a new one in. Those wait behind everyone else, and only a few of them.
 */
export type Turn = 'first' | 'door' | 'stranger';
const MOST_WAITING: Record<Turn, number> = { first: Infinity, door: 12, stranger: 4 };

interface Task { job: HashJob; turn: Turn; ok(v: string | boolean): void; no(e: Error): void }
let worker: Worker | null = null;
let running: Task | null = null;
const waiting: Record<Turn, Task[]> = { first: [], door: [], stranger: [] };
let last = 0;

function next(): void {
  if (running) return;
  running = waiting.first.shift() ?? waiting.door.shift() ?? waiting.stranger.shift() ?? null;
  if (!running) return void worker?.unref();
  if (!worker) {
    const w = (worker = typeof HASH_WORKER === 'string' ? new Worker(HASH_WORKER, { eval: true }) : new Worker(new URL('./hash-worker.js', import.meta.url)));
    w.on('message', (m: HashDone) => {
      const t = running;
      if (t?.job.id !== m.id) return;
      running = null;
      if ('error' in m) t.no(new Error(m.error));
      else t.ok(m.ok);
      next();
    });
    const lost = (e?: unknown) => {
      if (worker !== w) return;
      worker = null;
      const t = running;
      running = null;
      t?.no(e instanceof Error ? e : new Error('the hash worker ended'));
      next();
    };
    w.on('error', lost);
    w.on('exit', () => lost());
  }
  worker.ref();
  worker.postMessage(running.job);
}

function run(turn: Turn, job: Omit<HashJob, 'id'>): Promise<string | boolean> {
  if (waiting[turn].length >= MOST_WAITING[turn]) return Promise.reject(fail(429, 'busy', 'Máy chủ đang bận. Thử lại sau vài giây.'));
  return new Promise((ok, no) => {
    waiting[turn].push({ job: { ...job, id: ++last }, turn, ok, no });
    next();
  });
}

/** A proof that was started and is waiting for its second half. */
interface Begun<T> { state: string; user: string; data: T; turn: Turn; timer: NodeJS.Timeout; lapse(): void }
/** One guess each, so not finishing one counts as a wrong password. */
const PROOF_MS = 60_000;
const MOST_BEGUN: Record<Turn, number> = { first: 2000, door: 100, stranger: 100 };

const keyLost = () => fail(503, 'server_key', 'Tệp khoá của máy chủ bị mất hoặc bị thay. Trên máy làm máy chủ, mở Cài đặt, bấm Quên mật khẩu hiện tại để đặt lại.');

/** Accounts' passwords. The server never holds one: a record lets it check a proof, see proof.ts in the protocol package. */
@Injectable()
export class Passwords {
  private setup = '';
  private readonly begun = new Map<string, Begun<unknown>>();

  constructor(@Inject(Db) private readonly db: Db, @Inject(SECRET) private readonly secret: string) {}

  /** Loads the server's half of the protocol, and moves accounts from before 0.1.19 over. */
  async load(): Promise<void> {
    const kept = (await this.db.query("select value from kept where name = 'opaque'"))[0]?.['value'] as string | undefined;
    try {
      if (kept) this.setup = unlock(this.secret, 'opaque', kept);
      else await this.newSetup();
    } catch {
      // Everything else works without it, so the machines stay within reach. Nothing is written until a password is set again.
      console.error('passwords: server.key does not fit this database. Put the old file back, or set a new password on this machine ("Quên mật khẩu").');
      this.lost = true;
      return;
    }
    // This version leaves the old field empty, so whatever stands there is newer: someone went back to 0.1.18 for a while and set a password.
    for (const a of await this.db.query("select id, email, password_hash from accounts where password_hash <> ''")) {
      const old = /^\$argon2id\$v=19\$m=19456,t=2,p=1\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/.exec(a['password_hash']);
      if (!old) { console.error('passwords: an account has a hash of an unknown kind; reset its password on this machine'); continue; }
      const url = (b64: string) => Buffer.from(b64, 'base64').toString('base64url');
      const record = await this.record(a['email'], { stretched: url(old[2]!) });
      await this.db.query("update accounts set record = $2, salt = $3, password_hash = '', moved = true where id = $1", [a['id'], record, url(old[1]!)]);
    }
  }

  /** The records cannot be used without the setup that they were made with. */
  private lost = false;
  private async newSetup(): Promise<void> {
    this.setup = (await opaque()).server.createSetup();
    await this.db.query("insert into kept(name, value) values ('opaque', $1) on conflict (name) do update set value = excluded.value", [lock(this.secret, 'opaque', this.setup)]);
  }

  /** Unknown emails have a salt as well, always the same one, so nobody learns which ones exist. */
  private noSalt = (user: string) => createHmac('sha256', this.secret).update(`salt\n${user}`).digest().subarray(0, 16).toString('base64url');
  async salt(user: string): Promise<string> {
    return ((await this.db.query('select salt from accounts where email = $1', [user]))[0]?.['salt'] as string | null | undefined) ?? this.noSalt(user);
  }

  /** The first half. `lapse` runs when the second one does not come. */
  async begin<T>(user: string, start: unknown, data: T, lapse: () => void, turn: Turn = 'first'): Promise<ProofAnswer> {
    if (this.lost) throw keyLost();
    const record = ((await this.db.query('select record from accounts where email = $1', [user]))[0]?.['record'] ?? null) as string | null;
    const { server } = await opaque();
    let r: { serverLoginState: string; loginResponse: string };
    try {
      r = server.startLogin({ serverSetup: this.setup, userIdentifier: user, registrationRecord: record, startLoginRequest: str(start, 'start', 1000) });
    } catch {
      throw fail(400, 'invalid', 'start không hợp lệ');
    }
    if (this.waiting[turn] >= MOST_BEGUN[turn]) throw fail(429, 'busy', 'Máy chủ đang bận. Thử lại sau vài giây.');
    const id = randomUUID();
    this.begun.set(id, { state: r.serverLoginState, user, data, turn, lapse, timer: setTimeout(() => { this.forget(id); lapse(); }, PROOF_MS).unref() });
    this.waiting[turn]++;
    return { id, answer: r.loginResponse };
  }
  /** Counted for each on its own, so that nobody from outside takes the places of the others. */
  private readonly waiting: Record<Turn, number> = { first: 0, door: 0, stranger: 0 };
  private forget(id: string): void {
    const b = this.begun.get(id);
    if (b) this.waiting[b.turn]--;
    this.begun.delete(id);
  }
  /** The second half, once. `key`: null when the password was wrong. */
  async finish<T>(proof: unknown): Promise<{ key: string | null; data: T }> {
    const { id, finish } = (proof && typeof proof === 'object' ? proof : {}) as Record<string, unknown>;
    const b = this.begun.get(str(id, 'proof', 40)) as Begun<T> | undefined;
    if (!b) throw fail(409, 'proof_gone', 'Đã quá lâu, hãy nhập lại mật khẩu.');
    this.forget(id as string);
    clearTimeout(b.timer);
    try {
      return { key: (await opaque()).server.finishLogin({ serverLoginState: b.state, finishLoginRequest: str(finish, 'finish', 1000, 0) }).sessionKey, data: b.data };
    } catch {
      return { key: null, data: b.data };
    }
  }

  /** For a new password: the answer to an Enroller, whose record then goes into the account. */
  async enroll(user: string, start: unknown): Promise<string> {
    if (this.lost) throw keyLost();
    try {
      return (await opaque()).server.createRegistrationResponse({ serverSetup: this.setup, userIdentifier: user, registrationRequest: str(start, 'start', 1000) }).registrationResponse;
    } catch {
      throw fail(400, 'invalid', 'start không hợp lệ');
    }
  }

  /** Where the password itself is at hand: typed at the server machine, or sent by an app from before 0.1.19. */
  async make(user: string, password: string): Promise<{ record: string; salt: string }> {
    if (this.lost) throw keyLost();
    const salt = newSalt();
    return { salt, record: await this.record(user, { password, salt }) };
  }
  /** The same on the server machine, which is also the way out when server.key is gone: no other password works any more then. */
  async makeHere(user: string, password: string): Promise<{ record: string; salt: string }> {
    if (this.lost) {
      await this.newSetup();
      await this.db.query("update accounts set record = null, salt = null, password_hash = ''");
      this.lost = false;
    }
    return this.make(user, password);
  }
  private record = (user: string, salted: HashJob['salted']) => run('first', { setup: this.setup, user, salted }) as Promise<string>;
  async check(user: string, password: string, turn: Turn = 'first'): Promise<boolean> {
    if (this.lost) throw keyLost();
    const a = (await this.db.query('select record, salt from accounts where email = $1', [user]))[0];
    return (await run(turn, { setup: this.setup, user, salted: { password, salt: (a?.['salt'] as string | null) ?? this.noSalt(user) }, record: (a?.['record'] as string | null) ?? null })) === true;
  }

  close(): void {
    for (const b of this.begun.values()) clearTimeout(b.timer);
    this.begun.clear();
  }
}
