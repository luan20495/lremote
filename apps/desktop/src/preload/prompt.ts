import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('lremote', {
  answer: (yes: boolean) => ipcRenderer.send('prompt:answer', yes),
  stop: () => ipcRenderer.send('prompt:stop'),
});
