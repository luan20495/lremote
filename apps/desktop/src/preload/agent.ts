import { contextBridge, ipcRenderer } from 'electron';
import { fileCalls } from './files.js';

const call = (ch: string) => (...a: unknown[]) => ipcRenderer.invoke(ch, ...a);
const send = (ch: string) => (...a: unknown[]) => ipcRenderer.send(ch, ...a);
/** Input goes straight to the process that presses the keys, so a busy main process never delays it. One way for each controlling device. */
interface Way { port: MessagePort | null; early: unknown[]; onGuard: (m: unknown) => void }
const ways = new Map<string, Way>();
const closeWay = (id: string) => {
  ways.get(id)?.port?.close();
  ways.delete(id);
};
ipcRenderer.on('host:input-port', (e, id: string) => {
  const [way, port] = [ways.get(id), e.ports[0]!];
  // The session has ended already.
  if (!way) return port.close();
  way.port?.close();
  way.port = port;
  port.onmessage = (m) => way.onGuard(m.data);
  for (const x of way.early.splice(0)) port.postMessage(x);
});
contextBridge.exposeInMainWorld('host', {
  displays: call('host:displays'),
  allowSecond: call('host:allow-second'),
  consent: call('host:consent'),
  begin: (id: string, p: unknown, onGuard: (m: unknown) => void) => {
    closeWay(id);
    ways.set(id, { port: null, early: [], onGuard });
    return ipcRenderer.invoke('host:begin', id, p);
  },
  setDisplay: call('host:display'),
  end: (id: string) => {
    closeWay(id);
    return ipcRenderer.invoke('host:end', id);
  },
  canInput: call('host:can-input'),
  clipboardEnabled: call('host:clipboard-enabled'),
  asksWho: call('host:asks-who'),
  locked: call('host:locked'),
  refused: call('host:refused'),
  input: (id: string, events: unknown[]) => {
    const way = ways.get(id);
    for (const e of events) {
      if (way?.port) way.port.postMessage(e);
      else if (way && way.early.length < 200) way.early.push(e);
    }
  },
  /** Something for the helper that reaches administrator windows. */
  guard: (id: string, m: unknown) => ways.get(id)?.port?.postMessage(m),
  adminDevices: call('host:admin-devices'),
  filesEnabled: call('host:files-enabled'),
  pickFiles: call('host:pick-files'),
  files: fileCalls(ipcRenderer),
  openDoor: call('door:open'),
  closeDoor: call('door:close'),
  watchCursor: send('host:watch-cursor'),
  onCursor: (fn: (c: unknown) => void) => void ipcRenderer.on('host:cursor', (_e, c) => fn(c)),
  writeClipboard: send('host:clip-write'),
  state: send('host:state'),
  pending: send('host:pending'),
  alert: send('host:alert'),
  onStop: (fn: (id?: string) => void) => void ipcRenderer.on('host:stop', (_e, id?: string) => fn(id)),
  onClip: (fn: (t: string) => void) => void ipcRenderer.on('host:clip', (_e, t: string) => fn(t)),
  onResume: (fn: () => void) => void ipcRenderer.on('host:resume', () => fn()),
  onPermissions: (fn: () => void) => void ipcRenderer.on('host:permissions', () => fn()),
});
