import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MOD_CODE } from '@lremote/core/touch';
import { KEYS } from '@lremote/protocol';
import { compact, full, withFn, type Key, type Page } from '../src/keyboard/layouts.ts';
import { Presses } from '../src/keyboard/presses.ts';
import { shortcuts } from '../src/touch/shortcuts.ts';

const board = () => {
  const log: string[] = [];
  const held = new Set<string>();
  const p = new Presses((code, down) => {
    log.push(`${down ? '+' : '-'}${code}`);
    if (down) held.add(code);
    else assert.ok(held.delete(code), `${code} released but never pressed`);
  });
  return { p, held, take: () => log.splice(0).join(' ') };
};

test('a key goes down with the finger and up when it leaves', () => {
  const { p, take } = board();
  p.press(1, { code: 'KeyA' });
  assert.equal(take(), '+KeyA');
  p.release(1);
  assert.equal(take(), '-KeyA');
});

test('Command, then Q; the next key is plain again', () => {
  const { p, take } = board();
  p.tapMod('meta');
  assert.equal(take(), '', 'nothing is sent before the key, or Windows would open Start');
  p.tap({ code: 'KeyQ' });
  assert.equal(take(), '+MetaLeft +KeyQ -KeyQ -MetaLeft');
  p.tap({ code: 'KeyW' });
  assert.equal(take(), '+KeyW -KeyW');
});

test('several modifiers add up', () => {
  const { p, take } = board();
  p.tapMod('ctrl');
  p.tapMod('shift');
  p.tap({ code: 'Escape' });
  assert.equal(take(), '+ControlLeft +ShiftLeft +Escape -Escape -ShiftLeft -ControlLeft');
});

test('a second slow tap takes a modifier back', () => {
  const { p, take } = board();
  p.holdMod(1, 'ctrl');
  p.release(1, 0);
  p.holdMod(1, 'ctrl');
  p.release(1, 900);
  p.tap({ code: 'KeyC' });
  assert.equal(take(), '+KeyC -KeyC');
});

test('a double tap keeps Alt down, so Tab walks through the windows', () => {
  const { p, take, held } = board();
  p.holdMod(1, 'alt');
  p.release(1, 0);
  p.holdMod(1, 'alt');
  p.release(1, 200);
  p.tap({ code: 'Tab' });
  p.tap({ code: 'Tab' });
  assert.equal(take(), '+AltLeft +Tab -Tab +Tab -Tab');
  p.tapMod('alt');
  assert.equal(take(), '-AltLeft');
  assert.equal(held.size, 0);
});

test('a modifier held under another finger is a chord and leaves no latch', () => {
  const { p, take } = board();
  p.holdMod(1, 'meta');
  p.press(2, { code: 'KeyC' });
  p.release(2);
  p.press(2, { code: 'KeyV' });
  p.release(2);
  p.release(1);
  assert.equal(take(), '+MetaLeft +KeyC -KeyC +KeyV -KeyV -MetaLeft');
  assert.equal(p.latched.size, 0);
});

test('overlapping thumbs: both keys arrive in order, and Shift stays with its own key', () => {
  const { p, take } = board();
  p.press(1, { code: 'KeyO' });
  p.press(2, { code: 'KeyK' });
  p.release(1);
  p.release(2);
  assert.equal(take(), '+KeyO +KeyK -KeyO -KeyK');
  p.tapMod('shift');
  p.press(1, { code: 'KeyT' });
  p.press(2, { code: 'KeyH' });
  p.release(1);
  p.release(2);
  assert.equal(take(), '+ShiftLeft +KeyT -KeyT -ShiftLeft +KeyH -KeyH');
});

test('the same key hit by both thumbs is typed twice', () => {
  const { p, take } = board();
  p.press(1, { code: 'KeyE' });
  p.press(2, { code: 'KeyE' });
  p.release(1);
  p.release(2);
  assert.equal(take(), '+KeyE -KeyE +KeyE -KeyE');
});

test('characters bring their own Shift, also with Ctrl', () => {
  const { p, take } = board();
  p.tap({ code: 'Digit2', shift: true });
  assert.equal(take(), '+ShiftLeft +Digit2 -Digit2 -ShiftLeft');
  p.tapMod('ctrl');
  p.tap({ code: 'Equal', shift: true });
  assert.equal(take(), '+ControlLeft +ShiftLeft +Equal -Equal -ShiftLeft -ControlLeft');
});

test('Caps Lock: capitals only, Shift turns it around, shortcuts ignore it', () => {
  const { p, take } = board();
  p.toggleCaps();
  p.tap({ code: 'KeyA' });
  p.tap({ code: 'Digit1' });
  assert.equal(take(), '+ShiftLeft +KeyA -KeyA -ShiftLeft +Digit1 -Digit1');
  p.tapMod('shift');
  p.tap({ code: 'KeyA' });
  assert.equal(take(), '+KeyA -KeyA');
  p.tapMod('ctrl');
  p.tap({ code: 'KeyS' });
  assert.equal(take(), '+ControlLeft +KeyS -KeyS -ControlLeft');
});

test('holding delete repeats until the finger leaves; letters do not repeat', async () => {
  const { p, take } = board();
  p.press(1, { code: 'Backspace' });
  await new Promise((r) => setTimeout(r, 700));
  p.release(1);
  const n = take().split(' ').filter((x) => x === '+Backspace').length;
  assert.ok(n >= 4 && n <= 9, `${n} times`);
  p.press(1, { code: 'KeyA' });
  await new Promise((r) => setTimeout(r, 600));
  p.release(1);
  assert.equal(take(), '+KeyA -KeyA');
});

test('another key stops the repeat', async () => {
  const { p, take } = board();
  p.press(1, { code: 'Backspace' });
  p.press(2, { code: 'KeyA' });
  await new Promise((r) => setTimeout(r, 600));
  p.reset();
  assert.equal(take(), '+Backspace +KeyA -KeyA -Backspace');
});

test('reset lets go of everything, and late finger events do nothing', () => {
  const { p, take, held } = board();
  p.holdMod(9, 'alt');
  p.release(9, 0);
  p.holdMod(9, 'alt');
  p.release(9, 100);
  p.holdMod(3, 'ctrl');
  p.press(4, { code: 'ArrowUp' });
  p.reset();
  assert.equal(held.size, 0);
  take();
  p.release(3);
  p.release(4);
  assert.equal(take(), '');
  assert.equal(p.latched.size, 0);
});

test('a click on the picture takes the waiting and the held modifiers', () => {
  const { p, take } = board();
  p.tapMod('ctrl');
  assert.deepEqual(p.forClick(), ['ControlLeft']);
  p.dropOnce();
  p.holdMod(1, 'meta');
  assert.deepEqual(p.forClick(), ['MetaLeft']);
  p.release(1);
  assert.equal(p.latched.size, 0, 'the click used it up');
  assert.equal(take(), '');
});

const pages: Page[] = ['main', 'symbols', 'symbols2', 'more'];
const flat = (rows: Key[][]) => rows.flat();
const reach = (keys: Key[]) => new Set(keys.flatMap((k) => (k.code ? [k.code] : k.mod ? [MOD_CODE[k.mod]] : [])));

for (const mac of [false, true]) {
  const name = mac ? 'Mac' : 'Windows';
  const small = pages.flatMap((p) => flat(compact(p, mac)));
  const big = [...flat(full(mac)), ...(mac ? flat(full(mac)).map(withFn) : [])];
  test(`${name}: every key exists over there, and all of them can be reached on both sizes`, () => {
    const letters = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((c) => `Key${c}`);
    const wanted = [...letters, ...Array.from({ length: 10 }, (_, i) => `Digit${i}`), ...Array.from({ length: 12 }, (_, i) => `F${i + 1}`),
      'Escape', 'Tab', 'Enter', 'Space', 'Backspace', 'Delete', 'Home', 'End', 'PageUp', 'PageDown', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown',
      'Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Backslash', 'Semicolon', 'Quote', 'Backquote', 'Comma', 'Period', 'Slash',
      'ControlLeft', 'AltLeft', 'ShiftLeft', 'MetaLeft', ...(mac ? [] : ['Insert', 'PrintScreen', 'ContextMenu'])];
    for (const keys of [small, big]) {
      const have = reach(keys);
      assert.deepEqual(wanted.filter((c) => !have.has(c)), []);
      for (const c of have) assert.ok(Object.hasOwn(KEYS, c), c);
    }
    for (const s of shortcuts(mac)) for (const c of s.codes) assert.ok(Object.hasOwn(KEYS, c), `${s.label}: ${c}`);
  });
  test(`${name}: all characters of a US keyboard are on the phone pages, and rows are equally wide`, () => {
    const caps = new Set(small.filter((k) => k.char).map((k) => k.cap));
    assert.deepEqual([...'0123456789`~!@#$%^&*()-_=+[]{}\\|;:\'",.<>/?'].filter((c) => !caps.has(c)), []);
    const sums = (rows: Key[][]) => rows.map((r) => Math.round(r.reduce((n, k) => n + k.u, 0) * 100) / 100);
    assert.equal(new Set(sums(full(mac))).size, 1, `${sums(full(mac))}`);
    for (const p of pages) assert.equal(compact(p, mac).length, 5, 'pages of equal height, so the picture does not jump');
  });
  test(`${name}: only this system's keys`, () => {
    const says = [...small, ...big].map((k) => `${k.cap} ${k.sub ?? ''}`).join(' ');
    for (const w of mac ? ['Win', 'Ctrl', 'PrtSc', 'Ins'] : ['command', 'option', '⌘']) assert.ok(!says.includes(w), w);
  });
}
