import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { InputEvent } from '@lremote/core';
import { fromColour, fromMasks, fromPremultiplied } from '../cursor/pixels.js';
import { COMMAND, CONTROL, SHIFT, Taken } from '../mac-keys.js';
import { listNames } from '../names.js';
import { mailHint } from '../../renderer/mail-hint.js';
import { ClickCounter, naturalFlags, Steps } from './mac.js';
import { Crew, Injector, type Backend } from './types.js';
import { codeInput, mouseInput, textInputs, toAbsolute, WheelUnits } from './win.js';

function fake() {
  const log: unknown[][] = [];
  const rec = (name: string) => (...a: unknown[]) => void log.push([name, ...a]);
  const backend = { move: rec('move'), button: rec('button'), wheel: rec('wheel'), zoom: rec('zoom'), key: rec('key'), text: rec('text'), cursor: () => ({ x: 0, y: 0 }) } as Backend;
  const crew = new Crew();
  return { log, inj: new Injector(backend, undefined, crew), other: new Injector(backend, undefined, crew) };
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

test('two devices: Shift, Control, Alt and Command count only for the one that holds them', () => {
  const { log, inj, other } = fake();
  const key = (c: string, d: boolean): InputEvent => ({ t: 'k', n: 1, c, d });
  const took = () => log.splice(0).map((l) => `${String(l[0])} ${String(l[1])} ${String(l[2])}`);
  inj.apply(key('ControlLeft', true));
  other.apply(key('KeyA', true));
  assert.deepEqual(took(), ['key ControlLeft true', 'key ControlLeft false', 'key KeyA true']);
  other.apply(key('KeyA', false));
  other.apply({ t: 'm', n: 1, x: 0, y: 0 });
  inj.apply(key('KeyC', true));
  assert.deepEqual(took().slice(2), ['key ControlLeft true', 'key KeyC true'], 'and it is back for its owner');
  other.apply(key('ShiftLeft', true));
  inj.apply(key('ControlLeft', false));
  assert.deepEqual(took(), ['key ControlLeft false', 'key ShiftLeft true', 'key ShiftLeft false'], 'a key put aside is not pressed again just to let go of it');
  other.leave();
  assert.deepEqual(took(), [], 'its Shift was up already');
  inj.leave();
  assert.deepEqual(took(), ['key KeyC false']);
});

test('two devices: nobody disturbs a drag, and leaving lets go of no more than its own', () => {
  const { log, inj, other } = fake();
  const press = (d: boolean): InputEvent => ({ t: 'b', n: 1, b: 0, d, x: 0, y: 0 });
  inj.apply(press(true));
  log.length = 0;
  other.apply({ t: 'm', n: 1, x: 1, y: 1 });
  other.apply(press(true));
  other.apply(press(false));
  other.apply({ t: 'w', n: 1, dx: 0, dy: 100 });
  other.leave();
  assert.deepEqual(log, []);
  inj.apply(press(false));
  assert.deepEqual(log, [['button', 0, false, 0, 0]]);
});

test('two devices: a drag that stands still gives the pointer free', () => {
  const { log, inj, other } = fake();
  inj.apply({ t: 'b', n: 1, b: 0, d: true, x: 0, y: 0 });
  inj.lastUse -= 3001;
  log.length = 0;
  other.apply({ t: 'm', n: 1, x: 1, y: 1 });
  assert.deepEqual(log.map((l) => l[0]), ['button', 'move']);
  inj.apply({ t: 'b', n: 2, b: 0, d: false, x: 0, y: 0 });
  assert.equal(log.length, 2, 'not released twice');
});

test('the sign lists who is there', () => {
  assert.deepEqual([['A'], ['A', 'B'], ['A', 'B', 'C'], ['A', 'B', 'C', 'D', 'E']].map(listNames), ['A', 'A và B', 'A, B và C', 'A, B và 3 thiết bị khác']);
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

test('side buttons are pressed, dragged with and released', () => {
  const { log, inj } = fake();
  inj.setRect({ x: 0, y: 0, width: 101, height: 101 });
  inj.apply({ t: 'b', n: 1, b: 3, d: true, x: 0, y: 0 });
  inj.apply({ t: 'm', n: 2, x: 1, y: 1 });
  inj.releaseAll();
  assert.deepEqual(log, [['button', 3, true, 0, 0], ['move', 100, 100, 3], ['button', 3, false, 100, 100]]);
});

test('Windows: every step of a wheel is exactly 120, and pixels add up without a loss', () => {
  const w = new WheelUnits();
  for (let i = 0; i < 1000; i++) assert.deepEqual(w.add(0, 100, true), [0, -120]);
  assert.deepEqual(w.add(0, -300, true), [0, 360]);
  assert.deepEqual(w.add(100, 0, true), [120, 0]);
  let sum = 0;
  for (let i = 0; i < 1000; i++) sum += w.add(0, 0.7, false)[1];
  assert.equal(sum, -840);
});

test('Windows: Pause has no plain scan code', () => {
  const pause = codeInput('Pause', true)!;
  assert.deepEqual([pause.readUInt16LE(8), pause.readUInt32LE(12)], [0x13, 0]);
});

test('macOS: a step is three lines, a slow wheel adds up, and turning back starts afresh', () => {
  const s = new Steps(100 / 3);
  for (let i = 0; i < 100; i++) assert.equal(s.add(100), 3);
  assert.equal(s.add(-100), -3);
  const z = new Steps(10);
  assert.deepEqual([4, 4, 4, -4, -4, -4].map((d) => z.add(d)), [0, 0, 1, 0, 0, -1]);
});

test('macOS: the double-click speed of the machine counts', () => {
  const c = new ClickCounter(() => 900);
  assert.equal(c.down(0, 10, 10, 1000), 1);
  assert.equal(c.down(0, 10, 10, 1800), 2);
});

test('macOS: only shortcuts the system keeps are taken, and what was pressed is released', () => {
  const t = new Taken();
  const [TAB, KEY_C, UP, ESC] = [0x30, 0x08, 0x7e, 0x35];
  assert.equal(t.take(TAB, true, 0), null, 'plain Tab reaches the window anyway');
  assert.equal(t.take(TAB, false, 0), null);
  assert.equal(t.take(KEY_C, true, COMMAND), null);
  assert.equal(t.take(ESC, true, COMMAND | 0x80000), null, 'force quit stays on this Mac');
  assert.equal(t.take(TAB, true, COMMAND | 0x8), 'Tab');
  assert.equal(t.take(TAB, true, COMMAND | SHIFT), 'Tab');
  assert.equal(t.take(TAB, false, 0), 'Tab', 'Cmd was let go first');
  assert.equal(t.take(UP, true, CONTROL | 0xa00000), 'ArrowUp');
  assert.equal(t.take(UP, true, COMMAND), 'ArrowUp', 'a repeat of a key already taken');
  assert.equal(t.take(UP, false, CONTROL), 'ArrowUp');
  assert.equal(t.take(UP, true, COMMAND), null);
});

test('pointer pictures: colour with and without alpha, two colours, inverted pixels, premultiplied', () => {
  assert.deepEqual([...fromColour(Uint8Array.from([1, 2, 3, 128, 0, 0, 0, 0]), new Uint8Array(8))], [3, 2, 1, 128, 0, 0, 0, 0]);
  assert.deepEqual([...fromColour(Uint8Array.from([1, 2, 3, 0, 9, 9, 9, 0]), Uint8Array.from([0, 0, 0, 0, 255, 255, 255, 0]))], [3, 2, 1, 255, 9, 9, 9, 0]);
  const px = (...on: number[]) => on.flatMap((v) => [v, v, v, 0]);
  // 3 x 1: see-through, inverted, see-through. The inverted pixel turns black with a white edge.
  const line = fromMasks(Uint8Array.from([...px(255, 255, 255), ...px(0, 255, 0)]), 3);
  assert.deepEqual([...line], [255, 255, 255, 255, 0, 0, 0, 255, 255, 255, 255, 255]);
  // Black, white, see-through.
  assert.deepEqual([...fromMasks(Uint8Array.from([...px(0, 0, 255), ...px(0, 255, 0)]), 3)], [0, 0, 0, 255, 255, 255, 255, 255, 0, 0, 0, 0]);
  assert.deepEqual([...fromPremultiplied([0x80402000, 0n])], [128, 64, 0, 128, 0, 0, 0, 0]);
});

test('mail addresses: near misses of common services, and real ones left alone', () => {
  assert.equal(mailHint('a@gail.com'), 'a@gmail.com');
  assert.equal(mailHint(' a@gamil.com '), 'a@gmail.com');
  assert.equal(mailHint('a@gmail.con'), 'a@gmail.com');
  assert.equal(mailHint('a@yaho.com'), 'a@yahoo.com');
  for (const ok of ['a@gmail.com', 'a@mail.com', 'a@ymail.com', 'a@company.vn', 'a@gm', 'a', '@gamil.com', 'a@outlook.com', 'a@email.com']) assert.equal(mailHint(ok), null, ok);
});

test('someone is told when a window with higher rights in front swallows every move, and when moves arrive again', async () => {
  const told: boolean[] = [];
  let [front, stuck, someone] = [false, false, false];
  let at = { x: 0, y: 0 };
  const backend = {
    move(x: number, y: number) { if (!stuck) at = { x, y }; },
    cursor: () => (someone ? { x: at.x + 50, y: at.y } : at),
    refuses: (p: unknown) => p === null && front,
  } as unknown as Backend;
  const i = new Injector(backend, (r) => told.push(r));
  i.setRect({ x: 0, y: 0, width: 1001, height: 1001 });
  let n = 0;
  const go = async (ms = 1300) => { for (const end = performance.now() + ms; performance.now() < end; await new Promise((r) => setTimeout(r, 20))) i.apply({ t: 'm', n: ++n, x: (n % 100) / 100, y: 0.5 }); };
  await go();
  someone = true;
  await go(900);
  someone = false;
  assert.deepEqual(told, [], 'a hand on the mouse over there is no reason');
  front = true;
  await go(900);
  assert.deepEqual(told, [], 'nor is such a window while moves arrive');
  stuck = true;
  await go();
  assert.deepEqual(told, [true]);
  stuck = front = false;
  await go(900);
  assert.deepEqual(told, [true, false]);
});
