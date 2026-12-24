/**
 * Watches the shape of the pointer on the controlled machine. A process of its own: it calls into the system many times
 * a second, and if that ever fails, only the pointer's shape is lost and not the session.
 */
import { createHash } from 'node:crypto';
import { createCursorReader, type Cursor } from './cursor/index.js';

/** Pixels are turned into a PNG by the window that sends them, which has an encoder. */
export type FromCursor = { id: string; x: number; y: number } & ({ width: number; height: number; rgba: Uint8ClampedArray<ArrayBuffer> } | { png: string; scale: number }) | { id: null };

const parent = (process as unknown as { parentPort: Electron.ParentPort }).parentPort;
const read = createCursorReader();
const say = (c: Cursor) => {
  if (!c) return parent.postMessage({ id: null } satisfies FromCursor);
  const id = createHash('sha256').update('png' in c ? c.png : c.rgba).update(`${c.x},${c.y}`).digest('base64url').slice(0, 16);
  parent.postMessage(('png' in c ? { id, x: c.x, y: c.y, scale: c.scale, png: c.png.toString('base64') } : { id, x: c.x, y: c.y, width: c.width, height: c.height, rgba: c.rgba }) satisfies FromCursor);
};
// Mac answers with a whole picture each time, so ask less often there.
setInterval(() => {
  const c = read();
  if (c !== undefined) say(c);
}, process.platform === 'darwin' ? 60 : 16);
