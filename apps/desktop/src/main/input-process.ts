/**
 * Presses keys and buttons in a process of its own. When the main process, which owns our windows, sent the input
 * itself, pressing the close button of an LRemote window hung it: Windows holds a window's thread from the press on
 * such a button until the release, and that very thread had to send the release. Confirmed on Windows Server 2025 with
 * 0.1.5. Dragging or holding the title bar did not hang there.
 */
import type { Grant, InputEvent } from '@lremote/core';
import type { MessagePortMain } from 'electron';
import { GuardPipe, type FromGuard } from './guard-pipe.js';
import { createBackend, Injector, type Rect } from './input/index.js';

export type ToInput = { do: 'begin'; rect: Rect | null; viewer: string } | { do: 'rect'; rect: Rect } | { do: 'end' };
/** What the window that receives the network traffic sends here, on its own port. */
export type ToPort = InputEvent | { grant: Grant; deviceKey: string } | { event: ArrayBuffer } | { want: true };
/** What it hears back there. */
export type FromPort = Exclude<FromGuard, { stop: true }>;
export type FromInput = { trusted: boolean } | { refused: boolean } | { stop: true };

const parent = (process as unknown as { parentPort: Electron.ParentPort }).parentPort;
const say = (m: FromInput) => parent.postMessage(m);
const backend = createBackend();
const injector = new Injector(backend, (refused) => say({ refused }));
let port: MessagePortMain | null = null;
let guard: GuardPipe | null = null;

function end(): void {
  const p = port;
  port = null;
  p?.close();
  guard?.close();
  guard = null;
  injector.releaseAll();
}

parent.on('message', ({ data, ports }) => {
  const m = data as ToInput;
  if (m.do === 'end') return end();
  if (m.do === 'begin') {
    end();
    const p = (port = ports[0]!);
    p.on('message', ({ data }) => {
      if (port !== p) return;
      const x = data as ToPort;
      if ('event' in x) guard?.pass(x.event);
      else if ('grant' in x) guard?.grant(x.deviceKey, x.grant);
      else if ('want' in x) guard?.want();
      else injector.apply(x);
    });
    // The window that receives the network traffic is gone: let go of everything.
    p.on('close', () => port === p && end());
    p.start();
    guard = new GuardPipe(m.rect, m.viewer, (g) => {
      if ('stop' in g) return say(g);
      p.postMessage(g satisfies FromPort);
      // With the helper, no window is out of reach.
      if ('on' in g && g.on) say({ refused: false });
    });
  }
  if (m.rect) {
    injector.setRect(m.rect);
    if (m.do === 'rect') guard?.setRect(m.rect);
  }
});
say({ trusted: backend.trusted?.() ?? true });
