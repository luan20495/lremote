import assert from 'node:assert/strict';
import { createSocket } from 'node:dgram';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { RouterDoor, type Kept, type Way } from './door.js';
import { WindowPorts, type Window } from './windows.js';
import { fromLinux, fromMac, fromWindows, isPublic } from './gateway.js';
import { natPmp } from './nat-pmp.js';
import { control, descriptionUrl, field, upnp } from './upnp.js';

test('the router is found in what each system prints, in any language', () => {
  const windows = (words: string) => `===========\n${words}\n===========\n${words}\n  Network    Netmask  Gateway\n          0.0.0.0          0.0.0.0      192.168.1.1     192.168.1.50     35\n          0.0.0.0          0.0.0.0         10.8.0.1       10.8.0.2    281\n        127.0.0.0        255.0.0.0         On-link         127.0.0.1    331\n`;
  assert.equal(fromWindows(windows('IPv4 Route Table')), '192.168.1.1');
  assert.equal(fromWindows(windows('Bảng định tuyến IPv4')), '192.168.1.1');
  assert.equal(fromWindows('          0.0.0.0          0.0.0.0         On-link       10.8.0.2    281\n'), null);
  assert.equal(fromMac('   route to: default\ndestination: default\n       mask: default\n    gateway: 192.168.1.1\n  interface: en0\n'), '192.168.1.1');
  assert.equal(fromMac('    gateway: fe80::1%en0\n'), null);
  assert.equal(fromLinux('Iface\tDestination\tGateway\tFlags\neth0\t00000000\t0101A8C0\t0003\t0\neth0\t0001A8C0\t00000000\t0001\n'), '192.168.1.1');
});
test('addresses that nobody on the internet can call', () => {
  for (const a of ['192.168.1.1', '10.0.0.1', '172.16.0.1', '172.31.9.9', '100.64.0.1', '100.127.1.1', '0.0.0.0', '127.0.0.1', '169.254.1.1', '224.0.0.1', '192.0.0.4', 'x', '']) assert.ok(!isPublic(a), a);
  for (const a of ['8.8.8.8', '172.32.0.1', '100.63.0.1', '100.128.0.1', '192.167.1.1']) assert.ok(isPublic(a), a);
});
test('only the router itself may say where to ask, and only about itself', () => {
  const answer = (url: string) => `HTTP/1.1 200 OK\r\nLOCATION: ${url}\r\nST: x\r\n\r\n`;
  assert.equal(descriptionUrl(answer('http://192.168.1.1:5000/root.xml'), '192.168.1.1')?.href, 'http://192.168.1.1:5000/root.xml');
  for (const bad of ['http://192.168.1.66/root.xml', 'https://192.168.1.1/', 'http://192.168.1.1@evil.example/', 'file:///etc/passwd', '']) assert.equal(descriptionUrl(answer(bad), '192.168.1.1'), null, bad);
  const xml = (path: string, base = '') => `<root>${base}<service><serviceType>urn:schemas-upnp-org:service:Layer3Forwarding:1</serviceType><controlURL>/no</controlURL></service><service><serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType><controlURL>${path}</controlURL></service></root>`;
  const from = new URL('http://192.168.1.1:5000/root.xml');
  assert.equal(control(xml('/ctl/IPConn'), from)?.url.href, 'http://192.168.1.1:5000/ctl/IPConn');
  assert.equal(control(xml('ctl', '<URLBase>http://192.168.1.1:80/a/</URLBase>'), from)?.url.href, 'http://192.168.1.1/a/ctl');
  assert.equal(control(xml('http://10.0.0.9/x'), from), null);
  assert.equal(control('<root></root>', from), null);
});

test('nothing a router can say keeps this app busy', () => {
  const t = performance.now();
  const from = new URL('http://192.168.1.1/');
  for (const bad of [`<a>${' '.repeat(60_000)}`, '<NewExternalIPAddress '.repeat(3000), `<NewExternalIPAddress>${' '.repeat(60_000)}<`, '<service>'.repeat(7000), '<service><serviceType>'.repeat(3000)]) {
    field(bad, 'NewExternalIPAddress');
    control(bad, from);
  }
  assert.ok(performance.now() - t < 500);
});

test('NAT-PMP: address, open, close, a refusal and silence', async () => {
  const router = createSocket('udp4');
  const asked: number[][] = [];
  let refuse = false;
  router.on('message', (b, from) => {
    asked.push([...b]);
    if (b[1] === 0) return router.send(Buffer.from([0, 128, 0, 0, 0, 0, 0, 9, 198, 51, 7, 5]), from.port, from.address);
    const a = Buffer.alloc(16);
    a[1] = 129;
    a.writeUInt16BE(refuse ? 2 : 0, 2);
    b.copy(a, 8, 4, 6);
    // This router gives another port than the one asked for.
    a.writeUInt16BE(b.readUInt32BE(8) ? 40_123 : 0, 10);
    a.writeUInt32BE(b.readUInt32BE(8), 12);
    router.send(a, from.port, from.address);
  });
  await new Promise<void>((ok) => router.bind(0, '127.0.0.1', ok));
  const { port } = router.address();
  const way = (await natPmp('127.0.0.1', port))!;
  assert.equal(await way.address(), '198.51.7.5');
  assert.deepEqual(await way.open(5000, 5000, 3600), { port: 40_123, seconds: 3600 });
  assert.equal(await way.close(5000, 40_123), true);
  assert.deepEqual(asked.at(-1), [0, 1, 0, 0, 0x13, 0x88, 0, 0, 0, 0, 0, 0]);
  refuse = true;
  assert.equal(await way.open(5000, 5000, 3600), null);
  assert.equal(await way.close(5000, 40_123), false);
  router.close();
  assert.equal(await natPmp('127.0.0.1', port), null);
});

test('UPnP: found by asking around, opens and closes a port, copes with a router that knows no end', async () => {
  const calls: string[] = [];
  let forever = false;
  const web = createServer((q, a) => {
    if (q.method === 'GET') return void a.end('<root><service><serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType><controlURL>/ctl</controlURL></service></root>');
    let body = '';
    q.on('data', (d) => (body += d)).on('end', () => {
      const action = /#(\w+)"/.exec(String(q.headers['soapaction']))![1]!;
      const value = (n: string) => new RegExp(`<${n}>([^<]*)</${n}>`).exec(body)?.[1];
      calls.push([action, value('NewExternalPort'), value('NewInternalPort'), value('NewInternalClient'), value('NewLeaseDuration')].filter((x) => x !== undefined).join(' '));
      if (forever && value('NewLeaseDuration') !== '0' && action === 'AddPortMapping') return void a.writeHead(500).end('<errorCode>725</errorCode>');
      a.end(action === 'GetExternalIPAddress' ? '<NewExternalIPAddress>198.51.7.5</NewExternalIPAddress>' : '<ok/>');
    });
  });
  await new Promise<void>((ok) => web.listen(0, '127.0.0.1', ok));
  const at = `http://127.0.0.1:${(web.address() as AddressInfo).port}/root.xml`;
  const ssdp = createSocket('udp4');
  ssdp.on('message', (b, from) => /M-SEARCH/.test(String(b)) && ssdp.send(`HTTP/1.1 200 OK\r\nLOCATION: ${at}\r\n\r\n`, from.port, from.address));
  await new Promise<void>((ok) => ssdp.bind(0, '127.0.0.1', ok));
  const way = (await upnp('127.0.0.1', '127.0.0.1', ssdp.address().port))!;
  assert.equal(await way.address(), '198.51.7.5');
  assert.deepEqual(await way.open(5000, 5001, 3600), { port: 5001, seconds: 3600 });
  forever = true;
  assert.deepEqual(await way.open(5000, 5002, 3600), { port: 5002, seconds: Infinity });
  assert.equal(await way.close(5000, 5002), true);
  assert.deepEqual(calls, ['GetExternalIPAddress', 'AddPortMapping 5001 5000 127.0.0.1 3600', 'AddPortMapping 5002 5000 127.0.0.1 3600', 'AddPortMapping 5002 5000 127.0.0.1 0', 'DeletePortMapping 5002']);
  ssdp.close();
  web.closeAllConnections();
  web.close();
});

/** A router whose answers the test decides. */
function router() {
  const list: { now: Kept[] } = { now: [] };
  const open = new Set<number>();
  const r = { list, open, closes: true, before: () => Promise.resolve() as Promise<unknown>, address: '8.8.4.4' };
  const way: Way = { router: '192.168.1.1', own: '192.168.1.5', way: {
    name: 'UPnP', address: () => Promise.resolve(r.address),
    open: async (_inner, outer) => { await r.before(); open.add(outer); return { port: outer, seconds: 3600 }; },
    close: (_inner, outer) => { if (r.closes) open.delete(outer); return Promise.resolve(r.closes); },
  } };
  class Test extends RouterDoor { protected override find() { return Promise.resolve(way); } }
  const door = () => new Test({ changed: () => undefined, memory: { read: () => list.now, write: (all) => { list.now = all; } } });
  return Object.assign(r, { door });
}
const mine = [{ address: '10.8.0.2', port: 5001 }, { address: '192.168.1.5', port: 5000 }];

test('a port opens only while the switch is on, for the right socket, and closes with the session', async () => {
  const r = router();
  const door = r.door();
  assert.equal(await door.open(mine), null);
  await door.on();
  assert.deepEqual(await door.open(mine), { address: '8.8.4.4', port: 5000, inner: 5000 });
  assert.deepEqual(r.list.now, [{ router: '192.168.1.1', outer: 5000 }]);
  await door.close(5000);
  assert.deepEqual([[...r.open], r.list.now], [[], []]);
  r.address = '100.70.1.1';
  assert.equal(await door.open(mine), null);
  assert.equal(door.state.is, 'shared');
});
test('switched off while the router still thinks: nothing stays open, and the switch stays off', async () => {
  const r = router();
  const door = r.door();
  await door.on();
  let go!: (v?: unknown) => void;
  r.before = () => new Promise((ok) => (go = ok));
  const asked = door.open(mine);
  await new Promise((ok) => setTimeout(ok, 5));
  await door.off();
  go();
  assert.equal(await asked, null);
  assert.deepEqual([[...r.open], r.list.now, door.state.is], [[], [], 'off']);
});
test('a port that did not close is closed at the next start, even with the switch off', async () => {
  const r = router();
  const door = r.door();
  await door.on();
  await door.open(mine);
  r.closes = false;
  await door.off();
  assert.deepEqual([[...r.open], r.list.now.length], [[5000], 1]);
  r.closes = true;
  await r.door().clean();
  assert.deepEqual([[...r.open], r.list.now], [[], []]);
});
test('no answer is no refusal: the port is closed to be sure, and remembered where that fails too', async () => {
  const r = router();
  const door = r.door();
  await door.on();
  r.before = () => Promise.reject(new Error('timeout'));
  assert.equal(await door.open(mine), null);
  assert.deepEqual(r.list.now, []);
  r.closes = false;
  assert.equal(await door.open(mine), null);
  assert.equal(r.list.now.length, 1);
});
test('a port goes with its session, whichever side ends it and whenever', async () => {
  const r = router();
  const door = r.door();
  await door.on();
  const ports = new WindowPorts(door);
  const gone: (() => void)[] = [];
  const w: Window = { isDestroyed: () => false, once: (_e, f) => gone.push(f) };
  let session = true;
  const open = () => ports.open(w, mine, 1, () => session);
  const got = await open();
  assert.equal(await open(), null, 'one for each session');
  // The controlled side presses stop: the session is over before the window gives the port back.
  session = false;
  await ports.close(w, got!.inner);
  assert.equal(r.open.size, 0);
  session = true;
  const late = open();
  session = false;
  assert.equal(await late, null);
  assert.equal(r.open.size, 0);
  session = true;
  assert.ok(await open());
  await ports.close({ ...w }, 5000);
  assert.equal(r.open.size, 1, 'another window cannot close it');
  gone.forEach((f) => f());
  await door.off();
  assert.deepEqual([r.open.size, r.list.now], [0, []]);
});
