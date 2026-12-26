/** The router this machine goes out through, and this machine's own address towards it. */
import { execFile } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { readFile } from 'node:fs/promises';
import { isIPv4 } from 'node:net';
import { join } from 'node:path';

const run = (file: string, args: string[]) => new Promise<string>((ok, no) => execFile(file, args, { windowsHide: true, timeout: 5000 }, (e, out) => (e ? no(e) : ok(out))));

/** `route print -4 0.0.0.0` on Windows: the words differ from language to language, the columns do not. */
export function fromWindows(text: string): string | null {
  const all = [...text.matchAll(/^\s*0\.0\.0\.0\s+0\.0\.0\.0\s+(\S+)\s+\S+\s+(\d+)\s*$/gm)].filter((m) => isIPv4(m[1]!)).sort((a, b) => Number(a[2]) - Number(b[2]));
  return all[0]?.[1] ?? null;
}
export const fromMac = (text: string): string | null => /^\s*gateway: (\d+\.\d+\.\d+\.\d+)\s*$/m.exec(text)?.[1] ?? null;
/** /proc/net/route: hexadecimal, the last number first. */
export function fromLinux(text: string): string | null {
  const row = text.split('\n').map((l) => l.trim().split(/\s+/)).find((c) => c[1] === '00000000' && c[2] && c[2] !== '00000000');
  return row ? row[2]!.match(/../g)!.reverse().map((h) => parseInt(h, 16)).join('.') : null;
}

export async function gateway(): Promise<{ router: string; own: string } | null> {
  const router = process.platform === 'win32' ? fromWindows(await run(join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'route.exe'), ['print', '-4', '0.0.0.0']))
    : process.platform === 'darwin' ? fromMac(await run('/sbin/route', ['-n', 'get', 'default'])) : fromLinux(await readFile('/proc/net/route', 'utf8'));
  // Nothing outside the home may be taken for the router: a VPN or a direct line has none to ask.
  if (!router || !isHome(router)) return null;
  const s = createSocket('udp4');
  try {
    // Sends nothing; it only makes the system choose the way.
    await new Promise<void>((ok, no) => { s.once('error', no); s.connect(9, router, ((e?: Error) => (e ? no(e) : ok())) as () => void); });
    return { router, own: s.address().address };
  } finally {
    s.close();
  }
}

const parts = (a: string) => a.split('.').map(Number) as [number, number, number, number];
export const isHome = (a: string): boolean => {
  const [x, y] = parts(a);
  return x === 10 || (x === 172 && y >= 16 && y < 32) || (x === 192 && y === 168);
};
/** Whether others on the internet can call this address. Not when the provider shares it out, or another router stands in front. */
export function isPublic(a: string): boolean {
  if (!isIPv4(a)) return false;
  const [x, y, z] = parts(a);
  return !(isHome(a) || x === 0 || x === 127 || x >= 224 || (x === 100 && y >= 64 && y < 128) || (x === 169 && y === 254) || (x === 192 && y === 0 && (z === 0 || z === 2)) || (x === 198 && (y === 18 || y === 19)) || (x === 198 && y === 51 && z === 100) || (x === 203 && y === 0 && z === 113));
}
