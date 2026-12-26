/** What an update says about itself, and whether to believe it. Free of Electron, so it can be tested alone and used by the tools. */
import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';

export interface UpdateFile { name: string; size: number; sha256: string }
export interface Manifest {
  version: string;
  /** Day of release, YYYY-MM-DD. */
  date: string;
  /** For people, in Vietnamese. Shown as plain text. */
  notes: string;
  /** By platform and processor, such as win32-x64. */
  files: Record<string, UpdateFile>;
}
/** As it travels: the exact text that was signed, and one signature or more. */
export interface SignedManifest { body: string; signatures: string[] }

/** Before the signed text, so that a signature made for something else can never pass for an update. */
const PURPOSE = 'lremote-update-v1\n';
export const signedBytes = (body: string) => Buffer.from(PURPOSE + body, 'utf8');
export const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
export const MAX_MANIFEST = 64 * 1024;
/** An installer is about 130 MB. */
const MAX_FILE = 400 * 1024 * 1024;

const VERSION = /^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/;
export const isVersion = (v: unknown): v is string => typeof v === 'string' && VERSION.test(v);
/** Above 0 when `a` is the later one. */
export function compareVersions(a: string, b: string): number {
  const [x, y] = [a, b].map((v) => VERSION.exec(v)?.slice(1).map(Number));
  if (!x || !y) throw new Error('not a version');
  return x[0]! - y[0]! || x[1]! - y[1]! || x[2]! - y[2]!;
}

function keyOf(raw: string): KeyObject | null {
  const bytes = Buffer.from(raw, 'base64url');
  if (bytes.length !== 32) return null;
  // The fixed start of an Ed25519 key in the form that Node reads.
  return createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), bytes]), format: 'der', type: 'spki' });
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** One name in one folder, so it can be neither a path nor an address. */
const isName = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(v) && !v.includes('..');

/** Throws unless one of `keys` signed exactly this. Nothing in it is looked at before that. */
export function readManifest(text: string, keys: readonly string[]): { manifest: Manifest; signed: SignedManifest } {
  if (Buffer.byteLength(text) > MAX_MANIFEST) throw new Error('the manifest is too large');
  const signed: unknown = JSON.parse(text);
  if (!isObject(signed) || typeof signed['body'] !== 'string' || !Array.isArray(signed['signatures'])) throw new Error('not a signed manifest');
  const { body, signatures } = signed as unknown as SignedManifest;
  const known = keys.flatMap((k) => keyOf(k) ?? []);
  const good = signatures.slice(0, 4).some((s) => {
    const sig = typeof s === 'string' ? Buffer.from(s, 'base64url') : null;
    return sig?.length === 64 && known.some((k) => verify(null, signedBytes(body), k, sig));
  });
  if (!good) throw new Error('nobody who may sign updates has signed this');
  const m: unknown = JSON.parse(body);
  if (!isObject(m) || !isVersion(m['version']) || typeof m['date'] !== 'string' || typeof m['notes'] !== 'string' || !isObject(m['files'])) throw new Error('the manifest is not complete');
  const files: Manifest['files'] = {};
  for (const [platform, f] of Object.entries(m['files'])) {
    if (!/^[a-z0-9]+-[a-z0-9]+$/.test(platform) || !isObject(f) || !isName(f['name']) || !Number.isInteger(f['size']) || (f['size'] as number) <= 0 || (f['size'] as number) > MAX_FILE || typeof f['sha256'] !== 'string' || !/^[0-9a-f]{64}$/.test(f['sha256'])) throw new Error(`the manifest is wrong about ${platform}`);
    files[platform] = { name: f['name'], size: f['size'] as number, sha256: f['sha256'] };
  }
  return { manifest: { version: m['version'], date: m['date'].slice(0, 10), notes: m['notes'].slice(0, 4000), files }, signed: { body, signatures } };
}

/** An update never goes back: an old version that was signed once may have a hole that is known by now. */
export function offerFor(m: Manifest, me: { version: string; platform: string }): { file: UpdateFile } | { byHand: true } | null {
  if (compareVersions(m.version, me.version) <= 0) return null;
  const file = m.files[me.platform];
  return file ? { file } : { byHand: true };
}
