import assert from 'node:assert/strict';
import { test } from 'node:test';
import { macPermissionNames } from './mac-names.js';
import { checkConfig, connections } from './tunnel-config.js';

test('each macOS gets the names it shows', () => {
  const names = (v: string) => { const n = macPermissionNames(v); return [n.screen.title, n.input.title]; };
  assert.match(names('14.7.1')[0]!, /^Ghi màn hình \(/);
  assert.match(names('15.0')[0]!, /System Audio/);
  for (const v of ['14.7.1', '15.6', '26.2']) assert.match(names(v)[1]!, /^Trợ năng/);
  for (const v of ['27.0', '27.2.1']) assert.equal(names(v)[1], 'Device Control and Data Access');
  for (const v of ['27.3', '27.10', '28.0']) assert.equal(names(v)[1], 'System & App Protection Override');
  assert.match(macPermissionNames('27.2').inputLink, /Privacy_Accessibility$/);
  assert.match(macPermissionNames('27.3').inputLink, /\?Privacy$/);
});

const guide = `tunnel: 6ff42ae2-765d-4adf-8112-31c55c1551ef
credentials-file: C:\\Users\\a\\.cloudflared\\6ff42ae2.json
ingress:
  - hostname: remote.example.com
    service: http://127.0.0.1:8788
  - service: http_status:404
`;
const there = () => true;
test('the settings of the guide are fine', () => {
  assert.deepEqual(checkConfig(guide, 8788, there), { name: 'remote.example.com', problem: null });
  assert.deepEqual(checkConfig(guide.replaceAll('\n', '\r\n').replace('http://127.0.0.1:8788', '"http://localhost:8788" # LRemote'), 8788, there), { name: 'remote.example.com', problem: null });
});
test('a tunnel to the wrong door, a lost key and an unreadable file are named', () => {
  // On the ordinary port the server takes everybody for a neighbour.
  assert.equal(checkConfig(guide.replace('8788', '8787'), 8788, there).problem, 'port');
  assert.equal(checkConfig(`${guide}  - hostname: b.example.com\n    service: https://localhost:8787\n`, 8788, there).problem, 'port');
  assert.equal(checkConfig(guide, 9000, there).problem, 'port');
  assert.equal(checkConfig(guide, 8788, () => false).problem, 'key');
  assert.equal(checkConfig('', 8788, there).problem, 'unread');
  assert.equal(checkConfig(guide.replace(/^/gm, '# '), 8788, there).problem, 'unread');
});
test('anything in it that opens more than web pages, or that this app cannot read, is not started', () => {
  const problem = (more: string) => checkConfig(`${guide}${more}\n`, 8788, there).problem;
  for (const more of ['  - service: socks-proxy', '  - hostname: a.example.com\n    service: ssh://localhost:22', '  - service: hello_world', '  - service: unix:/tmp/x', 'logfile: C:\\Users\\a\\x.bat', 'log-directory: C:\\x', 'url: http://a']) assert.equal(problem(more), 'more', more);
  for (const more of ['  - {hostname: b.example.com, service: "https://localhost:8787"}', '  - "service": https://localhost:8787', '  - *other', '  - service: |', 'x']) assert.equal(problem(more), 'unread', more);
  for (const more of ['  - service: https://192.168.1.4:8787', '  - service: http://0.0.0.0:8787/']) assert.equal(problem(more), 'port', more);
  assert.equal(problem('  - hostname: b.example.com\n    service: http://127.0.0.1:3000\n    originRequest:\n      noTLSVerify: true'), null);
});
test('connections are counted from what cloudflared says', () => {
  const up = new Set<string>();
  const say = (l: string) => { connections(up, l); return up.size; };
  assert.equal(say('2026-12-26T01:02:03Z INF Starting tunnel tunnelID=6ff'), 0);
  assert.equal(say('2026-12-26T01:02:03Z INF Registered tunnel connection connIndex=0 connection=1 event=0 ip=198.51.100.1 location=sin01 protocol=quic'), 1);
  assert.equal(say('2026-12-26T01:02:04Z INF Registered tunnel connection connIndex=1 connection=2 event=0 ip=198.51.100.2 location=sin02 protocol=quic'), 2);
  assert.equal(say('2026-12-26T01:05:00Z ERR Serve tunnel error error="timeout: no recent network activity" connIndex=0 event=0 ip=198.51.100.1'), 1);
  assert.equal(say('2026-12-26T01:05:00Z ERR Connection terminated error="x" connIndex=1'), 0);
});
