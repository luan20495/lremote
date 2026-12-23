/** Vỏ thử nghiệm: mở bản đã build ở đúng nguồn của app, capacitor://localhost (iOS) hoặc https://localhost (Android), để CORS và CSP được kiểm thật. */
const { app, BrowserWindow, net, protocol } = require('electron');
const { join, normalize } = require('node:path');
const { pathToFileURL } = require('node:url');
const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`)).slice(n.length + 3);
protocol.registerSchemesAsPrivileged([{ scheme: 'capacitor', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
app.setPath('userData', arg('data'));
void app.whenReady().then(() => {
  const origin = new URL(arg('origin'));
  protocol.handle(origin.protocol.slice(0, -1), (q) => {
    if (new URL(q.url).hostname !== 'localhost') return new Response(null, { status: 404 });
    const path = normalize(decodeURIComponent(new URL(q.url).pathname)).replace(/^[\\/]+/, '') || 'index.html';
    if (path.includes('..')) return new Response(null, { status: 404 });
    return net.fetch(pathToFileURL(join(arg('dist'), path)).toString());
  });
  const win = new BrowserWindow({ width: 1280, height: 900, webPreferences: { backgroundThrottling: false, sandbox: true } });
  void win.loadURL(`${arg('origin')}/`);
});
