import { argon2id, argon2Verify } from 'hash-wasm';
import { randomBytes } from 'node:crypto';

/** Argon2id, tham số tối thiểu OWASP khuyên: 19 MiB, 2 vòng, 1 luồng. Bản WASM nên chạy như nhau trên mọi máy. */
export const hash = (password: string): Promise<string> =>
  argon2id({ password: password.normalize('NFC'), salt: randomBytes(16), parallelism: 1, iterations: 2, memorySize: 19_456, hashLength: 32, outputType: 'encoded' });

/** Cùng một chữ có dấu, mỗi hệ gõ ra một dãy mã khác nhau, nên đưa về một dạng. Bản 0.1.1 trở về trước băm nguyên văn, vì vậy thử thêm dạng đó. */
export async function verifyHash(encoded: string, password: string): Promise<boolean> {
  const nfc = password.normalize('NFC');
  return (await argon2Verify({ password: nfc, hash: encoded })) || (nfc !== password && (await argon2Verify({ password, hash: encoded })));
}
