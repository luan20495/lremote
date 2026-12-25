/**
 * The way to the helper that presses keys in administrator windows, apps/desktop/service/input.c. It only carries: the
 * events are encrypted by the controlling device for the helper, and nothing here can read or make one.
 */
import type { Grant } from '@lremote/core';
import koffi from 'koffi';
import { connect, type Socket } from 'node:net';
import type { Rect } from './input/index.js';

/** Tests on other systems put a stand-in here. */
const standIn = process.env['LREMOTE_GUARD_PIPE'];

function pipeName(): string | null {
  if (standIn) return standIn;
  if (process.platform !== 'win32') return null;
  const ask = koffi.load('kernel32.dll').func('int __stdcall ProcessIdToSessionId(uint32 pid, _Out_ uint32 *session)');
  const session = [0];
  return ask(process.pid, session) ? `\\\\.\\pipe\\LRemoteInput.${session[0]}` : null;
}

const GRANT = 1, RECT = 2, EVENT = 3;
const HELLO = 1, DECISION = 2;
/** The helper may be replaced by a newer version, or have been turned on, during a session. */
const AGAIN_MS = 3000;

export class GuardPipe {
  private socket: Socket | null = null;
  private timer: NodeJS.Timeout | null = null;
  private closed = false;
  private ready = false;

  constructor(private rect: Rect | null, private readonly on: (m: { key: string } | { on: boolean }) => void) {
    const name = pipeName();
    if (name) this.open(name);
  }

  private open(name: string): void {
    if (this.closed) return;
    const s = (this.socket = connect(name));
    let rest: Buffer = Buffer.alloc(0);
    let on = false;
    s.setNoDelay?.(true);
    s.on('data', (d: Buffer) => {
      rest = Buffer.concat([rest, d]);
      while (rest.length >= 2 && rest.length >= 2 + rest.readUInt16LE(0)) {
        const body = rest.subarray(2, 2 + rest.readUInt16LE(0));
        rest = rest.subarray(2 + body.length);
        if (body[0] === HELLO) {
          this.ready = true;
          if (this.rect) this.setRect(this.rect);
          this.on({ key: body.toString('latin1', 1) });
        } else if (body[0] === DECISION) this.on({ on: (on = body[1] === 1) });
      }
    });
    s.on('error', () => undefined); // Not turned on, or on its way out; 'close' follows.
    s.on('close', () => {
      this.ready = false;
      if (this.closed) return;
      if (on) this.on({ on: (on = false) });
      this.timer = setTimeout(() => this.open(name), AGAIN_MS);
    });
  }

  private send(kind: number, body: Uint8Array): void {
    if (!this.ready || !this.socket?.writable) return;
    const head = Buffer.alloc(3);
    head.writeUInt16LE(body.length + 1, 0);
    head[2] = kind;
    this.socket.write(Buffer.concat([head, body]));
  }

  setRect(r: Rect): void {
    this.rect = r;
    const b = Buffer.alloc(16);
    [r.x, r.y, r.width, r.height].forEach((v, i) => b.writeInt32LE(Math.round(v), i * 4));
    this.send(RECT, b);
  }
  grant(deviceKey: string, g: Grant): void {
    this.send(GRANT, Buffer.from(`${deviceKey}\n${g.key}\n${g.sig}`, 'latin1'));
  }
  pass(event: ArrayBuffer): void {
    this.send(EVENT, new Uint8Array(event));
  }
  /** The helper lets go of every key and button when the pipe closes. */
  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.socket?.destroy();
  }
}
