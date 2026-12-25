import { contextBridge, ipcRenderer } from 'electron';

const call = (ch: string) => (...a: unknown[]) => ipcRenderer.invoke(ch, ...a);
const send = (ch: string) => (...a: unknown[]) => ipcRenderer.send(ch, ...a);
/** Input goes straight to the process that presses the keys, so a busy main process never delays it. */
let port: MessagePort | null = null;
let early: unknown[] = [];
let onGuard: (m: unknown) => void = () => {};
const closePort = () => {
  port?.close();
  port = null;
  early = [];
};
ipcRenderer.on('host:input-port', (e) => {
  port?.close();
  port = e.ports[0]!;
  port.onmessage = (m) => onGuard(m.data);
  for (const x of early.splice(0)) port.postMessage(x);
});
contextBridge.exposeInMainWorld('host', {
  displays: call('host:displays'),
  consent: call('host:consent'),
  begin: (p: unknown) => {
    closePort();
    return ipcRenderer.invoke('host:begin', p);
  },
  setDisplay: call('host:display'),
  end: () => {
    closePort();
    return ipcRenderer.invoke('host:end');
  },
  canInput: call('host:can-input'),
  clipboardEnabled: call('host:clipboard-enabled'),
  locked: call('host:locked'),
  refused: call('host:refused'),
  input: (events: unknown[]) => {
    for (const e of events) {
      if (port) port.postMessage(e);
      else if (early.length < 200) early.push(e);
    }
  },
  onGuard: (fn: (m: unknown) => void) => void (onGuard = fn),
  /** Something for the helper that reaches administrator windows. */
  guard: (m: unknown) => port?.postMessage(m),
  watchCursor: send('host:watch-cursor'),
  onCursor: (fn: (c: unknown) => void) => void ipcRenderer.on('host:cursor', (_e, c) => fn(c)),
  writeClipboard: send('host:clip-write'),
  state: send('host:state'),
  pending: send('host:pending'),
  onStop: (fn: () => void) => void ipcRenderer.on('host:stop', () => fn()),
  onClip: (fn: (t: string) => void) => void ipcRenderer.on('host:clip', (_e, t: string) => fn(t)),
  onResume: (fn: () => void) => void ipcRenderer.on('host:resume', () => fn()),
  onPermissions: (fn: () => void) => void ipcRenderer.on('host:permissions', () => fn()),
});
