/**
 * The server as a Windows service. LRemoteService.exe (apps/desktop/service) starts this file with the app's program
 * in Node mode, under an account without rights, and closes standard input when Windows wants it to stop.
 */
import { lanAddresses, loadConfig, shortPrint, start } from '@lremote/server';
import { readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homeServerEnv } from './server-env.js';
import { answerFile, ASK, newKeys, open, type ServiceStatus } from './service-mail.js';

const home = process.env['LREMOTE_HOME'];
if (!home) throw new Error('LREMOTE_HOME is not set');
const [data, control] = [join(home, 'data'), join(home, 'control')];
const statusFile = join(control, 'status.json');
/** Written under another name first, so the reader never sees half a file. */
const put = (file: string, value: unknown) => {
  writeFileSync(`${file}.tmp`, JSON.stringify(value));
  renameSync(`${file}.tmp`, file);
};
for (const f of readdirSync(control)) if (/^(ask|answer)-|\.tmp$|^(status\.json|failed\.txt)$/.test(f)) rmSync(join(control, f), { force: true });

try {
  const r = await start(loadConfig(homeServerEnv({ settings: join(data, 'server.env.txt'), data, web: join(import.meta.dirname, 'web') })));
  const { publicKey, privateKey } = newKeys();
  const version = (JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8')) as { version: string }).version;
  // Repeated because addresses change, and because an old file means that the service is gone.
  const tell = () => {
    try {
      put(statusFile, {
        version, port: r.port, tunnel: r.tunnelPort, access: r.access, fingerprint: r.fingerprint!, code: shortPrint(r.fingerprint!),
        addresses: lanAddresses().map((ip) => `https://${ip}:${r.port}`), publicKey,
      } satisfies ServiceStatus);
    } catch (e) {
      console.error('status:', (e as Error).message);
    }
  };
  tell();
  const beat = setInterval(tell, 15_000);
  console.log(`${new Date().toISOString()} version ${version} is listening on port ${r.port}`);

  let busy = false;
  const mail = setInterval(() => {
    if (busy) return;
    busy = true;
    void (async () => {
      for (const f of readdirSync(control)) {
        const id = ASK.exec(f)?.[1];
        // Answers nobody came for.
        if (f.startsWith('answer-') && Date.now() - statSync(join(control, f)).mtimeMs > 60_000) rmSync(join(control, f), { force: true });
        if (!id) continue;
        const file = join(control, f);
        const text = statSync(file).size < 10_000 ? readFileSync(file, 'utf8') : '';
        rmSync(file, { force: true });
        let answer: { value: unknown } | { error: string };
        try {
          const m = open(privateKey, text);
          answer = { value: m.do === 'emails' ? await r.emails() : m.do === 'reset-password' ? await r.resetPassword(m.email, m.next) : null };
        } catch (e) {
          answer = { error: e instanceof Error ? e.message : 'Có lỗi xảy ra.' };
        }
        put(join(control, answerFile(id)), answer);
      }
    })().catch((e: Error) => console.error('request:', e.message)).finally(() => (busy = false));
  }, 300);

  const stop = () => {
    clearInterval(beat);
    clearInterval(mail);
    rmSync(statusFile, { force: true });
    void r.close().then(() => process.exit(0), () => process.exit(1));
  };
  process.stdin.once('end', stop).once('error', stop).resume();
} catch (e) {
  const m = (e as NodeJS.ErrnoException).code === 'EADDRINUSE' ? 'Another program is using port 8787.' : (e as Error).message;
  console.error(new Date().toISOString(), m);
  writeFileSync(join(control, 'failed.txt'), m);
  process.exit(1);
}
