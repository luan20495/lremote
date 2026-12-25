import { Worker } from 'node:worker_threads';
import { fail } from './limits.js';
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

export const hash = (password: string) => run('first', { password: password.normalize('NFC') }) as Promise<string>;

/** Systems encode the same accented letter differently, so normalise first. Versions up to 0.1.1 hashed the raw text, so try that too. */
export async function verifyHash(encoded: string, password: string, turn: Turn = 'first'): Promise<boolean> {
  const nfc = password.normalize('NFC');
  return ((await run(turn, { password: nfc, hash: encoded })) || (nfc !== password && (await run(turn, { password, hash: encoded })))) === true;
}
