import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { relayAllowance, Thrift } from '../dist/index.js';

const PLAN = 8e6;

test('takes less while the picture is finer than anyone can see, but keeps enough for a movement to begin', () => {
  const t = new Thrift();
  assert.equal(t.second(18, 7e6, PLAN), true);
  assert.ok(t.ceiling < 7e6);
  for (let i = 0; i < 20; i++) t.second(15, t.ceiling, PLAN);
  assert.equal(t.ceiling, 4e6);
  assert.equal(t.second(23, 4e6, PLAN), false, 'good enough stays');
});

test('gives back at once when the picture is coarse', () => {
  const t = new Thrift();
  for (let i = 0; i < 20; i++) t.second(15, 5e6, PLAN);
  t.second(27, 4e6, PLAN);
  assert.ok(t.ceiling > 5e6 && t.ceiling < PLAN);
  t.second(33, 4e6, PLAN);
  assert.equal(t.ceiling, Infinity);
  assert.equal(t.second(null, 8e6, PLAN), false, 'an encoder that does not say is left alone');
});

test('the relay takes less when the month runs low, and never nothing', () => {
  assert.deepEqual([Infinity, 900e9, 200e9, 100e9, 1e9].map(relayAllowance), [Infinity, Infinity, 5e6, 3.5e6, 2.5e6]);
});
