import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('lremote', {
  answer: (yes: boolean) => ipcRenderer.send('prompt:answer', yes),
  onSmall: (fn: (small: boolean) => void) => void ipcRenderer.on('banner:small', (_e, small: boolean) => fn(small)),
  onNames: (fn: (names: string) => void) => void ipcRenderer.on('banner:names', (_e, names: string) => fn(names)),
  stop: () => ipcRenderer.send('prompt:stop'),
});
