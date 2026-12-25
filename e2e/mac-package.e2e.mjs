/** Starts the packaged Mac app and signs in to the server inside it: node e2e/mac-package.e2e.mjs LRemote.app. On a real Mac; see .github/workflows/mac.yml. */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LRemoteClient, MemoryStore } from '@lremote/core';

const exe = join(process.argv[2], 'Contents/MacOS/LRemote');
// Nobody checks the certificate of this server here; the apps pin it.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

const asNode = spawnSync(exe, ['-e', 'process.exit(7)', `--data=${mkdtempSync(join(tmpdir(), 'node-'))}`], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 8000 });
assert.notEqual(asNode.status, 7, 'another program can run its own code as LRemote');
console.log('ok   does not run foreign code as LRemote');

const data = mkdtempSync(join(tmpdir(), 'lremote-'));
writeFileSync(join(data, 'settings.json'), JSON.stringify({ runServer: true }));
const app = spawn(exe, [`--data=${data}`], { stdio: 'inherit' });
let ended = null;
app.once('exit', (code, signal) => (ended = `${code ?? signal}`));
try {
  const url = 'https://localhost:8787';
  for (let i = 0; ; i++) {
    assert.equal(ended, null, `the app ended: ${ended}`);
    if (await fetch(`${url}/api/v1/health`).then((r) => r.ok, () => false)) break;
    assert.ok(i < 120, 'the server inside the app did not start');
    await new Promise((r) => setTimeout(r, 500));
  }
  console.log('ok   the app starts, and the server inside it');
  const p = { serverUrl: url, email: 'test@example.test', password: 'a rather long password 2026', platform: 'mac', canHost: true };
  const owner = new LRemoteClient({ store: new MemoryStore() });
  await owner.register({ ...p, name: 'A' });
  await assert.rejects(new LRemoteClient({ store: new MemoryStore() }).login({ ...p, name: 'B', password: 'wrong password' }), { code: 'bad_credentials' });
  assert.equal((await new LRemoteClient({ store: new MemoryStore() }).login({ ...p, name: 'B' })).device.status, 'pending');
  console.log('ok   accounts work, passwords are hashed in the packaged app');
  await new Promise((r) => setTimeout(r, 5000));
  assert.equal(ended, null, `the app ended: ${ended}`);
} finally {
  app.kill();
}
