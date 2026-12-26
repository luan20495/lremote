/**
 * Makes the key that signs updates and tells the app to accept it: node tools/update-key.mjs <new file>
 * Run it once, on the machine of whoever releases LRemote. The file it writes is the only thing that makes the apps accept an update,
 * so it stays out of this repository, out of chats and out of cloud folders, with a copy on a USB stick in a drawer. Only the
 * public half goes into the code, and this puts it there. --print only shows it. See docs/UPDATES.md.
 */
import { createCipheriv, generateKeyPairSync, randomBytes, scryptSync } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { askSecret } from './ask-secret.mjs';

const args = process.argv.slice(2).filter((a) => a !== '--print');
const target = args[0] && resolve(args[0]);
const keys = resolve(import.meta.dirname, '../apps/desktop/src/main/update/keys.ts');
const stop = (text) => { console.error(text); process.exit(1); };
if (!target) stop('Cách dùng: node tools/update-key.mjs <file mới, ngoài thư mục mã nguồn>');
if (!relative(resolve(import.meta.dirname, '..'), target).startsWith('..') && !/^[A-Za-z]:/.test(relative(resolve(import.meta.dirname, '..'), target))) stop('Khoá không được nằm trong thư mục mã nguồn. Chọn một chỗ khác.');
if (existsSync(target)) stop('File này đã có. Không ghi đè, vì mất khoá cũ là các app đang dùng không nhận bản mới nữa.');
const password = await askSecret('Đặt mật khẩu cho khoá (ít nhất 10 ký tự): ');
if (password.length < 10) stop('Mật khẩu quá ngắn, chưa tạo khoá.');
if ((await askSecret('Gõ lại mật khẩu: ')) !== password) stop('Hai lần gõ không giống nhau, chưa tạo khoá.');

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const open = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url');
const salt = randomBytes(16);
const iv = randomBytes(12);
const cipher = createCipheriv('aes-256-gcm', scryptSync(password, salt, 32, { N: 2 ** 17, r: 8, p: 1, maxmem: 2 ** 28 }), iv);
const sealed = Buffer.concat([cipher.update(privateKey.export({ format: 'der', type: 'pkcs8' })), cipher.final()]);
mkdirSync(dirname(target), { recursive: true });
writeFileSync(target, `${JSON.stringify({ for: 'lremote-update-v1', public: open, salt: salt.toString('base64url'), iv: iv.toString('base64url'), key: Buffer.concat([sealed, cipher.getAuthTag()]).toString('base64url') }, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
console.log(`\nĐã ghi khoá vào ${target}. Chép thêm một bản ra USB và cất đi. Không gửi file này cho ai.\n\nKhoá công khai, không cần giấu:\n\n    ${open}\n`);
if (args.length === process.argv.length - 2) {
  const code = readFileSync(keys, 'utf8');
  const next = code.replace(/(UPDATE_KEYS: readonly string\[\] = \[)([^\]]*)\]/, (_, a, b) => `${a}${b.trim() ? `${b.trim().replace(/,$/, '')}, ` : ''}'${open}']`);
  if (next === code) stop('Chưa thêm được khoá công khai vào keys.ts, hãy thêm tay.');
  writeFileSync(keys, next);
  console.log('Đã thêm khoá công khai vào apps/desktop/src/main/update/keys.ts. Commit file đó.');
}
