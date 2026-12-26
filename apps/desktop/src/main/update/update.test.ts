import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';
import { compareVersions, offerFor, readManifest, signedBytes, type Manifest } from './manifest.js';

const maker = () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { raw: (publicKey.export({ format: 'jwk' }) as { x: string }).x, sign: (body: string) => sign(null, signedBytes(body), privateKey).toString('base64url'), other: (b: Buffer) => sign(null, b, privateKey).toString('base64url') };
};
const [owner, stranger] = [maker(), maker()];
const file = { name: 'LRemote-0.2.0.zip', size: 10, sha256: 'a'.repeat(64) };
const manifest = (m: Partial<Manifest> = {}): Manifest => ({ version: '0.2.0', date: '2027-01-02', notes: 'Mới', files: { 'win32-x64': file, 'linux-x64': file }, ...m });
const signed = (m: unknown, by = owner) => { const body = JSON.stringify(m); return JSON.stringify({ body, signatures: [by.sign(body)] }); };

test('versions compare as numbers', () => {
  assert.ok(compareVersions('0.1.21', '0.1.9') > 0);
  assert.ok(compareVersions('0.2.0', '0.1.99') > 0);
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
  assert.throws(() => compareVersions('1.0', '1.0.0'));
  assert.throws(() => compareVersions('1.0.0-beta', '1.0.0'));
});
test('only a manifest signed by a known key counts', () => {
  const keys = [owner.raw];
  assert.equal(readManifest(signed(manifest()), keys).manifest.version, '0.2.0');
  assert.throws(() => readManifest(signed(manifest(), stranger), keys), /signed/);
  assert.throws(() => readManifest(signed(manifest()), []), /signed/);
  const s = JSON.parse(signed(manifest())) as { body: string; signatures: string[] };
  assert.throws(() => readManifest(JSON.stringify({ ...s, body: s.body.replace('0.2.0', '0.3.0') }), keys), /signed/);
  assert.throws(() => readManifest(JSON.stringify({ ...s, signatures: [] }), keys), /signed/);
  // The same key, but the signature was made for something else.
  assert.throws(() => readManifest(JSON.stringify({ body: s.body, signatures: [owner.other(Buffer.from(s.body))] }), keys), /signed/);
  // A change of keys: signed by both.
  assert.ok(readManifest(JSON.stringify({ body: s.body, signatures: [stranger.sign(s.body), s.signatures[0]] }), keys));
});
test('a signed manifest still may not name paths, addresses or giants', () => {
  for (const f of [{ name: '../x' }, { name: 'a/b' }, { name: 'https://example.com/x' }, { name: '' }, { size: 0 }, { size: 1e12 }, { sha256: 'abc' }]) {
    assert.throws(() => readManifest(signed(manifest({ files: { 'win32-x64': { ...file, ...f } } })), [owner.raw]), /wrong about/, JSON.stringify(f));
  }
  assert.throws(() => readManifest(signed(manifest({ version: '1.0' })), [owner.raw]));
  assert.throws(() => readManifest('x'.repeat(100_000), [owner.raw]), /large/);
});
test('never back, never sideways, and by hand where there is no package for this machine', () => {
  const me = { version: '0.1.21', platform: 'linux-x64' };
  assert.deepEqual(offerFor(manifest(), me), { file });
  assert.equal(offerFor(manifest({ version: '0.1.21' }), me), null);
  assert.equal(offerFor(manifest({ version: '0.1.20' }), me), null);
  assert.deepEqual(offerFor(manifest(), { ...me, platform: 'darwin-arm64' }), { byHand: true });
});
