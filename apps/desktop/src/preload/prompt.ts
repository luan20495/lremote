import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('lremote', {
  answer: (yes: boolean) => ipcRenderer.send('prompt:answer', yes),
  onSmall: (fn: (small: boolean) => void) => void ipcRenderer.on('banner:small', (_e, small: boolean) => fn(small)),
  stop: () => ipcRenderer.send('prompt:stop'),
});
