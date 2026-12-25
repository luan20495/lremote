/**
 * Simulator: a "computer" drawn on a canvas that speaks the real app's protocol.
 * For development ONLY. It can approve any device by itself, so never point it at a real server.
 */
import { FIELD_TRIALS } from '@lremote/core/field-trials';
import { app, BrowserWindow, net, protocol } from 'electron';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const dir = dirname(fileURLToPath(import.meta.url));
const arg = (name: string, fallback: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=') ?? process.env[`SIM_${name.toUpperCase()}`] ?? fallback;
const viewer = process.argv.includes('--viewer');

const server = new URL(arg('server', 'http://localhost:8787'));
if (!viewer && !process.env['SIM_ANY'] && !['localhost', '127.0.0.1'].includes(server.hostname)) {
  console.error('The simulator only runs against a server on localhost.');
  process.exit(1);
}

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
// Same as the real app: show frames at once and use real IPs on the local network.
if (!process.env['SIM_NO_TUNE']) app.commandLine.appendSwitch('force-fieldtrials', process.env['SIM_TRIALS'] ?? FIELD_TRIALS);
app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns');
if (process.getuid?.() === 0) app.commandLine.appendSwitch('no-sandbox');
app.setPath('userData', arg('data', join(app.getPath('appData'), viewer ? 'lremote-test-viewer' : 'lremote-sim')));

void app.whenReady().then(() => {
  protocol.handle('app', (req) => {
    const file = normalize(new URL(req.url).pathname).replace(/^[\\/]+/, '');
    if (!/^[\w.-]+$/.test(file)) return new Response(null, { status: 404 });
    return net.fetch(pathToFileURL(join(dir, file)).toString());
  });
  const win = new BrowserWindow({ width: 1000, height: 700, webPreferences: { backgroundThrottling: false, contextIsolation: true, sandbox: true } });
  win.webContents.on('console-message', (e) => console.log(e.message));
  const q = new URLSearchParams({
    server: server.origin, email: arg('email', 'sim@lremote.local'), password: arg('password', 'lremote-sim-2026'),
    signup: arg('signup', ''), consent: arg('consent', 'yes'), approve: arg('approve', 'auto'), name: arg('name', 'Simulator'), platform: arg('platform', 'windows'), motion: arg('motion', '0'), stamp: arg('stamp', ''),
  });
  void win.loadURL(`app://lremote/${viewer ? 'viewer.html' : 'sim.html'}?${q}`);
});
app.on('window-all-closed', () => app.quit());
