import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KEYS } from '@lremote/protocol';
import { shortcuts, systemFirst } from '../src/lib/shortcuts.ts';

test('the shortcuts match each system', () => {
  for (const s of [...shortcuts(true), ...shortcuts(false)]) for (const c of s.codes) assert.ok(Object.hasOwn(KEYS, c), c);
  const codes = (mac: boolean) => systemFirst(mac).map((s) => s.codes.join('+'));
  const win = codes(false);
  for (const c of ['MetaLeft', 'AltLeft+Tab', 'MetaLeft+KeyD', 'MetaLeft+KeyE', 'MetaLeft+ShiftLeft+KeyS', 'ControlLeft+ShiftLeft+Escape', 'ControlLeft+KeyC']) assert.ok(win.includes(c), c);
  for (const c of ['MetaLeft+Space', 'MetaLeft+Tab', 'ControlLeft+ArrowUp', 'MetaLeft+KeyQ', 'MetaLeft+ShiftLeft+Digit4', 'MetaLeft+AltLeft+Escape', 'MetaLeft+KeyC']) assert.ok(codes(true).includes(c), c);
  assert.ok(systemFirst(false).every((s) => !/[()]/.test(s.label)));
  assert.equal(win.length, shortcuts(false).length);
});
