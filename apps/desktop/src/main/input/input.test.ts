import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { InputEvent } from '@noidesk/core';
import { ClickCounter, naturalFlags } from './mac.js';
import { Injector, type Backend } from './types.js';
import { codeInput, mouseInput, textInputs, toAbsolute } from './win.js';

function fake() {
  const log: unknown[][] = [];
  const rec = (name: string) => (...a: unknown[]) => void log.push([name, ...a]);
  const backend = { move: rec('move'), button: rec('button'), wheel: rec('wheel'), key: rec('key'), text: rec('text'), cursor: () => ({ x: 0, y: 0 }) } as Backend;
  return { log, inj: new Injector(backend) };
}

test('coordinates land inside a secondary display on the left (negative origin)', () => {
  const { log, inj } = fake();
  inj.setRect({ x: -1920, y: 100, width: 1920, height: 1080 });
  inj.apply({ t: 'm', n: 1, x: 0, y: 0 });
  inj.apply({ t: 'm', n: 2, x: 1, y: 1 });
  assert.deepEqual(log, [['move', -1920, 100, null], ['move', -1, 1179, null]]);
});

test('ending a session releases exactly what is held', () => {
  const { log, inj } = fake();
  inj.setRect({ x: 0, y: 0, width: 101, height: 101 });
  const seq: InputEvent[] = [
    { t: 'k', n: 1, c: 'ShiftLeft', d: true }, { t: 'k', n: 2, c: 'KeyA', d: true }, { t: 'k', n: 3, c: 'KeyA', d: false },
    { t: 'b', n: 4, b: 0, d: true, x: 0.5, y: 0.5 }, { t: 'm', n: 5, x: 1, y: 1 },
  ];
  seq.forEach((e) => inj.apply(e));
  assert.deepEqual(log.at(-1), ['move', 100, 100, 0], 'holding the left button makes it a drag');
  log.length = 0;
  inj.releaseAll();
  assert.deepEqual(log, [['key', 'ShiftLeft', false], ['button', 0, false, 100, 100]]);
  log.length = 0;
  inj.releaseAll();
  inj.apply({ t: 'k', n: 6, c: 'KeyZ', d: false });
  inj.apply({ t: 'b', n: 7, b: 2, d: false, x: 0, y: 0 });
  assert.deepEqual(log, [], 'never releases what was not pressed');
});

test('Windows: 64-bit INPUT layout', () => {
  const m = mouseInput(-5, 7, -120, 0x0800);
  assert.equal(m.length, 40);
  assert.deepEqual([m.readUInt32LE(0), m.readInt32LE(8), m.readInt32LE(12), m.readInt32LE(16), m.readUInt32LE(20)], [0, -5, 7, -120, 0x0800]);
  const right = codeInput('ArrowRight', false)!;
  assert.deepEqual([right.readUInt32LE(0), right.readUInt16LE(10), right.readUInt32LE(12)], [1, 0x4d, 0x8 | 0x1 | 0x2]);
  assert.equal(codeInput('KhongCo', true), null);
});

test('Windows: accents, emoji and line breaks', () => {
  const units = textInputs('ệ👋\r\n').map((b) => [b.readUInt16LE(10), b.readUInt32LE(12)]);
  assert.deepEqual(units, [
    [0x1ec7, 4], [0x1ec7, 6],
    [0xd83d, 4], [0xdc4b, 4], [0xd83d, 6], [0xdc4b, 6],
    [0x1c, 8], [0x1c, 10],
  ]);
});

test('Windows: absolute coordinates convert back to the same pixel', () => {
  for (const [origin, size] of [[0, 1920], [-1920, 5760], [0, 3840], [-1080, 2520]] as const) {
    for (let p = origin; p < origin + size; p++) {
      const back = origin + Math.floor((toAbsolute(p, origin, size) * size) / 65536);
      assert.equal(back, p);
    }
  }
});

test('macOS: double click and key flags', () => {
  const c = new ClickCounter();
  assert.equal(c.down(0, 10, 10, 1000), 1);
  assert.equal(c.down(0, 11, 10, 1200), 2);
  assert.equal(c.down(0, 11, 10, 1300), 3);
  assert.equal(c.down(0, 90, 10, 1400), 1, 'different place');
  assert.equal(c.down(0, 90, 10, 2400), 1, 'too slow');
  assert.equal(c.down(2, 90, 10, 2450), 1, 'different button');
  assert.equal(naturalFlags('ArrowUp'), 0xa00000);
  assert.equal(naturalFlags('KeyA'), 0);
});
