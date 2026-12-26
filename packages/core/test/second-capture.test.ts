import assert from 'node:assert/strict';
import { test } from 'node:test';
import { firstRepeat, SecondCapture } from '@lremote/core';

const run = (c: SecondCapture, fresh: number, times: number, encoded = fresh) => Array.from({ length: times }, () => c.second({ fresh, encoded }, 60));

test('a second capture starts when a moving screen stays below the wanted rate, and stays when it helps', () => {
  const c = new SecondCapture();
  assert.deepEqual(run(c, 28, 3), [null, null, 'start']);
  assert.deepEqual(run(c, 48, 60), Array(60).fill(null));
});
test('it does not start for a screen that is fast enough, rests, or was slow for a moment only', () => {
  assert.deepEqual(run(new SecondCapture(), 55, 20), Array(20).fill(null));
  assert.deepEqual(run(new SecondCapture(), 8, 20), Array(20).fill(null));
  const c = new SecondCapture();
  for (let i = 0; i < 10; i++) assert.deepEqual([...run(c, 28, 2), ...run(c, 60, 1)], [null, null, null]);
});
test('a film with 30 pictures a second gets one try, and the next ones ever later', () => {
  const c = new SecondCapture();
  const all = run(c, 30, 1200);
  const starts = all.flatMap((x, i) => (x === 'start' ? [i] : []));
  assert.equal(all.filter((x) => x === 'stop').length, starts.length);
  assert.ok(starts.length <= 4, `${starts}`);
  assert.equal(all.indexOf('stop') - starts[0]!, 5);
});
test('more pictures that the encoder cannot take are not worth it', () => {
  const c = new SecondCapture();
  run(c, 28, 3);
  assert.equal(run(c, 50, 5, 28).at(-1), 'stop');
});
test('it ends when the screen rests, and is back soon after', () => {
  const c = new SecondCapture();
  run(c, 28, 3);
  run(c, 48, 10);
  assert.equal(run(c, 0, 10).at(-1), 'stop');
  assert.equal(run(c, 28, 3).at(-1), 'start');
});
test('it never stays on without an answer: little movement ends a trial, and then it waits', () => {
  const c = new SecondCapture();
  run(c, 28, 3);
  const all = run(c, 8, 600);
  assert.equal(all.indexOf('stop'), 9);
  assert.ok(!all.includes('start'));
  const d = new SecondCapture();
  run(d, 28, 3);
  // On and off, never five seconds of movement in all.
  const mixed = Array.from({ length: 60 }, (_, i) => d.second({ fresh: i % 5 ? 8 : 28, encoded: 20 }, 60));
  assert.ok(mixed.indexOf('stop') <= 15 && mixed.indexOf('stop') > 0);
});
test('a second capture that ends by itself again and again is tried ever less', () => {
  const c = new SecondCapture();
  let starts = 0;
  for (let i = 0; i < 1200; i++) if (c.second({ fresh: 28, encoded: 28 }, 60) === 'start') { starts++; c.broke(); }
  assert.ok(starts <= 5, String(starts));
});
test('a repeat waits for the next picture of a slow capture, and comes at once after a pause', () => {
  assert.equal(Math.round(firstRepeat([16, 17, 16])), 27);
  assert.equal(firstRepeat([35, 40, 36]), 64);
  assert.equal(firstRepeat([900, 35, 35]), 20);
  assert.equal(firstRepeat([12]), 20);
  assert.equal(firstRepeat([8, 8, 8]), 20);
});
