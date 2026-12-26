/**
 * A stand-in for the part of a home router that opens ports for its own people: node router.mjs nat-pmp|upnp <inner address> <outer address>
 * Runs in the router's network and changes its iptables, as a real one does. Prints every port it opens and closes.
 */
import { execFileSync } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { createServer } from 'node:http';

const [, , kind, inside, outside] = process.argv;
const open = new Map();
const rules = (what, { outer, to, port }) => {
  execFileSync('iptables', ['-t', 'nat', what, 'PREROUTING', '-i', 'sim0', '-p', 'udp', '--dport', String(outer), '-j', 'DNAT', '--to-destination', `${to}:${port}`]);
  execFileSync('iptables', [what, 'FORWARD', '-i', 'sim0', '-p', 'udp', '-d', to, '--dport', String(port), '-j', 'ACCEPT']);
};
const add = (outer, to, port) => {
  close(outer);
  rules('-I', { outer, to, port });
  open.set(outer, { outer, to, port });
  console.log(`open ${outer} ${to}:${port}`);
};
const close = (outer) => {
  const was = open.get(outer);
  if (!was) return;
  rules('-D', was);
  open.delete(outer);
  console.log(`close ${outer}`);
};

if (kind === 'nat-pmp') {
  const s = createSocket('udp4');
  s.on('message', (b, from) => {
    if (b[1] === 0) return s.send(Buffer.from([0, 128, 0, 0, 0, 0, 0, 1, ...outside.split('.').map(Number)]), from.port, from.address);
    const [inner, wish, seconds] = [b.readUInt16BE(4), b.readUInt16BE(6), b.readUInt32BE(8)];
    if (seconds) add(wish, from.address, inner);
    else for (const m of [...open.values()]) if (m.to === from.address && m.port === inner) close(m.outer);
    const a = Buffer.alloc(16);
    a[1] = 129;
    a.writeUInt16BE(inner, 8);
    a.writeUInt16BE(seconds ? wish : 0, 10);
    a.writeUInt32BE(seconds, 12);
    s.send(a, from.port, from.address);
  });
  s.bind(5351, inside, () => console.log('READY'));
} else {
  const web = createServer((q, a) => {
    if (q.method === 'GET') return a.end('<?xml version="1.0"?><root><device><serviceList><service><serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType><controlURL>/ctl</controlURL></service></serviceList></device></root>');
    let body = '';
    q.on('data', (d) => (body += d)).on('end', () => {
      const v = (n) => new RegExp(`<${n}>([^<]*)</${n}>`).exec(body)?.[1];
      if (/#AddPortMapping/.test(q.headers.soapaction)) add(Number(v('NewExternalPort')), v('NewInternalClient'), Number(v('NewInternalPort')));
      if (/#DeletePortMapping/.test(q.headers.soapaction)) close(Number(v('NewExternalPort')));
      a.end(`<s:Envelope><s:Body><NewExternalIPAddress>${outside}</NewExternalIPAddress></s:Body></s:Envelope>`);
    });
  }).listen(5000, inside);
  const s = createSocket({ type: 'udp4', reuseAddr: true });
  s.on('message', (b, from) => String(b).startsWith('M-SEARCH') && s.send(`HTTP/1.1 200 OK\r\nST: urn:schemas-upnp-org:device:InternetGatewayDevice:1\r\nLOCATION: http://${inside}:5000/root.xml\r\n\r\n`, from.port, from.address));
  s.bind(1900, () => {
    s.addMembership('239.255.255.250', inside);
    web.once('listening', () => console.log('READY'));
    if (web.listening) console.log('READY');
  });
}
