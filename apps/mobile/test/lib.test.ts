import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Gestures, type Clock, type Mode } from '../src/lib/gestures.ts';
import { charToKey, extraKeys, MOD_CODE, modOrder, shortcuts, systemFirst } from '../src/lib/keys.ts';
import { PAD, TypeBuffer, type Typed } from '../src/lib/typing.ts';
import { arrowHeight, View } from '../src/lib/view.ts';

// --- Typing ---
const show = (t: Typed[]) => t.map((x) => ('text' in x ? x.text : x.key === 'Backspace' ? '⌫'.repeat(x.times) : '⏎')).join('');
/** Applies the keys to a line of text, as the remote computer would. */
function host() {
  let s = '';
  return { apply: (t: Typed[]) => t.forEach((x) => {
    if ('text' in x) s += x.text;
    else if (x.key === 'Enter') s += '\n';
    else for (let i = 0; i < x.times; i++) s = Array.from(s).slice(0, -1).join('');
  }), get text() { return s; } };
}

test('Telex rewrites mid-word still give correct accented text on the remote', () => {
  const b = new TypeBuffer();
  const h = host();
  for (const v of ['t', 'ti', 'tie', 'tiê', 'tiên', 'tiêng', 'tiếng', 'tiếng ', 'tiếng V', 'tiếng Vi', 'tiếng Vie', 'tiếng Viê', 'tiếng Viêt', 'tiếng Việt']) h.apply(b.input(PAD + v));
  assert.equal(h.text, 'tiếng Việt');
});
test('decomposed (NFD) characters are recomposed', () => {
  const b = new TypeBuffer();
  assert.equal(show(b.input(PAD + 'ế'.normalize('NFD'))), 'ế');
  assert.equal(show(b.input(PAD)), '⌫');
});
test('deleting in an empty field still sends exactly one backspace', () => {
  const b = new TypeBuffer();
  const one = PAD.slice(1);
  assert.equal(show(b.input(one)), '⌫');
  assert.ok(b.shouldReset(one));
  b.reset();
  assert.equal(show(b.input('')), '⌫');
});
test('word deletion, suggestions, line breaks and emoji', () => {
  const b = new TypeBuffer();
  assert.equal(show(b.input(PAD + 'chao')), 'chao');
  assert.equal(show(b.input(PAD + 'chào bạn ')), '⌫⌫ào bạn ');
  assert.equal(show(b.input(PAD + 'chào ')), '⌫⌫⌫⌫');
  assert.equal(show(b.input(PAD + 'chào 👨‍👩‍👧')), '👨‍👩‍👧');
  assert.equal(show(b.input(PAD + 'chào ')), '⌫');
  assert.equal(show(b.input(PAD + 'chào \n')), '⏎');
  assert.ok(b.shouldReset(PAD + 'chào \n'));
});

// --- Gestures ---
function rig(mode: Mode) {
  const log: string[] = [];
  let t = 1000;
  let timers: { at: number; fn: () => void }[] = [];
  const clock: Clock = {
    now: () => t,
    after: (ms, fn) => { const x = { at: t + ms, fn }; timers.push(x); return x; },
    cancel: (id) => { timers = timers.filter((x) => x !== id); },
  };
  const wait = (ms: number) => {
    const end = t + ms;
    for (;;) {
      const next = timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      timers = timers.filter((x) => x !== next);
      t = next.at;
      next.fn();
    }
    t = end;
  };
  const r = Math.round;
  const g = new Gestures({
    mode: () => mode,
    moveBy: (x, y) => log.push(`by ${r(x)},${r(y)}`), moveTo: (x, y) => log.push(`to ${r(x)},${r(y)}`),
    press: (b) => log.push(`+${b}`), release: (b) => log.push(`-${b}`),
    scroll: (x, y) => log.push(`scroll ${r(x)},${r(y)}`), zoom: (_x, _y, f) => log.push(f > 1 ? 'in' : 'out'),
    pan: (x, y) => log.push(`pan ${r(x)},${r(y)}`), held: () => log.push('buzz'),
  }, clock);
  return { g, wait, log, take: () => log.splice(0).join(' ') };
}
const tap = (x: ReturnType<typeof rig>, px: number, py: number, id = 1) => { x.g.down(id, px, py); x.wait(60); x.g.up(id); };

test('pointer mode: tap clicks at the cursor, two taps double-click', () => {
  const x = rig('pointer');
  tap(x, 50, 50);
  assert.equal(x.take(), '+0 -0');
  x.wait(120);
  tap(x, 52, 51);
  assert.equal(x.take(), '+0 -0');
});
test('pointer mode: a swipe only moves the cursor', () => {
  const x = rig('pointer');
  x.g.down(1, 50, 50); x.wait(100); x.g.move(1, 70, 50); x.wait(100); x.g.move(1, 80, 50); x.g.up(1);
  assert.equal(x.take(), 'by 20,0 by 10,0');
});
test('a quick tap with a rolling fingertip still clicks; the same drift done slowly moves', () => {
  for (const mode of ['pointer', 'touch'] as const) {
    const x = rig(mode);
    x.g.down(1, 50, 50); x.wait(60); x.g.move(1, 61, 50); x.wait(20); x.g.up(1);
    assert.equal(x.take(), mode === 'pointer' ? '+0 -0' : 'to 61,50 +0 -0');
  }
  const slow = rig('pointer');
  slow.g.down(1, 50, 50); slow.wait(200); slow.g.move(1, 61, 50); slow.g.up(1);
  assert.equal(slow.take(), 'by 11,0');
  const far = rig('pointer');
  far.g.down(1, 50, 50); far.wait(60); far.g.move(1, 63, 50); far.g.up(1);
  assert.equal(far.take(), 'by 13,0');
});
test('pointer mode: hold and swipe, or tap then swipe, drags', () => {
  const x = rig('pointer');
  x.g.down(1, 50, 50); x.wait(500); x.g.move(1, 60, 50); x.g.up(1);
  assert.match(x.take(), /^buzz \+0 by \d+,0 -0$/);
  x.wait(1000);
  tap(x, 50, 50); x.wait(100); x.g.down(1, 50, 50); x.wait(100); x.g.move(1, 80, 50); x.g.up(1);
  assert.match(x.take(), /^\+0 -0 \+0 by \d+,0 -0$/);
});
test('two fingers: tap right-clicks, swipe scrolls, pinch zooms; three fingers pan', () => {
  const x = rig('pointer');
  x.g.down(1, 50, 50); x.wait(20); x.g.down(2, 100, 50); x.wait(60); x.g.up(1); x.g.up(2);
  assert.equal(x.take(), '+2 -2');
  x.g.down(1, 50, 50); x.g.down(2, 100, 50);
  for (let y = 60; y <= 120; y += 10) { x.wait(16); x.g.move(1, 50, y); x.g.move(2, 100, y); }
  x.wait(200); x.g.up(1); x.g.up(2);
  assert.match(x.take(), /^(scroll 0,\d+ ?)+$/);
  x.g.down(1, 90, 50); x.g.down(2, 110, 50);
  for (let d = 10; d <= 60; d += 10) { x.wait(16); x.g.move(1, 90 - d, 50); x.g.move(2, 110 + d, 50); }
  x.g.up(1); x.g.up(2);
  const z = x.take();
  assert.ok(z.includes('in') && !z.includes('out') && !z.includes('scroll') && !z.includes('+'), z);
  x.g.down(1, 50, 50); x.g.down(2, 100, 50); x.g.down(3, 150, 50);
  for (let y = 60; y <= 90; y += 10) for (const [id, px] of [[1, 50], [2, 100], [3, 150]] as const) x.g.move(id, px, y);
  x.g.up(1); x.g.up(2); x.g.up(3);
  assert.match(x.take(), /^(pan 0,\d+ ?)+$/);
});
test('scrolling has inertia and stops on touch', () => {
  const x = rig('pointer');
  x.g.down(1, 50, 50); x.g.down(2, 100, 50);
  for (let y = 60; y <= 200; y += 10) { x.wait(8); x.g.move(1, 50, y); x.g.move(2, 100, y); }
  x.g.up(1); x.g.up(2);
  x.take(); x.wait(100);
  assert.match(x.take(), /scroll/);
  x.g.down(1, 0, 0); x.wait(100);
  assert.equal(x.take(), '');
});
test('touch mode: tap clicks in place, double click does not drift, hold right-clicks, swipe drags', () => {
  const x = rig('touch');
  tap(x, 50, 60); x.wait(100); tap(x, 58, 66);
  assert.equal(x.take(), 'to 50,60 +0 -0 to 50,60 +0 -0');
  x.wait(1000);
  x.g.down(1, 20, 20); x.wait(600); x.g.up(1);
  assert.equal(x.take(), 'buzz to 20,20 +2 -2');
  x.g.down(1, 20, 20); x.wait(100); x.g.move(1, 60, 20); x.g.move(1, 80, 30); x.g.up(1);
  assert.equal(x.take(), 'to 20,20 +0 to 60,20 to 80,30 -0');
});
test('never leaves a button pressed', () => {
  for (const mode of ['pointer', 'touch'] as const) {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
    const x = rig(mode);
    for (let i = 0; i < 20_000; i++) {
      const id = 1 + rnd(3);
      const k = rnd(20);
      if (k < 5) x.g.down(id, rnd(300), rnd(300));
      else if (k < 12) x.g.move(id, rnd(300), rnd(300));
      else if (k < 18) x.g.up(id);
      else if (k === 18) x.wait(rnd(600));
      else if (rnd(40) === 0) x.g.cancel();
      else x.wait(rnd(40));
    }
    x.g.cancel();
    const held = [0, 0, 0];
    for (const e of x.log) {
      if (e[0] === '+') assert.equal(++held[Number(e[1])]!, 1, 'pressed twice in a row');
      if (e[0] === '-') assert.equal(--held[Number(e[1])]!, 0, 'released without a press');
    }
    assert.deepEqual(held, [0, 0, 0]);
  }
});

// --- View ---
test('the pointer is about 2% of the picture height, from 14 to 20 px', () => {
  assert.deepEqual([200, 700, 850, 2000].map(arrowHeight), [14, 14, 17, 20]);
});
test('zooms around the fingers, leaves no gap at the edges, survives a resolution change', () => {
  const v = new View();
  v.resize(390, 700);
  v.setVideo(1920, 1080);
  assert.ok(Math.abs(v.scale - 390 / 1920) < 1e-9);
  const before = v.toVideo(100, 350);
  v.zoomAt(100, 350, 4);
  const after = v.toVideo(100, 350);
  assert.ok(Math.abs(before.x - after.x) < 1e-6 && Math.abs(before.y - after.y) < 0.05);
  v.pan(1e6, 1e6);
  assert.equal(v.x, 0);
  v.reveal(1, 1);
  const p = v.toBox(1, 1);
  assert.ok(p.x <= 390.001);
  const mid = v.toVideo(195, 350);
  v.setVideo(1280, 720);
  assert.ok(Math.abs(v.toVideo(195, 350).x - mid.x) < 1e-6);
  v.setVideo(1080, 1920);
  assert.ok(v.zoom < 1.001);
});
test('keeps the text size when the keyboard opens and refits on rotation', () => {
  const v = new View();
  v.resize(844, 390);
  v.setVideo(1920, 1080);
  const s = v.scale;
  v.resize(844, 150, true);
  assert.equal(v.scale, s);
  v.reveal(0.5, 0.9);
  assert.ok(v.toBox(0.5, 0.9).y <= 150);
  const w = new View();
  w.resize(844, 390);
  w.setVideo(1920, 1080);
  w.resize(390, 844);
  assert.ok(Math.abs(w.scale - 390 / 1920) < 1e-9);
});

// --- Keys ---
test('every shortcut key exists in the protocol', async () => {
  const { KEYS } = await import('@lremote/protocol');
  const codes = [...shortcuts(true), ...shortcuts(false)].flatMap((s) => s.codes).concat([true, false].flatMap((m) => extraKeys(m).map((k) => k.code)), Object.values(MOD_CODE));
  for (const ch of 'aZđỆ09-=[]\\;\'`,./_+{}|:"~<>?!@#$%^&*() ') codes.push(charToKey(ch)!.code);
  for (const c of codes) assert.ok(Object.hasOwn(KEYS, c), c);
});

test('the key row matches each OS', () => {
  assert.deepEqual(modOrder(false), ['ctrl', 'meta', 'alt', 'shift']);
  assert.deepEqual(modOrder(true), ['ctrl', 'alt', 'meta', 'shift']);
  const codes = (mac: boolean) => systemFirst(mac).map((s) => s.codes.join('+'));
  const win = codes(false);
  for (const c of ['MetaLeft', 'AltLeft+Tab', 'MetaLeft+KeyD', 'MetaLeft+KeyE', 'MetaLeft+ShiftLeft+KeyS', 'ControlLeft+ShiftLeft+Escape', 'ControlLeft+KeyC']) assert.ok(win.includes(c), c);
  for (const c of ['MetaLeft+Space', 'MetaLeft+Tab', 'ControlLeft+ArrowUp', 'MetaLeft+KeyQ', 'MetaLeft+ShiftLeft+Digit4', 'MetaLeft+AltLeft+Escape', 'MetaLeft+KeyC']) assert.ok(codes(true).includes(c), c);
  assert.ok(systemFirst(false).every((s) => !/[()]/.test(s.label)));
  assert.equal(win.length, shortcuts(false).length);
});
