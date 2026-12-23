import { createMacBackend } from './mac.js';
import type { Backend } from './types.js';
import { createWinBackend } from './win.js';
import { createX11Backend } from './x11.js';

export * from './types.js';

export function createBackend(platform: NodeJS.Platform = process.platform): Backend {
  if (platform === 'win32') return createWinBackend();
  if (platform === 'darwin') return createMacBackend();
  return createX11Backend();
}
