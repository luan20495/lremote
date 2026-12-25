/**
 * How the app talks to the server when Windows runs it as a service: through files in one folder that only the
 * service and the person who turned it on can open. That is the same rule as before, "only someone at this machine",
 * and needs no extra door on the network. Requests are encrypted because they can hold a new password.
 */
import type { AccessState } from '@lremote/server';
import { constants, createCipheriv, createDecipheriv, generateKeyPairSync, privateDecrypt, publicEncrypt, randomBytes, type KeyObject } from 'node:crypto';

export interface ServiceStatus {
  version: string;
  port: number;
  tunnel: number | null;
  /** Since 0.1.20. */
  access?: AccessState;
  fingerprint: string;
  code: string;
  addresses: string[];
  /** Changes on every start of the server. */
  publicKey: string;
}
export type Ask = { do: 'emails' } | { do: 'reset-password'; email: string; next: string };

export const ASK = /^ask-([0-9a-f-]{36})\.json$/;
export const askFile = (id: string) => `ask-${id}.json`;
export const answerFile = (id: string) => `answer-${id}.json`;

const padding = { padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' };

export function newKeys(): { publicKey: string; privateKey: KeyObject } {
  const k = generateKeyPairSync('rsa', { modulusLength: 3072 });
  return { privateKey: k.privateKey, publicKey: k.publicKey.export({ type: 'spki', format: 'pem' }) as string };
}

export function seal(publicKey: string, ask: Ask): string {
  const [key, iv] = [randomBytes(32), randomBytes(12)];
  const c = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(JSON.stringify(ask), 'utf8'), c.final()]);
  const b64 = (b: Buffer) => b.toString('base64');
  return JSON.stringify({ key: b64(publicEncrypt({ key: publicKey, ...padding }, key)), iv: b64(iv), tag: b64(c.getAuthTag()), body: b64(body) });
}

export function open(privateKey: KeyObject, text: string): Ask {
  const m = JSON.parse(text) as Record<'key' | 'iv' | 'tag' | 'body', string>;
  const d = createDecipheriv('aes-256-gcm', privateDecrypt({ key: privateKey, ...padding }, Buffer.from(m.key, 'base64')), Buffer.from(m.iv, 'base64'), { authTagLength: 16 });
  d.setAuthTag(Buffer.from(m.tag, 'base64'));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(m.body, 'base64')), d.final()]).toString('utf8')) as Ask;
}
