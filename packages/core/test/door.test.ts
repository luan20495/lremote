import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Door, type OpenDoor } from '../dist/door.js';

const own = (port: number, ufrag = 'ab', address = '192.168.1.5') => ({ candidate: `candidate:1 1 udp 2122260223 ${address} ${port} typ host generation 0 ufrag ${ufrag}`, sdpMid: '0', sdpMLineIndex: 0, usernameFragment: ufrag });
const soon = () => new Promise((ok) => setImmediate(ok));
function setup(answer: (n: number) => OpenDoor | null) {
  const asked: { address: string; port: number }[][] = [];
  const told: RTCIceCandidateInit[] = [];
  const door = new Door(async (mine) => { asked.push([...mine]); return answer(asked.length); }, (c) => told.push(c));
  return { asked, told, door };
}
let closed: number[] = [];
const opened = (n: number): OpenDoor => ({ address: '203.0.113.7', port: 40_000 + n, close: () => closed.push(n) });

test('a session that runs directly asks the router for nothing', async () => {
  const { asked, door } = setup(opened);
  door.add(own(5000));
  for (let i = 0; i < 10; i++) door.look(true);
  door.look(false); door.look(false); door.look(true); door.look(false); door.look(false);
  await soon();
  assert.equal(asked.length, 0);
});

test('one that does not is told to the other side once, as an address of the same session', async () => {
  closed = [];
  const { asked, told, door } = setup(opened);
  door.add(own(5000));
  door.add({ ...own(6000), candidate: 'candidate:2 1 udp 1 198.51.100.1 6000 typ srflx raddr 192.168.1.5 rport 5000' });
  door.add({ ...own(9), candidate: 'candidate:3 1 tcp 1 192.168.1.5 9 typ host tcptype active' });
  door.add(own(7000, 'ab', '2001:db8::1'));
  for (let i = 0; i < 9; i++) door.look(false);
  await soon();
  assert.deepEqual(asked, [[{ address: '192.168.1.5', port: 5000 }]]);
  assert.equal(told.length, 1);
  assert.match(told[0]!.candidate!, /^candidate:\S+ 1 udp \d+ 203\.0\.113\.7 40001 typ srflx .*ufrag ab\b/);
  assert.equal(told[0]!.usernameFragment, 'ab');
  assert.deepEqual(closed, []);
  door.close();
  assert.deepEqual(closed, [1]);
});

test('a new search for routes asks anew, and the end closes both', async () => {
  closed = [];
  const { asked, told, door } = setup(opened);
  door.add(own(5000));
  for (let i = 0; i < 3; i++) door.look(false);
  await soon();
  door.add(own(5001, 'cd'));
  assert.deepEqual(closed, [], 'the old route may still be in use');
  for (let i = 0; i < 3; i++) door.look(false);
  await soon();
  assert.deepEqual(asked.map((a) => a[0]!.port), [5000, 5001]);
  assert.equal(told[1]!.usernameFragment, 'cd');
  door.close();
  assert.deepEqual(closed.sort(), [1, 2]);
});

test('an answer that comes after the end is closed at once', async () => {
  closed = [];
  const { told, door } = setup(opened);
  door.add(own(5000));
  for (let i = 0; i < 3; i++) door.look(false);
  door.close();
  await soon();
  assert.deepEqual(closed, [1]);
  assert.equal(told.length, 0);
});
