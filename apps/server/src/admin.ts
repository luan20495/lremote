/** Lệnh quản trị, chạy trên chính máy chủ. Với PGlite phải tắt máy chủ trước. */
import { hash } from '@node-rs/argon2';
import { randomBytes } from 'node:crypto';
import { loadConfig } from './config.js';
import { openDb } from './db.js';

const [cmd, mail] = process.argv.slice(2);
if (cmd !== 'reset-password' || !mail) {
  console.error('Dùng: node dist/admin.js reset-password <email>');
  process.exit(2);
}
const config = loadConfig();
const db = await openDb(config.databaseUrl, config.dataDir);
const password = randomBytes(15).toString('base64url');
const done = await db.query('update accounts set password_hash = $2 where email = $1 returning id', [mail.toLowerCase(), await hash(password)]);
console.log(done.length ? `Mật khẩu tạm: ${password}\nĐăng nhập rồi đổi ngay.` : 'Không có tài khoản này.');
await db.close();
