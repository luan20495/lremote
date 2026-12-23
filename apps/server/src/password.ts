import { argon2id, argon2Verify } from 'hash-wasm';
import { randomBytes } from 'node:crypto';

/** Argon2id with OWASP's minimum: 19 MiB, 2 passes, 1 lane. The WASM build behaves the same everywhere. */
export const hash = (password: string): Promise<string> =>
  argon2id({ password: password.normalize('NFC'), salt: randomBytes(16), parallelism: 1, iterations: 2, memorySize: 19_456, hashLength: 32, outputType: 'encoded' });

/** Systems encode the same accented letter differently, so normalise first. Versions up to 0.1.1 hashed the raw text, so try that too. */
export async function verifyHash(encoded: string, password: string): Promise<boolean> {
  const nfc = password.normalize('NFC');
  return (await argon2Verify({ password: nfc, hash: encoded })) || (nfc !== password && (await argon2Verify({ password, hash: encoded })));
}
