import { argon2id, argon2Verify } from 'hash-wasm';
import { randomBytes } from 'node:crypto';

/** Argon2id, tham số tối thiểu OWASP khuyên: 19 MiB, 2 vòng, 1 luồng. Bản WASM nên chạy như nhau trên mọi máy. */
export const hash = (password: string): Promise<string> =>
  argon2id({ password, salt: randomBytes(16), parallelism: 1, iterations: 2, memorySize: 19_456, hashLength: 32, outputType: 'encoded' });

export const verifyHash = (encoded: string, password: string): Promise<boolean> => argon2Verify({ password, hash: encoded });
