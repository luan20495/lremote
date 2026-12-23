import { APP_NAME } from '@noidesk/protocol';
import { lanAddresses, shortPrint, start } from './app.js';
import { loadConfig } from './config.js';

const config = loadConfig();
const running = await start(config);
console.log(`${APP_NAME} is running: ${running.url}`);
if (running.fingerprint) {
  for (const ip of lanAddresses()) console.log(`  On the LAN:  https://${ip}:${running.port}`);
  console.log(`  Server code (compare with the dialog in the app): ${shortPrint(running.fingerprint)}`);
}
console.log(config.databaseUrl ? '  Data: PostgreSQL' : `  Data: PGlite in ${config.dataDir}`);
if (!config.turnUrls.length && !config.cloudflareTurn) console.log('  No TURN: machines on different networks may fail to connect.');
if (!config.signupCode) console.log('  Sign-up: first account only. Set SIGNUP_CODE to invite more people.');

let closing = false;
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    if (closing) process.exit(1);
    closing = true;
    void running.close().then(() => process.exit(0));
  });
}
