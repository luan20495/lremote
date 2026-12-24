/**
 * Presses keys and buttons in a process of its own. When the main process, which owns our windows, sent the input
 * itself, pressing the close button of an LRemote window hung it: Windows holds a window's thread from the press on
 * such a button until the release, and that very thread had to send the release. Confirmed on Windows Server 2025 with
 * 0.1.5. Dragging or holding the title bar did not hang there.
 */
import type { InputEvent } from '@lremote/core';
import type { MessagePortMain } from 'electron';
import { createBackend, Injector, type Rect } from './input/index.js';

export type ToInput = { do: 'begin'; rect: Rect | null } | { do: 'rect'; rect: Rect } | { do: 'end' };
export type FromInput = { trusted: boolean } | { refused: boolean };

const parent = (process as unknown as { parentPort: Electron.ParentPort }).parentPort;
const say = (m: FromInput) => parent.postMessage(m);
const backend = createBackend();
const injector = new Injector(backend, (refused) => say({ refused }));
let port: MessagePortMain | null = null;

function end(): void {
  const p = port;
  port = null;
  p?.close();
  injector.releaseAll();
}

parent.on('message', ({ data, ports }) => {
  const m = data as ToInput;
  if (m.do === 'end') return end();
  if (m.do === 'begin') {
    end();
    const p = (port = ports[0]!);
    p.on('message', (e) => port === p && injector.apply(e.data as InputEvent));
    // The window that receives the network traffic is gone: let go of everything.
    p.on('close', () => port === p && end());
    p.start();
  }
  if (m.rect) injector.setRect(m.rect);
});
say({ trusted: backend.trusted?.() ?? true });
