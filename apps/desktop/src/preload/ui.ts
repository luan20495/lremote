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
  stopServer: call('app:stop-server'),
  identityChanged: call('app:identity-changed'),
  stopSession: call('app:stop-session'),
  connect: call('app:connect'),
  checkCert: call('app:check-cert'),
  pinCert: call('app:pin-cert'),
  readClipboard: call('clip:read'),
  writeClipboard: call('clip:write'),
});
