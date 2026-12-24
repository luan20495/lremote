/**
 * Presses keys and buttons in a process of its own. Windows runs a private message loop on a window's thread while
 * the button is down on its title bar. If the main process, which owns our windows, also sent the input, it could
 * not send the release that ends that loop, and all control would hang until someone touched the real mouse.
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
