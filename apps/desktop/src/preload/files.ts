/** The same calls for the window that controls and for the one that is controlled. See main/file-store.ts. */
export function fileCalls(ipc: Electron.IpcRenderer) {
  const call = (ch: string) => (...a: unknown[]) => ipc.invoke(ch, ...a);
  return { create: call('files:create'), write: call('files:write'), finish: call('files:finish'), abort: call('files:abort'), read: call('files:read'), close: call('files:close'), show: call('files:show') };
}
