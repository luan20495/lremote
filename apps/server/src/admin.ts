/** Admin command, run on the server itself. With PGlite, stop the server first. */
import { randomBytes } from 'node:crypto';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { hash } from './password.js';

const [cmd, mail] = process.argv.slice(2);
if (cmd !== 'reset-password' || !mail) {
  console.error('Usage: node dist/admin.js reset-password <email>');
  process.exit(2);
}
const config = loadConfig();
const db = await openDb(config.databaseUrl, config.dataDir);
const password = randomBytes(15).toString('base64url');
const done = await db.query('update accounts set password_hash = $2, second_secret = null where email = $1 returning id', [mail.toLowerCase(), await hash(password)]);
console.log(done.length ? `Temporary password: ${password}\nSign in and change it right away.` : 'No such account.');
await db.close();
