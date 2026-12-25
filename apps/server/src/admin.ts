/** Admin command, run on the server itself. With PGlite, stop the server first. */
import { randomBytes } from 'node:crypto';
import { loadConfig, serverSecret } from './config.js';
import { openDb } from './db.js';
import { Passwords } from './password.js';

const [cmd, mail] = process.argv.slice(2);
if (cmd !== 'reset-password' || !mail) {
  console.error('Usage: node dist/admin.js reset-password <email>');
  process.exit(2);
}
const config = loadConfig();
const db = await openDb(config.databaseUrl, config.dataDir);
const password = randomBytes(15).toString('base64url');
const passwords = new Passwords(db, serverSecret(config.dataDir));
await passwords.load();
const user = mail.toLowerCase();
if (!(await db.query('select 1 from accounts where email = $1', [user])).length) {
  console.error('No such account.');
  process.exit(1);
}
const { record, salt } = await passwords.makeHere(user, password);
await db.query('update accounts set record = $2, salt = $3, moved = false, second_secret = null where email = $1', [user, record, salt]);
console.log(`Temporary password: ${password}\nSign in and change it right away.`);
await db.close();
