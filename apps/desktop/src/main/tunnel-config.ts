/** The parts of cloudflared's settings and messages that matter here. Free of Electron, for the tests. */

const unquote = (v: string) => v.replace(/\s+#.*$/, '').trim().replace(/^(['"])(.*)\1$/, '$2');

/** What the guide's file holds, and settings that change nothing about where the way leads. */
const KNOWN = new Set(['tunnel', 'credentials-file', 'ingress', 'hostname', 'service', 'path', 'protocol', 'loglevel', 'originRequest', 'noTLSVerify', 'connectTimeout', 'keepAliveTimeout', 'httpHostHeader', 'retries', 'grace-period', 'region', 'edge-ip-version', 'no-autoupdate', 'metrics']);

/**
 * Not a YAML reader: the guide's file is a few plain lines, and a file with anything else in it is not started. `port`: the server's
 * listener for the tunnel, null while it does not run. The ordinary port would work too, but there the server takes everybody from the
 * internet for a neighbour. `more`: it opens something else than web pages, or writes files, which someone else on this PC may have added.
 */
export function checkConfig(text: string, port: number | null, exists: (path: string) => boolean): { name: string | null; problem: 'port' | 'key' | 'unread' | 'more' | null } {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim() && !/^\s*#/.test(l)).map((l) => /^\s*(?:-\s+)?([A-Za-z][\w-]*)\s*:(?:\s+(.*))?$/.exec(l));
  const all = (key: string) => lines.flatMap((m) => (m?.[1] === key && m[2] ? [unquote(m[2])] : []));
  const name = all('hostname')[0] ?? null;
  const services = all('service').filter((s) => !/^http_status:\d+$/.test(s));
  if (lines.some((m) => !m || /^[&*!|>{[]/.test(m[2] ?? '')) || !all('tunnel').length || !services.length) return { name, problem: 'unread' };
  const urls = services.map((s) => (/^https?:\/\//i.test(s) && URL.canParse(s) ? new URL(s) : null));
  if (lines.some((m) => !KNOWN.has(m![1]!)) || urls.includes(null)) return { name, problem: 'more' };
  const key = all('credentials-file')[0];
  if (key && !exists(key)) return { name, problem: 'key' };
  // Other pages are the person's own business, but none of it may lead to the server's other door.
  const here = urls.filter((u) => ['127.0.0.1', 'localhost', '[::1]'].includes(u!.hostname)).map((u) => Number(u!.port));
  return { name, problem: (port === null || here.includes(port)) && !urls.some((u) => u!.port === '8787') ? null : 'port' };
}

/** Keeps count of the connections to Cloudflare from what cloudflared says. It holds four when all is well. */
export function connections(up: Set<string>, line: string): void {
  const i = /connIndex=(\d+)/.exec(line)?.[1];
  if (i === undefined) return;
  if (/Registered tunnel connection/.test(line)) up.add(i);
  else if (/Unregistered tunnel connection|Connection terminated|Serve tunnel error|Lost connection|Retrying connection/i.test(line)) up.delete(i);
}
