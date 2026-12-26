/** UPnP IGD: how most other routers at home are asked for a port. */
import { createSocket } from 'node:dgram';
import { request } from 'node:http';
import type { RouterWay } from './door.js';

const GROUP = '239.255.255.250';
const KINDS = ['urn:schemas-upnp-org:device:InternetGatewayDevice:1', 'urn:schemas-upnp-org:device:InternetGatewayDevice:2'];
const SERVICE = /^urn:schemas-upnp-org:service:WAN(IP|PPP)Connection:[12]$/;
const MAX_ANSWER = 64 * 1024;
const MAX_WAIT_MS = 4000;

/** The text of one element. The answers come from a device that may mean harm, so nothing here may take long on any input. */
export const field = (xml: string, name: string) => new RegExp(`<(?:\\w{1,20}:)?${name}(?:\\s[^<>]{0,200})?>([^<]{0,500})<`).exec(xml)?.[1]!.trim() ?? null;
const escaped = (s: string) => s.replace(/[<>&'"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** The address in the router's own answer, if it leads to the router. Anyone in the house may answer the call, so that is checked. */
export function descriptionUrl(answer: string, router: string): URL | null {
  const where = /^location:\s*(\S+)/im.exec(answer)?.[1];
  const url = where && URL.canParse(where) ? new URL(where) : null;
  return url?.protocol === 'http:' && url.hostname === router ? url : null;
}
export function control(xml: string, from: URL): { type: string; url: URL } | null {
  const base = field(xml, 'URLBase');
  for (const s of xml.split('<service>').slice(1, 60).map((x) => x.split('</service>', 1)[0]!)) {
    const [type, path] = [field(s, 'serviceType'), field(s, 'controlURL')];
    if (!type || !path || !SERVICE.test(type) || !URL.canParse(path, base || from)) continue;
    const url = new URL(path, base || from);
    if (url.protocol === 'http:' && url.hostname === from.hostname) return { type, url };
  }
  return null;
}

function http(url: URL, o: { method: string; headers?: Record<string, string>; body?: string }): Promise<{ status: number; text: string }> {
  return new Promise((ok, no) => {
    const q = request(url, { method: o.method, headers: { ...o.headers, connection: 'close' } }, (a) => {
      let text = '';
      a.setEncoding('utf8');
      a.on('data', (d: string) => { if ((text += d).length > MAX_ANSWER) q.destroy(new Error('the answer is too long')); });
      a.on('end', () => ok({ status: a.statusCode ?? 0, text }));
      a.on('error', no);
    });
    // For the whole answer: one that drips in would never be idle.
    const timer = setTimeout(() => q.destroy(new Error('no answer')), MAX_WAIT_MS);
    q.on('close', () => clearTimeout(timer));
    q.on('error', no);
    q.end(o.body);
  });
}

function find(router: string, own: string, port: number): Promise<URL | null> {
  const s = createSocket('udp4');
  return new Promise<URL | null>((ok) => {
    let over = false;
    const done = (u: URL | null) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      clearInterval(again);
      s.close();
      ok(u);
    };
    const timer = setTimeout(() => done(null), 2500);
    const call = () => {
      for (const st of KINDS) for (const to of [GROUP, router]) s.send(`M-SEARCH * HTTP/1.1\r\nHOST: ${GROUP}:1900\r\nMAN: "ssdp:discover"\r\nMX: 1\r\nST: ${st}\r\n\r\n`, port, to, () => undefined);
    };
    const again = setInterval(call, 800);
    s.once('error', () => done(null));
    s.on('message', (b, from) => {
      const url = from.address === router ? descriptionUrl(b.toString('latin1'), router) : null;
      if (url) done(url);
    });
    s.bind(0, own, () => {
      try {
        s.setMulticastInterface(own);
        s.setMulticastTTL(2);
        call();
      } catch {
        // The network went away just now.
        done(null);
      }
    });
  });
}

export async function upnp(router: string, own: string, port = 1900): Promise<RouterWay | null> {
  const at = await find(router, own, port);
  const c = at && control((await http(at, { method: 'GET' })).text, at);
  if (!c) return null;
  const call = async (action: string, args: Record<string, string | number>) => {
    const body = `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${action} xmlns:u="${c.type}">${Object.entries(args).map(([k, v]) => `<${k}>${escaped(String(v))}</${k}>`).join('')}</u:${action}></s:Body></s:Envelope>`;
    const a = await http(c.url, { method: 'POST', body, headers: { 'content-type': 'text/xml; charset="utf-8"', 'soapaction': `"${c.type}#${action}"`, 'content-length': String(Buffer.byteLength(body)) } });
    return { ok: a.status === 200, text: a.text, code: Number(field(a.text, 'errorCode') ?? 0) };
  };
  return {
    name: 'UPnP',
    address: async () => field((await call('GetExternalIPAddress', {})).text, 'NewExternalIPAddress'),
    open: async (inner, outer, seconds) => {
      const add = (lease: number) => call('AddPortMapping', { NewRemoteHost: '', NewExternalPort: outer, NewProtocol: 'UDP', NewInternalPort: inner, NewInternalClient: own, NewEnabled: 1, NewPortMappingDescription: 'LRemote', NewLeaseDuration: lease });
      let r = await add(seconds);
      // Some routers know only ports that stay open until they are closed. This one is closed with the session, or at the next start.
      const forever = r.code === 725;
      if (forever) r = await add(0);
      return r.ok ? { port: outer, seconds: forever ? Infinity : seconds } : null;
    },
    close: async (_inner, outer) => {
      const r = await call('DeletePortMapping', { NewRemoteHost: '', NewExternalPort: outer, NewProtocol: 'UDP' });
      // 714: there is none, so it is closed.
      return r.ok || r.code === 714;
    },
  };
}
