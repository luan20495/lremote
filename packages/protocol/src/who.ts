/**
 * Who is sitting there? Asked at the start of a session by the machine that is about to be controlled, because an approved
 * device may be lying around unlocked. The answers, and who checks them:
 * - `passkey`: Face ID, a fingerprint or a PIN through WebAuthn. The controlled machine checks the signature itself.
 * - `password`: the account's password, proved to the server for this one session. The server tells the controlled machine.
 * - `system`: an installed app asked the operating system. Its word, signed with the device key like every handshake message.
 */
import { fromBase64Url, toBase64Url, verify } from './crypto.js';

export type WhoAnswer = { by: 'system' } | { by: 'password' } | { by: 'passkey'; data: string; client: string; sig: string };

/** A device's passkey, signed with its device key, so the server cannot slip in another one. */
export interface Passkey {
  id: string;
  /** The name of the web site that it belongs to. */
  rp: string;
  /** COSE: -7 is ES256, as on phones and Macs; -257 is RS256, as with Windows Hello. */
  alg: -7 | -257;
  /** SubjectPublicKeyInfo, base64url. */
  key: string;
  sig: string;
}
export const passkeyMessage = (deviceId: string, k: Omit<Passkey, 'sig'>) => `lremote-passkey-v1\n${deviceId}\n${k.id}\n${k.rp}\n${k.alg}\n${k.key}`;

export function parsePasskey(v: unknown): Passkey | null {
  const k = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const text = (x: unknown, most: number): x is string => typeof x === 'string' && x.length > 0 && x.length <= most;
  if (!text(k['id'], 1400) || !text(k['rp'], 255) || !text(k['key'], 2000) || !text(k['sig'], 200) || (k['alg'] !== -7 && k['alg'] !== -257)) return null;
  return { id: k['id'], rp: k['rp'], alg: k['alg'], key: k['key'], sig: k['sig'] };
}

/** ECDSA signatures of WebAuthn are DER; WebCrypto wants r and s, 32 bytes each. */
function plainSignature(der: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(64);
  if (der[0] !== 0x30 || der[1] !== der.length - 2) throw new Error('not a signature');
  let at = 2;
  for (const end of [32, 64]) {
    if (der[at] !== 2) throw new Error('not a signature');
    let n = der.subarray(at + 2, at + 2 + der[at + 1]!);
    at += 2 + der[at + 1]!;
    while (n.length > 32 && n[0] === 0) n = n.subarray(1);
    if (n.length > 32) throw new Error('not a signature');
    out.set(n, end - n.length);
  }
  return out;
}

/** What a passkey signs: good only for this question, in this session, from the machine with this key. */
export async function whoChallenge(nonce: string, sessionId: string, hostPublicKey: string): Promise<string> {
  return toBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`lremote-who-v1\n${nonce}\n${sessionId}\n${hostPublicKey}`))));
}

/** Whether the person at the device with this key has just confirmed for this `challenge`. */
export async function checkPasskey(deviceId: string, devicePublicKey: string, k: Passkey | null | undefined, challenge: string, a: Extract<WhoAnswer, { by: 'passkey' }>): Promise<boolean> {
  try {
    if (!k || !(await verify(devicePublicKey, passkeyMessage(deviceId, k), k.sig))) return false;
    const [data, client, sig] = [fromBase64Url(a.data), fromBase64Url(a.client), fromBase64Url(a.sig)];
    const said = JSON.parse(new TextDecoder().decode(client)) as Record<string, unknown>;
    if (said['type'] !== 'webauthn.get' || said['challenge'] !== challenge || said['crossOrigin'] === true) return false;
    const rp = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(k.rp)));
    // Flags: 1, somebody was there; 4, it was the person the device belongs to.
    if (data.length < 37 || (data[32]! & 5) !== 5 || rp.some((b, i) => b !== data[i])) return false;
    const signed = new Uint8Array(data.length + 32);
    signed.set(data);
    signed.set(new Uint8Array(await crypto.subtle.digest('SHA-256', client)), data.length);
    const spki = fromBase64Url(k.key);
    if (k.alg === -7) {
      const key = await crypto.subtle.importKey('spki', spki, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
      return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, plainSignature(sig), signed);
    }
    const key = await crypto.subtle.importKey('spki', spki, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    return await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, sig, signed);
  } catch {
    return false;
  }
}
export const newNonce = () => toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
