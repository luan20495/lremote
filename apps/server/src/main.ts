import { networkInterfaces } from 'node:os';
import { start } from './app.js';
import { loadConfig } from './config.js';

const config = loadConfig();
const running = await start(config);
console.log(`NoiDesk đang chạy: ${running.url}`);
if (running.fingerprint) {
  for (const i of Object.values(networkInterfaces()).flat()) {
    if (i && !i.internal && i.family === 'IPv4') console.log(`  Trong mạng LAN:  https://${i.address}:${running.port}`);
  }
  console.log(`  Vân tay chứng chỉ (so với hộp thoại trong app):\n  ${running.fingerprint}`);
}
console.log(config.databaseUrl ? '  Dữ liệu: PostgreSQL' : `  Dữ liệu: PGlite trong ${config.dataDir}`);
if (!config.turnUrls.length) console.log('  Chưa có TURN: hai máy khác mạng có thể không nối được với nhau.');
if (!config.signupCode) console.log('  Đăng ký: chỉ tài khoản đầu tiên. Đặt SIGNUP_CODE để mời thêm người.');

let closing = false;
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    if (closing) process.exit(1);
    closing = true;
    void running.close().then(() => process.exit(0));
  });
}
