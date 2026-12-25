import type { IncomingMessage } from 'node:http';

const OUTSIDE = Symbol('outside');
/** Marks everything that arrives on the tunnel's own listener. */
export const markOutside = (req: IncomingMessage): void => void ((req as unknown as Record<symbol, unknown>)[OUTSIDE] = true);

/** Home and office ranges. Carrier-grade NAT (100.64/10) is left out: neighbours there are strangers. */
const PRIVATE = /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/;
export function isPrivate(address: string | undefined): boolean {
  const ip = (address ?? '').toLowerCase().replace(/^::ffff:(?=\d+\.)/, '');
  return PRIVATE.test(ip) || ip === '::1' || /^f[cd]/.test(ip) || /^fe[89ab]/.test(ip);
}

/**
 * Whether a request came from beyond the local network. Used by a server at someone's home or office; a hosted
 * server behind its own proxy sees only outsiders, so the distinction means nothing there.
 */
export function isOutside(req: IncomingMessage, hosted: boolean): boolean {
  if ((req as unknown as Record<symbol, unknown>)[OUTSIDE]) return true;
  if (hosted) return false;
  // A tunnel pointed at the ordinary port still gives itself away by the headers it adds.
  if (req.headers['x-forwarded-for'] || req.headers['cf-connecting-ip'] || req.headers['forwarded']) return true;
  return !isPrivate(req.socket.remoteAddress);
}

/** What the history says about where something came from: the address, and the country when the tunnel names one. */
export function placeOf(address: string | undefined, req: IncomingMessage, outside: boolean): string {
  const ip = (address ?? '').toLowerCase().replace(/^::ffff:(?=\d+\.)/, '').slice(0, 45);
  const country = outside ? String(req.headers['cf-ipcountry'] ?? '') : '';
  return /^[A-Z][A-Z0-9]$/.test(country) && country !== 'XX' ? `${ip} ${country}` : ip;
}

/** Key for per-address limits. One IPv6 customer holds at least a /64, so count that as one address. */
export function limitKey(address: string | undefined): string {
  const ip = (address ?? '').toLowerCase().replace(/^::ffff:(?=\d+\.)/, '');
  if (!ip.includes(':')) return ip;
  const [head = '', tail] = ip.split('%')[0]!.split('::');
  const a = head.split(':').filter(Boolean);
  const b = (tail ?? '').split(':').filter(Boolean);
  const full = tail === undefined ? a : [...a, ...Array<string>(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b];
  return full.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

/** The /48 around an IPv6 limitKey(), which one customer can hold as well; for IPv4 the address itself. */
export const networkKey = (key: string): string => (key.includes(':') ? `${key.split(':').slice(0, 3).join(':')}::/48` : key);

/** The real address of a WebSocket upgrade. A tunnel on this machine appends it last in X-Forwarded-For. */
export function upgradeAddress(req: IncomingMessage, trustProxy: boolean): string | undefined {
  const from = req.socket.remoteAddress;
  const local = from === '::1' || /^(::ffff:)?127\./.test(from ?? '');
  const forwarded = String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1)!.trim();
  return (trustProxy || local) && forwarded ? forwarded : from;
}
