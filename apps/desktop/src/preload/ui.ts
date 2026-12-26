import { contextBridge, ipcRenderer } from 'electron';
import { fileCalls } from './files.js';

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
  serverSettings: call('app:server-settings'),
  service: call('app:service'),
  adminInput: call('app:admin-input'),
  serverEmails: call('app:server-emails'),
  resetPassword: call('app:reset-password'),
  stopServer: call('app:stop-server'),
  identityChanged: call('app:identity-changed'),
  lookForUpdate: call('app:look-for-update'),
  update: call('app:update'),
  releases: call('app:releases'),
  tunnel: call('app:tunnel'),
  tunnelConfig: call('app:tunnel-config'),
  door: call('app:door'),
  openDoor: call('door:open'),
  closeDoor: call('door:close'),
  reachAgain: call('app:reach-again'),
  stopSession: call('app:stop-session'),
  macFullscreen: call('app:mac-fullscreen'),
  refreshRate: call('app:refresh-rate'),
  watching: call('app:watching'),
  onResume: (fn: () => void) => void ipcRenderer.on('app:resume', () => fn()),
  onKey: (fn: (code: string, down: boolean) => void) => {
    const on = (_e: unknown, code: string, down: boolean) => fn(code, down);
    ipcRenderer.on('remote:key', on);
    return () => void ipcRenderer.off('remote:key', on);
  },
  connect: call('app:connect'),
  who: call('app:who'),
  pass: call('app:pass'),
  checkCert: call('app:check-cert'),
  pinCert: call('app:pin-cert'),
  readClipboard: call('clip:read'),
  writeClipboard: call('clip:write'),
  files: fileCalls(ipcRenderer),
});
