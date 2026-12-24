import { fromBase64Url, sign, toBase64Url, verify } from './crypto.js';
import { KEYS, type InputEvent } from './input.js';

/**
 * Input for windows with administrator rights. On Windows a small helper with higher rights presses the keys, and it
 * must not believe the app that passes them on: any program of the same person could take the app's place. So the
 * controlling device proves who it is to the helper itself, and encrypts every event for it.
 *
 *   helper -> viewer   its key for this one connection (P-256, for ECDH)
 *   viewer -> helper   a key of its own, and a signature with the device key over both
 *   viewer -> helper   events, AES-256-GCM, each with a higher number than the last
 *
 * The helper has a list of the devices it accepts, which only an administrator can change. The other half of this file
 * is apps/desktop/service/input.c; docs/WINDOWS-SERVICE.md explains the design.
 */
export const GUARD_VERSION = 1;

export interface Grant {
  key: string;
  sig: string;
}

/** `hostKey` names the machine, so that a grant for one machine is worth nothing on another. */
const grantText = (hostKey: string, helperKey: string, viewerKey: string) => `lremote-guard-v1\n${hostKey}\n${helperKey}\n${viewerKey}`;

const ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const;
const newKey = () => crypto.subtle.generateKey(ECDH, false, ['deriveBits']);
const rawKey = async (k: CryptoKey) => toBase64Url(await crypto.subtle.exportKey('raw', k));

async function sharedKey(mine: CryptoKey, theirs: string, text: string, use: KeyUsage): Promise<CryptoKey> {
  const other = await crypto.subtle.importKey('raw', fromBase64Url(theirs), ECDH, false, []);
  // Hashed once by itself, because that is the only form in which every version of Windows hands out the shared secret.
  const secret = new Uint8Array(await crypto.subtle.digest('SHA-256', await crypto.subtle.deriveBits({ name: 'ECDH', public: other }, mine, 256)));
  const label = new TextEncoder().encode(text);
  const all = new Uint8Array(secret.length + label.length);
  all.set(secret);
  all.set(label, secret.length);
  return crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', all), 'AES-GCM', false, [use]);
}

/** The number of the event, which never repeats under one key. */
function nonce(n: number): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(12);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
}

/** Layout of one event: a letter, then fixed fields, little-endian. Null for keys that Windows does not have. */
export function packInput(e: InputEvent): Uint8Array<ArrayBuffer> | null {
  const out = new Uint8Array(e.t === 'x' ? 1 + e.s.length * 2 : 10);
  const v = new DataView(out.buffer);
  const whole = (x: number) => Math.round(x * 65535);
  out[0] = e.t.charCodeAt(0);
  switch (e.t) {
    case 'm':
      v.setUint16(1, whole(e.x), true);
      v.setUint16(3, whole(e.y), true);
      return out.slice(0, 5);
    case 'b':
      out[1] = e.b;
      out[2] = e.d ? 1 : 0;
      v.setUint16(3, whole(e.x), true);
      v.setUint16(5, whole(e.y), true);
      return out.slice(0, 7);
    case 'w':
      // In thousandths, because trackpads scroll by fractions of a pixel.
      v.setInt32(1, Math.round(e.dx * 1000), true);
      v.setInt32(5, Math.round(e.dy * 1000), true);
      out[9] = e.s ? 1 : 0;
      return out;
    case 'z':
      v.setInt32(1, Math.round(e.d * 1000), true);
      return out.slice(0, 5);
    case 'k': {
      const scan = KEYS[e.c]?.win;
      if (!scan) return null;
      v.setUint16(1, scan, true);
      out[3] = e.d ? 1 : 0;
      return out.slice(0, 4);
    }
    case 'x':
      for (let i = 0; i < e.s.length; i++) v.setUint16(1 + i * 2, e.s.charCodeAt(i), true);
      return out;
    case 'r':
      return out.slice(0, 1);
  }
}

/** The controlling side. */
export class GuardedInput {
  private constructor(readonly grant: Grant, private readonly key: CryptoKey) {}

  static async create(deviceKey: CryptoKey, hostKey: string, helperKey: string): Promise<GuardedInput> {
    const pair = await newKey();
    const mine = await rawKey(pair.publicKey);
    const text = grantText(hostKey, helperKey, mine);
    return new GuardedInput({ key: mine, sig: await sign(deviceKey, text) }, await sharedKey(pair.privateKey, helperKey, text, 'encrypt'));
  }

  /** The number in the clear, then the encrypted event. */
  async seal(e: InputEvent): Promise<ArrayBuffer | null> {
    const plain = packInput(e);
    if (!plain) return null;
    const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce(e.n) }, this.key, plain));
    const out = new Uint8Array(4 + body.length);
    new DataView(out.buffer).setUint32(0, e.n, true);
    out.set(body, 4);
    return out.buffer;
  }
}

/** The helper's side, as input.c does it. For tests on systems other than Windows. */
export class GuardTwin {
  private key: CryptoKey | null = null;
  private constructor(readonly helperKey: string, private readonly secret: CryptoKey, private readonly hostKey: string, private readonly allowed: readonly string[]) {}

  static async create(hostKey: string, allowed: readonly string[]): Promise<GuardTwin> {
    const pair = await newKey();
    return new GuardTwin(await rawKey(pair.publicKey), pair.privateKey, hostKey, allowed);
  }

  async accept(deviceKey: string, g: Grant): Promise<boolean> {
    const text = grantText(this.hostKey, this.helperKey, g.key);
    if (this.key || !this.allowed.includes(deviceKey) || !(await verify(deviceKey, text, g.sig))) return false;
    this.key = await sharedKey(this.secret, g.key, text, 'decrypt');
    return true;
  }

  async open(message: ArrayBuffer): Promise<{ n: number; event: Uint8Array } | null> {
    if (!this.key || message.byteLength < 21) return null;
    const n = new DataView(message).getUint32(0, true);
    try {
      return { n, event: new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce(n) }, this.key, message.slice(4))) };
    } catch {
      return null;
    }
  }
}
