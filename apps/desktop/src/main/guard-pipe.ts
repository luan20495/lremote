/**
 * The way to the helper that presses keys in administrator windows, apps/desktop/service/check.c. It only carries: the
 * events are encrypted by the controlling device for the helper, and nothing here can read or make one. Pictures come
 * back while Windows shows its secure desktop, the lock screen or an administrator prompt, which the app cannot see.
 */
import type { Grant } from '@lremote/core';
import koffi from 'koffi';
import { createPublicKey, verify } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { join } from 'node:path';
import { ADMIN_FOLDER } from './admin-folder.js';
import type { Rect } from './input/index.js';

/** Tests on other systems put a stand-in here. */
const standIn = process.platform === 'win32' ? undefined : process.env['LREMOTE_GUARD_PIPE'];

/** The pipe, and the file with the key of the one who should be behind it, which only administrators can write. */
function place(): { pipe: string; identity: string } | null {
  if (standIn) return { pipe: standIn, identity: `${standIn}.txt` };
  if (process.platform !== 'win32') return null;
  const ask = koffi.load('kernel32.dll').func('int __stdcall ProcessIdToSessionId(uint32 pid, _Out_ uint32 *session)');
  const session = [0];
  return ask(process.pid, session) ? { pipe: `\\\\.\\pipe\\LRemoteInput.${session[0]}`, identity: join(ADMIN_FOLDER, `session-${session[0]}.txt`) } : null;
}

/** Any program on this machine could open a pipe with that name first. */
function isGatekeeper(identity: string, key: string, sig: string): boolean {
  try {
    const raw = Buffer.from(readFileSync(identity, 'latin1'), 'base64url');
    const [x, y] = [raw.subarray(1, 33), raw.subarray(33)].map((b) => b.toString('base64url')) as [string, string];
    const from = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x, y }, format: 'jwk' });
    return verify('sha256', Buffer.from(`lremote-gatekeeper-v1\n${key}`), { key: from, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url'));
  } catch {
    return false;
  }
}
/** Characters of a public key in base64url. */
const KEY_LENGTH = 87;

const GRANT = 1, RECT = 2, EVENT = 3, WANT = 4, NAME = 5, VOUCH = 6;
const HELLO = 1, DECISION = 2, SECURE = 3, PICTURE = 4, PIXELS = 5, STOP = 6;
/** Rows of the secure desktop that changed, four bytes a pixel: blue, green, red, nothing. */
export interface Picture {
  width: number;
  height: number;
  top: number;
  rows: number;
  data: Uint8Array<ArrayBuffer>;
}
/** `key`: invites the viewer. `on`: the helper accepted it. `secure`: the secure desktop is showing. `stop`: someone pressed the sign there. */
export type FromGuard = { key: string } | { on: boolean } | { secure: boolean } | { picture: Picture } | { stop: true };
/** The helper may be replaced by a newer version, or have been turned on, during a session. */
const AGAIN_MS = 3000;

export class GuardPipe {
  private socket: Socket | null = null;
  private timer: NodeJS.Timeout | null = null;
  private closed = false;
  private ready = false;

  /** `viewer`: the name for the sign on the secure desktop. */
  constructor(private rect: Rect | null, private readonly viewer: string, private readonly on: (m: FromGuard) => void) {
    const at = place();
    if (at) this.open(at);
  }

  private open(at: { pipe: string; identity: string }): void {
    if (this.closed) return;
    const again = () => (this.timer = setTimeout(() => this.open(at), AGAIN_MS));
    // Not turned on, or being replaced.
    if (!existsSync(at.identity)) return void again();
    const s = (this.socket = connect(at.pipe));
    let rest: Buffer = Buffer.alloc(0);
    let [on, secure] = [false, false];
    let picture: Picture | null = null;
    let filled = 0;
    s.setNoDelay?.(true);
    s.on('data', (d: Buffer) => {
      rest = Buffer.concat([rest, d]);
      while (rest.length >= 2 && rest.length >= 2 + rest.readUInt16LE(0)) {
        const body = rest.subarray(2, 2 + rest.readUInt16LE(0));
        rest = rest.subarray(2 + body.length);
        if (!this.ready) {
          const key = body.toString('latin1', 1, 1 + KEY_LENGTH);
          if (body[0] !== HELLO || !isGatekeeper(at.identity, key, body.toString('latin1', 1 + KEY_LENGTH))) {
            console.warn('guard: this is not our helper');
            return void s.destroy();
          }
          this.ready = true;
          this.send(NAME, Buffer.from(this.viewer.slice(0, 80), 'utf16le'));
          if (this.rect) this.setRect(this.rect);
          this.on({ key });
        } else if (body[0] === DECISION) this.on({ on: (on = body[1] === 1) });
        else if (body[0] === SECURE) {
          if (secure !== (body[1] === 1)) this.on({ secure: (secure = !secure) });
          if (secure) this.want();
        } else if (body[0] === PICTURE) {
          const [width, height, top, rows] = [1, 5, 9, 13].map((at) => body.readUInt32LE(at)) as [number, number, number, number];
          picture = width > 0 && width <= 16384 && height <= 16384 && top + rows <= height ? { width, height, top, rows, data: new Uint8Array(width * rows * 4) } : null;
          filled = 0;
        } else if (body[0] === PIXELS && picture && filled + body.length - 1 <= picture.data.length) {
          picture.data.set(body.subarray(1), filled);
          filled += body.length - 1;
          if (filled < picture.data.length) continue;
          this.on({ picture });
          picture = null;
        } else if (body[0] === STOP) this.on({ stop: true });
      }
    });
    s.on('error', () => undefined); // Not turned on, or on its way out; 'close' follows.
    s.on('close', () => {
      this.ready = false;
      if (this.closed) return;
      if (secure) this.on({ secure: (secure = false) });
      if (on) this.on({ on: (on = false) });
      again();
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
  /** `vouch`: why the helper may take a device that is not on its list, see vouchFor(). Older helpers ignore it. */
  grant(deviceKey: string, g: Grant, vouch: string | null): void {
    if (vouch) this.send(VOUCH, Buffer.from(vouch, 'latin1'));
    this.send(GRANT, Buffer.from(`${deviceKey}\n${g.key}\n${g.sig}`, 'latin1'));
  }
  /** One more picture, as soon as there is something new to see. */
  want(): void {
    this.send(WANT, new Uint8Array());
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
