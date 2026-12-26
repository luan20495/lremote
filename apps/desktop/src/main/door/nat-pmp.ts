/** NAT-PMP (RFC 6886): how Apple's and many other routers are asked for a port. Two small packets there and back. */
import { createSocket } from 'node:dgram';
import type { RouterWay } from './door.js';

const PORT = 5351;
/** The standard doubles from a quarter of a second. A router in the house answers the first or not at all. */
const WAITS = [250, 500, 1000];

/** Null: no answer. Only the router itself is listened to. */
function ask(router: string, op: 0 | 1, body: Buffer, length: number, port: number): Promise<Buffer | null> {
  const s = createSocket('udp4');
  return new Promise<Buffer | null>((ok) => {
    let timer: NodeJS.Timeout | undefined;
    let over = false;
    const done = (b: Buffer | null) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      s.close();
      ok(b);
    };
    s.once('error', () => done(null));
    s.on('message', (b) => {
      if (b.length >= 4 && b[0] === 0 && b[1] === 128 + op && (b.length >= length || b.readUInt16BE(2) !== 0)) done(b);
    });
    const waits = [...WAITS];
    const send = () => {
      const wait = waits.shift();
      if (wait === undefined) return done(null);
      s.send(Buffer.concat([Buffer.from([0, op]), body]), (e) => e && done(null));
      timer = setTimeout(send, wait);
    };
    // The callback also hears of a failure, such as no network.
    s.connect(port, router, ((e?: Error) => (e ? done(null) : send())) as () => void);
  });
}
const good = (b: Buffer) => b.readUInt16BE(2) === 0;

export async function natPmp(router: string, port = PORT): Promise<RouterWay | null> {
  const hello = await ask(router, 0, Buffer.alloc(0), 12, port);
  if (!hello) return null;
  const map = async (inner: number, outer: number, seconds: number) => {
    const body = Buffer.alloc(10);
    body.writeUInt16BE(inner, 2);
    body.writeUInt16BE(outer, 4);
    body.writeUInt32BE(seconds, 6);
    const b = await ask(router, 1, body, 16, port);
    return b && good(b) && b.readUInt16BE(8) === inner ? { port: b.readUInt16BE(10), seconds: b.readUInt32BE(12) } : null;
  };
  return {
    name: 'NAT-PMP',
    address: async () => {
      const b = await ask(router, 0, Buffer.alloc(0), 12, port);
      return b && good(b) ? [...b.subarray(8, 12)].join('.') : null;
    },
    open: map,
    // The outer port must be 0 here, and the answer says 0 seconds.
    close: async (inner) => !!(await map(inner, 0, 0)),
  };
}
