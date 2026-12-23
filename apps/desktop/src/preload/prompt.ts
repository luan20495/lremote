import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('noidesk', {
  answer: (yes: boolean) => ipcRenderer.send('prompt:answer', yes),
  stop: () => ipcRenderer.send('prompt:stop'),
});
