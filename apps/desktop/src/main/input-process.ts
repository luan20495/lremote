/**
 * Presses keys and buttons in a process of its own. When the main process, which owns our windows, sent the input
 * itself, pressing the close button of an LRemote window hung it: Windows holds a window's thread from the press on
 * such a button until the release, and that very thread had to send the release. Confirmed on Windows Server 2025 with
 * 0.1.5. Dragging or holding the title bar did not hang there.
 */
import type { Grant, InputEvent } from '@lremote/core';
import type { MessagePortMain } from 'electron';
import { GuardPipe, type FromGuard } from './guard-pipe.js';
import { createBackend, Crew, Injector, type Rect } from './input/index.js';

/** `seat`: one controlling device; several may be here at the same time. */
export type ToInput = { seat: string } & ({ do: 'begin'; rect: Rect | null; viewer: string } | { do: 'rect'; rect: Rect } | { do: 'end' });
/** What the window that receives the network traffic sends here, on a port for each device. */
export type ToPort = InputEvent | { grant: Grant; deviceKey: string; vouch: string | null } | { event: ArrayBuffer } | { want: true };
/** What it hears back there. */
export type FromPort = Exclude<FromGuard, { stop: true }>;
export type FromInput = { trusted: boolean } | { seat: string; refused: boolean } | { stop: true };

const parent = (process as unknown as { parentPort: Electron.ParentPort }).parentPort;
const say = (m: FromInput) => parent.postMessage(m);
const backend = createBackend();
const crew = new Crew();

/** The hands of one device. */
class Seat {
  private readonly injector: Injector;
  private readonly guard: GuardPipe;
  private open = true;

  constructor(private readonly id: string, private readonly port: MessagePortMain, rect: Rect | null, viewer: string) {
    this.injector = new Injector(backend, (refused) => say({ seat: id, refused }), crew);
    port.on('message', ({ data }) => this.hear(data as ToPort));
    // The window that receives the network traffic is gone: let go of everything.
    port.on('close', () => this.end());
    port.start();
    this.guard = new GuardPipe(rect, viewer, (g) => {
      if ('stop' in g) return say(g);
      port.postMessage(g satisfies FromPort);
      // With the helper, no window is out of reach.
      if ('on' in g && g.on) say({ seat: id, refused: false });
    });
    if (rect) this.injector.setRect(rect);
  }

  private hear(x: ToPort): void {
    if (!this.open) return;
    if ('event' in x) this.guard.pass(x.event);
    else if ('grant' in x) this.guard.grant(x.deviceKey, x.grant, x.vouch);
    else if ('want' in x) this.guard.want();
    else this.injector.apply(x);
  }
  /** Another display. A key held on the old one must not stay down. */
  setRect(rect: Rect): void {
    this.injector.releaseAll();
    this.injector.setRect(rect);
    this.guard.setRect(rect);
  }
  end(): void {
    if (!this.open) return;
    this.open = false;
    this.port.close();
    this.guard.close();
    this.injector.leave();
    if (seats.get(this.id) === this) seats.delete(this.id);
  }
}
const seats = new Map<string, Seat>();

parent.on('message', ({ data, ports }) => {
  const m = data as ToInput;
  const seat = seats.get(m.seat);
  if (m.do === 'rect') return seat?.setRect(m.rect);
  seat?.end();
  if (m.do === 'begin') seats.set(m.seat, new Seat(m.seat, ports[0]!, m.rect, m.viewer));
});
say({ trusted: backend.trusted?.() ?? true });
