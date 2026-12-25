import { lanAddresses, loadConfig, shortPrint, start } from '@lremote/server';

type Ask = { id: number } & ({ do: 'stop' } | { do: 'emails' } | { do: 'reset-password'; email: string; next: string });
const port = (process as unknown as { parentPort: { postMessage(m: unknown): void; on(e: 'message', fn: (e: { data: Ask }) => void): void } }).parentPort;
try {
  const r = await start(loadConfig());
  port.postMessage({ ok: true, port: r.port, fingerprint: r.fingerprint, code: shortPrint(r.fingerprint!), tunnel: r.tunnelPort, access: r.access, addresses: lanAddresses().map((ip) => `https://${ip}:${r.port}`) });
  port.on('message', async ({ data: m }) => {
    if (m.do === 'stop') return void r.close().then(() => process.exit(0));
    try {
      port.postMessage({ id: m.id, value: m.do === 'emails' ? await r.emails() : await r.resetPassword(m.email, m.next) });
    } catch (e) {
      port.postMessage({ id: m.id, error: e instanceof Error ? e.message : 'Có lỗi xảy ra.' });
    }
  });
} catch (e) {
  const err = e as NodeJS.ErrnoException;
  port.postMessage({ ok: false, error: err.code === 'EADDRINUSE' ? 'Cổng 8787 đang có chương trình khác dùng.' : err.message });
  process.exit(1);
}
