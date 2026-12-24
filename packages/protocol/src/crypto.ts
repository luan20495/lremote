/** ECDSA P-256 device keys through WebCrypto. Works in browsers, Electron and Node. */

const KEY = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const SIGN = { name: 'ECDSA', hash: 'SHA-256' } as const;
const enc = new TextEncoder();

export function toBase64Url(data: ArrayBuffer | Uint8Array): string {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new Error('invalid base64url');
  const s = atob(text.replaceAll('-', '+').replaceAll('_', '/'));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** The private key is created non-extractable: app code can sign with it but cannot read it. */
export async function generateDeviceKey(): Promise<{ privateKey: CryptoKey; publicKey: string }> {
  const pair = await crypto.subtle.generateKey(KEY, false, ['sign', 'verify']);
  const raw = await crypto.subtle.exportKey('raw', pair.publicKey);
  return { privateKey: pair.privateKey, publicKey: toBase64Url(raw) };
}

export async function sign(privateKey: CryptoKey, message: string): Promise<string> {
  return toBase64Url(await crypto.subtle.sign(SIGN, privateKey, enc.encode(message)));
}

export async function verify(publicKey: string, message: string, signature: string): Promise<boolean> {
  try {
    const raw = fromBase64Url(publicKey);
    if (raw.length !== 65) return false;
    const key = await crypto.subtle.importKey('raw', raw, KEY, false, ['verify']);
    return await crypto.subtle.verify(SIGN, key, fromBase64Url(signature), enc.encode(message));
  } catch {
    return false;
  }
}

// Leaves out characters that are easy to confuse (0 O 1 I L U).
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * A 12-character code that people compare by eye on two screens when approving a device.
 * The text in front of the key must stay as it is: two versions of the app have to show the same code.
 */
export async function deviceCode(publicKey: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(`noidesk-code-v1\n${publicKey}`)));
  let n = 0n;
  for (const b of hash) n = (n << 8n) | BigInt(b);
  let out = '';
  for (let i = 0; i < 12; i++) {
    if (i && i % 4 === 0) out += '-';
    out += ALPHABET[Number(n % BigInt(ALPHABET.length))];
    n /= BigInt(ALPHABET.length);
  }
  return out;
}

/**
 * Signed texts begin with the app's name. It was NoiDesk until 0.1.4, and devices update at different times, so
 * this version accepts both names and still signs with the first one. See "The old name" in docs/DEVELOPMENT.md.
 */
export type SignedName = 'lremote' | 'noidesk';
export const SIGNS_AS: SignedName = 'noidesk';

export const loginMessage = (nonce: string, email: string, name: SignedName = SIGNS_AS) => `${name}-login-v1\n${nonce}\n${email}`;
export const tokenMessage = (nonce: string, deviceId: string, name: SignedName = SIGNS_AS) => `${name}-token-v1\n${nonce}\n${deviceId}`;
export const approvalMessage = (accountId: string, deviceId: string, publicKey: string, name: SignedName = SIGNS_AS) =>
  `${name}-approve-v1\n${accountId}\n${deviceId}\n${publicKey}`;
export const signalMessage = (body: string, name: SignedName = SIGNS_AS) => `${name}-signal-v1\n${body}`;

/** Checks a signature over one of the texts above, under either name. */
export async function verifyNamed(publicKey: string, text: (name: SignedName) => string, signature: string): Promise<boolean> {
  return (await verify(publicKey, text('lremote'), signature)) || (await verify(publicKey, text('noidesk'), signature));
}
