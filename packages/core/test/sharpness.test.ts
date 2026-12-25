import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RoomTest, Sharpness, type Second } from '@lremote/core';

const good: Second = { quantiser: 14, offered: 60, changed: 60, encoded: 60, used: 3e6, room: 7e6 };
const coarse: Second = { quantiser: 42, offered: 60, changed: 60, encoded: 55, used: 1e6, room: 1e6 };
const starved: Second = { quantiser: 42, offered: 60, changed: 60, encoded: 4, used: 0.6e6, room: 0.7e6 };
const run = (s: Sharpness, x: Second, times: number) => { for (let i = 0; i < times; i++) s.second(x); return s.factor; };

test('a short drop leaves the size alone, a lasting one halves it', () => {
  const s = new Sharpness();
  assert.equal(run(s, coarse, 3), 1);
  assert.equal(run(s, good, 1), 1);
  assert.equal(run(s, coarse, 3), 1);
  assert.equal(run(s, coarse, 1), 2);
});
test('too few pictures count double, and the picture never gets smaller than a quarter', () => {
  const s = new Sharpness();
  assert.equal(run(s, starved, 1), 1);
  assert.equal(run(s, starved, 1), 2);
  assert.equal(run(s, starved, 10), 4);
});
test('grows back within seconds, and waits longer each time that was too early', () => {
  const s = new Sharpness();
  run(s, starved, 2);
  assert.equal(run(s, good, 2), 2);
  assert.equal(run(s, good, 1), 1);
  assert.equal(run(s, starved, 3), 1, 'the first picture in the new size takes its time');
  run(s, starved, 1);
  assert.equal(run(s, good, 5), 2);
  assert.equal(run(s, good, 1), 1);
});
test('a middling picture grows soon when the network has room, and later when it has not', () => {
  const sizes = (x: Partial<Second>) => { const s = new Sharpness(); run(s, starved, 2); return [3, 8, 1].map((n) => run(s, { ...good, ...x }, n)); };
  assert.deepEqual(sizes({ quantiser: 27, used: 2e6, room: 4e6 }), [1, 1, 1]);
  assert.deepEqual(sizes({ quantiser: 27, used: 5e6, room: 7e6 }), [1, 1, 1], 'plenty, though much of it is in use');
  assert.deepEqual(sizes({ quantiser: 27, used: 2e6, room: 2.4e6 }), [2, 2, 1]);
  assert.deepEqual(sizes({ quantiser: 37, used: 2e6, room: 2.4e6 }), [2, 2, 2]);
});
test('a screen at rest gets its full size back, on any network and however often it had to shrink', () => {
  const s = new Sharpness();
  run(s, starved, 20);
  assert.equal(s.factor, 4);
  const rest: Second = { quantiser: 33, offered: 30, changed: 1, encoded: 30, used: 0.6e6, room: 0.7e6 };
  assert.equal(run(s, rest, 1), 4);
  assert.equal(run(s, rest, 1), 1);
  assert.equal(run(s, { ...rest, quantiser: 45, encoded: 3 }, 20), 1, 'nothing moves, so it gets sharp in time');
  assert.equal(run(s, coarse, 1), 1);
  assert.equal(run(s, coarse, 1), 2, 'the same movement again');
  assert.equal(run(s, { ...rest, changed: 8, used: 0.1e6 }, 2), 1, 'a line that keeps turning is rest too');
});
test('a screen at rest is not a starved one', () => {
  assert.equal(run(new Sharpness(), { quantiser: null, offered: 0, changed: 0, encoded: 0, used: 0, room: 2e6 }, 20), 1);
});
test('asks for more room only while it could use it', () => {
  const asks = (x: Partial<Second>, limit = 8e6) => { const t = new RoomTest(); return [1, 2, 3].some(() => t.second({ ...good, ...x }, limit)); };
  assert.equal(asks({ room: 2.5e6, used: 2.4e6 }), true);
  assert.equal(asks({ room: 2.5e6, used: 0.1e6 }), true, 'at rest, so that the next movement finds room');
  assert.equal(asks({ room: 9e6 }), false);
  assert.equal(asks({ room: 9e6, used: 2e6 }, 15e6), false);
  assert.equal(asks({ room: null }, 15e6), false);
});
test('asks less often while there is no more, and often again after a drop or a success', () => {
  const t = new RoomTest();
  const gaps = (room: number, seconds: number) => { const at: number[] = []; for (let i = 1; i <= seconds; i++) if (t.second({ ...good, used: room, room }, 8e6)) at.push(i); return at; };
  assert.deepEqual(gaps(2.5e6, 30), [2, 6, 14, 22, 30]);
  assert.deepEqual(gaps(1e6, 7), [2, 6], 'a drop');
  assert.deepEqual(gaps(3e6, 6), [1, 5], 'a success');
});
