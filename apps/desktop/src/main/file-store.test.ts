import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { FileStore } from './file-store.js';

const folder = mkdtempSync(join(tmpdir(), 'lremote-files-'));
after(() => rmSync(folder, { recursive: true, force: true }));
const store = new FileStore(() => folder);
const text = (s: string) => new TextEncoder().encode(s);
const receive = async (name: string, content: string, owner = 1) => {
  const r = await store.create(owner, name, text(content).length);
  assert.ok('id' in r);
  await store.write(owner, r.id, text(content));
  return { id: r.id, name: await store.finish(owner, r.id) };
};

test('a file gets its own name, or one with a number; what is there stays as it is', async () => {
  writeFileSync(join(folder, 'a.tar.gz'), 'mine');
  assert.equal((await receive('a.tar.gz', 'new')).name, 'a.tar (2).gz');
  assert.equal((await receive('a.tar.gz', 'newer')).name, 'a.tar (3).gz');
  mkdirSync(join(folder, 'folder'));
  assert.equal((await receive('folder', 'x')).name, 'folder (2)');
  assert.equal(readFileSync(join(folder, 'a.tar.gz'), 'utf8'), 'mine');
  assert.equal(readFileSync(join(folder, 'a.tar (3).gz'), 'utf8'), 'newer');
});
test('no name leads out of the folder', async () => {
  const before = readdirSync(join(folder, '..')).length;
  for (const name of ['../out.txt', '..\\out.txt', '/tmp/out.txt', '..', '.', 'C:\\Windows\\out.txt']) {
    const got = (await receive(name, 'x')).name;
    assert.ok(readdirSync(folder).includes(got), `${name} became ${got}`);
  }
  assert.equal(readdirSync(join(folder, '..')).length, before);
});
test('nothing is left behind after a stop, a missing part or the end of its window', async () => {
  const parts = () => readdirSync(folder).filter((f) => f.endsWith('.lremote-part')).length;
  const ids = await Promise.all([1, 2, 2].map(async (owner) => { const r = await store.create(owner, 'x', 5); assert.ok('id' in r); return r.id; }));
  assert.equal(parts(), 3);
  await assert.rejects(store.finish(1, ids[0]!), /missing/);
  await assert.rejects(store.write(1, ids[0]!, text('too much')), /more than announced/);
  await assert.rejects(store.write(1, ids[1]!, text('x')), /no such file/, 'of another window');
  await store.abort(1, ids[1]!);
  assert.equal(parts(), 3, 'another window cannot stop it either');
  await store.abort(1, ids[0]!);
  assert.equal(parts(), 2);
  await store.release(2);
  assert.equal(parts(), 0);
});
test('says when the disk has no room', async () => {
  assert.deepEqual(await store.create(1, 'x', Number.MAX_SAFE_INTEGER), { why: 'space' });
});
test('reads only what was chosen, and only for the window it was chosen for', async () => {
  const path = join(folder, 'báo cáo.txt');
  writeFileSync(path, '0123456789');
  const [f, ...rest] = await store.choose(1, [path, folder, join(folder, 'missing')]);
  assert.equal(rest.length, 0, 'folders and missing files are left out');
  assert.deepEqual([f!.name, f!.size], ['báo cáo.txt', 10]);
  assert.equal(new TextDecoder().decode(await store.read(1, f!.id, 8, 100)), '89');
  await assert.rejects(store.read(2, f!.id, 0, 1), /no such file/);
  await store.close(1, f!.id);
  await assert.rejects(store.read(1, f!.id, 0, 1), /no such file/);
});
