import { lanAddresses, loadConfig, shortPrint, start } from '@noidesk/server';

const port = (process as unknown as { parentPort: { postMessage(m: unknown): void; on(e: 'message', fn: () => void): void } }).parentPort;
try {
  const r = await start(loadConfig());
  port.postMessage({ ok: true, port: r.port, fingerprint: r.fingerprint, code: shortPrint(r.fingerprint!), addresses: lanAddresses().map((ip) => `https://${ip}:${r.port}`) });
  port.on('message', () => void r.close().then(() => process.exit(0)));
} catch (e) {
  const err = e as NodeJS.ErrnoException;
  port.postMessage({ ok: false, error: err.code === 'EADDRINUSE' ? 'Cổng 8787 đang có chương trình khác dùng.' : err.message });
  process.exit(1);
}
