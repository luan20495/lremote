/** The slow part of passwords away from the main thread, so that whoever sends many of them cannot hold up everything else. */
import { enroller, opaque, prover, stretch } from '@lremote/protocol';
import { parentPort } from 'node:worker_threads';

/** `salted`: a password with its salt, or what stretch() made of them. `record`: check it; without one, make one. */
export type HashJob = { id: number; setup: string; user: string; salted: { password: string; salt: string } | { stretched: string }; record?: string | null };
export type HashDone = { id: number; ok: string | boolean } | { id: number; error: string };

async function work({ setup, user, salted, record }: HashJob): Promise<string | boolean> {
  const { server } = await opaque();
  const stretched = 'stretched' in salted ? salted.stretched : await stretch(salted.password, salted.salt);
  if (record === undefined) {
    const e = await enroller(stretched);
    return e.finish(server.createRegistrationResponse({ serverSetup: setup, userIdentifier: user, registrationRequest: e.start }).registrationResponse);
  }
  const p = await prover(stretched);
  return p.finish(server.startLogin({ serverSetup: setup, userIdentifier: user, registrationRecord: record, startLoginRequest: p.start }).loginResponse) !== null;
}

parentPort!.on('message', (job: HashJob) => {
  work(job).then((ok) => parentPort!.postMessage({ id: job.id, ok } satisfies HashDone), (e: unknown) => parentPort!.postMessage({ id: job.id, error: e instanceof Error ? e.message : String(e) } satisfies HashDone));
});
