import { contextBridge, ipcRenderer } from 'electron';

const call = (ch: string) => (...a: unknown[]) => ipcRenderer.invoke(ch, ...a);
const send = (ch: string) => (...a: unknown[]) => ipcRenderer.send(ch, ...a);
contextBridge.exposeInMainWorld('host', {
  displays: call('host:displays'),
  consent: call('host:consent'),
  begin: call('host:begin'),
  setDisplay: call('host:display'),
  end: call('host:end'),
  canInput: call('host:can-input'),
  clipboardEnabled: call('host:clipboard-enabled'),
  locked: call('host:locked'),
  input: send('host:input'),
  writeClipboard: send('host:clip-write'),
  state: send('host:state'),
  pending: send('host:pending'),
  onStop: (fn: () => void) => void ipcRenderer.on('host:stop', () => fn()),
  onClip: (fn: (t: string) => void) => void ipcRenderer.on('host:clip', (_e, t: string) => fn(t)),
  onResume: (fn: () => void) => void ipcRenderer.on('host:resume', () => fn()),
  onPermissions: (fn: () => void) => void ipcRenderer.on('host:permissions', () => fn()),
});
