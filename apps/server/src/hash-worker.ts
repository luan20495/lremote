/** Argon2 away from the main thread, so that whoever sends many passwords cannot hold up everything else. */
import { argon2id, argon2Verify } from 'hash-wasm';
import { randomBytes } from 'node:crypto';
import { parentPort } from 'node:worker_threads';

export type HashJob = { id: number; password: string; hash?: string };
export type HashDone = { id: number; ok: string | boolean } | { id: number; error: string };

parentPort!.on('message', ({ id, password, hash }: HashJob) => {
  // OWASP's minimum for Argon2id: 19 MiB, 2 passes, 1 lane. The WASM build behaves the same everywhere.
  const work = hash === undefined
    ? argon2id({ password, salt: randomBytes(16), parallelism: 1, iterations: 2, memorySize: 19_456, hashLength: 32, outputType: 'encoded' })
    : argon2Verify({ password, hash });
  work.then((ok) => parentPort!.postMessage({ id, ok } satisfies HashDone), (e: unknown) => parentPort!.postMessage({ id, error: e instanceof Error ? e.message : String(e) } satisfies HashDone));
});
