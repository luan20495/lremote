import { contextBridge, ipcRenderer } from 'electron';

const call = (ch: string) => (...a: unknown[]) => ipcRenderer.invoke(ch, ...a);
contextBridge.exposeInMainWorld('desktop', {
  info: call('app:info'),
  status: call('app:status'),
  onStatus: (fn: (s: unknown) => void) => void ipcRenderer.on('status', (_e, s) => fn(s)),
  setSettings: call('app:settings'),
  setAutostart: call('app:autostart'),
  requestPermission: call('app:permission'),
  setUnattended: call('app:unattended'),
  startServer: call('app:start-server'),
  serverConfig: call('app:server-config'),
  service: call('app:service'),
  serverEmails: call('app:server-emails'),
  resetPassword: call('app:reset-password'),
  stopServer: call('app:stop-server'),
  identityChanged: call('app:identity-changed'),
  stopSession: call('app:stop-session'),
  macFullscreen: call('app:mac-fullscreen'),
  connect: call('app:connect'),
  checkCert: call('app:check-cert'),
  pinCert: call('app:pin-cert'),
  readClipboard: call('clip:read'),
  writeClipboard: call('clip:write'),
});
