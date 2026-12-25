/**
 * Proves the password without sending it, by the OPAQUE protocol (RFC 9807), and then encrypts what goes with it.
 * Whoever carries the messages, the tunnel included, learns neither the password nor anything to guess it with.
 *
 * What goes into OPAQUE is not the password itself but its Argon2id hash with the account's salt. Accounts from before had
 * just that stored, so they could be moved over without asking anyone for the password.
 */
import { fromBase64Url as fromB64, toBase64Url as toB64 } from './crypto.js';

/** OWASP's minimum for Argon2id: 19 MiB, 2 passes, 1 lane. Changing it needs a new kind of salt, or nobody can sign in any more. */
const COST = { parallelism: 1, iterations: 2, memorySize: 19_456, hashLength: 32 } as const;
const STRETCH = { 'argon2id-custom': { memory: COST.memorySize, iterations: COST.iterations, parallelism: COST.parallelism } };

/** Both are WebAssembly and take a moment to load, so only when a password is typed. */
export const opaque = async () => {
  const lib = await import('@serenity-kit/opaque');
  await lib.ready;
  return lib;
};

/** Systems encode the same accented letter differently, so normalise first. */
export async function stretch(password: string, salt: string): Promise<string> {
  const { argon2id } = await import('hash-wasm');
  return toB64(await argon2id({ password: password.normalize('NFC'), salt: fromB64(salt), ...COST, outputType: 'binary' }));
}

export const newSalt = () => toB64(crypto.getRandomValues(new Uint8Array(16)));

/** What the server answers to the first message. */
export interface ProofAnswer { id: string; answer: string }
/** What stands in for a password in a request. `finish` is empty when the password was wrong, which only this side can tell. */
export interface Proof { id: string; finish: string }

export interface Prover {
  start: string;
  /** null: the password is wrong, or the server does not know it either. */
  finish(answer: string): { finish: string; key: string } | null;
}
/** `stretched`: from stretch(). */
export async function prover(stretched: string): Promise<Prover> {
  const { client } = await opaque();
  const { clientLoginState, startLoginRequest } = client.startLogin({ password: stretched });
  return {
    start: startLoginRequest,
    finish(loginResponse) {
      const r = client.finishLogin({ clientLoginState, loginResponse, password: stretched, keyStretching: STRETCH });
      return r ? { finish: r.finishLoginRequest, key: r.sessionKey } : null;
    },
  };
}

export interface Enroller {
  start: string;
  /** The record that the server keeps in place of a password. */
  finish(answer: string): string;
}
export async function enroller(stretched: string): Promise<Enroller> {
  const { client } = await opaque();
  const { clientRegistrationState, registrationRequest } = client.startRegistration({ password: stretched });
  return {
    start: registrationRequest,
    finish: (registrationResponse) => client.finishRegistration({ clientRegistrationState, registrationResponse, password: stretched, keyStretching: STRETCH }).registrationRecord,
  };
}

/**
 * Encrypts what belongs to a proof with the key that both sides got from it: AES-256-GCM. `about` says what it is for, such as
 * the path of the request, so that nobody on the way can use it for something else.
 */
async function sealKey(key: string, to: 'server' | 'client'): Promise<CryptoKey> {
  const raw = await crypto.subtle.importKey('raw', fromB64(key), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info: new TextEncoder().encode(`lremote-seal-v1\nto ${to}`) }, raw, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
export async function seal(key: string, to: 'server' | 'client', about: string, value: unknown): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(about) }, await sealKey(key, to), new TextEncoder().encode(JSON.stringify(value))));
  const out = new Uint8Array(iv.length + body.length);
  out.set(iv);
  out.set(body, iv.length);
  return toB64(out);
}
export async function unseal<T = Record<string, unknown>>(key: string, to: 'server' | 'client', about: string, text: string): Promise<T> {
  const all = fromB64(text);
  const body = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.subarray(0, 12), additionalData: new TextEncoder().encode(about) }, await sealKey(key, to), all.subarray(12));
  return JSON.parse(new TextDecoder().decode(body)) as T;
}
