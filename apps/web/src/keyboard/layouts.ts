import { charToKey } from '../touch/keys.ts';
import type { Mod } from './presses.ts';

/**
 * The keys drawn on screen, one set for Windows and one for Mac. `u` is a width relative to the other keys of the row.
 * Compact pages fit a phone held upright. The full keyboard, for phones on their side and tablets, follows a small
 * Windows laptop and Apple's compact Magic Keyboard.
 */
export type Page = 'main' | 'symbols' | 'symbols2' | 'more' | 'shortcuts';
export type Act = 'caps' | 'fn' | 'hide' | 'phone';
export interface Key {
  u: number;
  cap?: string;
  /** Second legend: the shifted character, or the name under a symbol. */
  sub?: string;
  /** What a screen reader says, when the cap is not enough. */
  say?: string;
  code?: string;
  shift?: boolean;
  mod?: Mod;
  page?: Page;
  act?: Act;
  icon?: 'phone' | 'hide' | 'shortcuts';
  /** Letters and characters look different from control keys. */
  char?: boolean;
}

const gap = (u: number): Key => ({ u });
const key = (cap: string, code: string, say?: string, u = 1): Key => ({ u, cap, code, ...(say ? { say } : {}) });
const letter = (c: string, u = 1): Key => ({ u, cap: c, code: `Key${c}`, char: true });
const letters = (s: string) => Array.from(s, (c) => letter(c));
/** A key for exactly this character, with Shift if a US keyboard needs it. */
const char = (c: string): Key => {
  const k = charToKey(c)!;
  return { u: 1, cap: c, code: k.code, shift: k.shift, char: true };
};
const chars = (s: string) => Array.from(s, char);
/** A key as on a physical keyboard: its character, and the shifted one as a second legend. */
const both = (s: string): Key[] => Array.from({ length: s.length / 2 }, (_, i) => ({ u: 1, cap: s[i * 2]!, sub: s[i * 2 + 1]!, code: charToKey(s[i * 2]!)!.code, char: true }));

const LEFT = key('←', 'ArrowLeft', 'Mũi tên trái');
const RIGHT = key('→', 'ArrowRight', 'Mũi tên phải');
const UP = key('↑', 'ArrowUp', 'Mũi tên lên');
const DOWN = key('↓', 'ArrowDown', 'Mũi tên xuống');
const F = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => key(`F${from + i}`, `F${from + i}`));
const PHONE: Key = { u: 1, icon: 'phone', act: 'phone', say: 'Dùng bàn phím của điện thoại' };
const HIDE: Key = { u: 1, icon: 'hide', act: 'hide', say: 'Cất bàn phím' };
const SHORTCUTS: Key = { u: 1, icon: 'shortcuts', page: 'shortcuts', say: 'Phím tắt' };
const page = (p: Page, cap: string, say: string, u = 1): Key => ({ u, cap, page: p, say });
const mod = (m: Mod, cap: string, sub?: string, u = 1): Key => ({ u, mod: m, cap, ...(sub ? { sub } : {}), say: sub ?? cap });
const wide = (k: Key, u: number): Key => ({ ...k, u });

const compactMods = (mac: boolean): Key[] => (mac
  ? [key('esc', 'Escape'), key('tab', 'Tab'), mod('ctrl', '⌃', 'control'), mod('alt', '⌥', 'option'), mod('meta', '⌘', 'command')]
  : [key('Esc', 'Escape'), key('Tab', 'Tab'), mod('ctrl', 'Ctrl'), mod('meta', 'Win'), mod('alt', 'Alt')]).concat(PHONE, HIDE);
const compactLast = (first: Key): Key[] => [
  wide(first, 1.3), page('more', 'fn', 'Phím chức năng và di chuyển', 1.1), wide(SHORTCUTS, 1.1),
  key('', 'Space', 'Dấu cách', 3.9), { ...char('.'), u: 1 }, key('⏎', 'Enter', 'Enter', 1.6),
];
const ABC = page('main', 'ABC', 'Chữ cái');
const SHIFT = mod('shift', '⇧', undefined, 1.4);
const ERASE = key('⌫', 'Backspace', 'Xoá lùi', 1.4);
const shiftKey: Key = { ...SHIFT, say: 'Shift' };

export function compact(p: Page, mac: boolean): Key[][] {
  const top = compactMods(mac);
  switch (p) {
    case 'symbols':
      return [top, chars('1234567890'), chars('-/:;()$&@"'), [page('symbols2', '#+=', 'Thêm ký hiệu', 1.4), gap(0.1), ...chars(',?!\'`').map((k) => wide(k, 1.4)), gap(0.1), ERASE], compactLast(ABC)];
    case 'symbols2':
      return [top, chars('[]{}#%^*+='), [gap(1), ...chars('_\\|~<>').map((k) => wide(k, 4 / 3)), gap(1)], [page('symbols', '123', 'Số', 1.4), gap(0.1), ...chars(',?!\'`').map((k) => wide(k, 1.4)), gap(0.1), ERASE], compactLast(ABC)];
    case 'more':
      return mac
        ? [top, F(1, 6), F(7, 12),
            [key('↖', 'Home', 'Home'), key('⇞', 'PageUp', 'Lên một trang'), key('⌦', 'Delete', 'Xoá tới', 2), wide(ERASE, 1), UP, key('⏎', 'Enter', 'Enter')],
            [key('↘', 'End', 'End'), key('⇟', 'PageDown', 'Xuống một trang'), wide(ABC, 2), LEFT, DOWN, RIGHT]]
        : [top, F(1, 6), F(7, 12),
            [key('Ins', 'Insert', 'Insert'), key('Home', 'Home'), key('PgUp', 'PageUp', 'Page Up'), key('PrtSc', 'PrintScreen', 'Print Screen'), wide(ERASE, 1), UP, key('☰', 'ContextMenu', 'Trình đơn chuột phải')],
            [key('Del', 'Delete', 'Delete'), key('End', 'End'), key('PgDn', 'PageDown', 'Page Down'), ABC, LEFT, DOWN, RIGHT]];
    default:
      return [top, letters('QWERTYUIOP'), [gap(0.5), ...letters('ASDFGHJKL'), gap(0.5)],
        [shiftKey, gap(0.1), ...letters('ZXCVBNM'), gap(0.1), ERASE], compactLast(page('symbols', '123', 'Số và ký hiệu'))];
  }
}

const NUMBERS = both('`~1!2@3#4$5%6^7&8*9(0)-_=+');
const BRACKETS = both('[{]}');
const HOME_ROW = [...letters('ASDFGHJKL'), ...both(';:\'"')];
const LOW_ROW = [...letters('ZXCVBNM'), ...both(',<.>/?')];
const SPACE = (u: number) => key('', 'Space', 'Dấu cách', u);

export function full(mac: boolean): Key[][] {
  if (!mac) {
    return [
      [key('Esc', 'Escape'), ...F(1, 12), key('PrtSc', 'PrintScreen', 'Print Screen'), key('Ins', 'Insert', 'Insert'), key('Del', 'Delete', 'Delete')],
      [...NUMBERS, key('⌫', 'Backspace', 'Xoá lùi', 2), key('Home', 'Home')],
      [key('Tab', 'Tab', undefined, 1.5), ...letters('QWERTYUIOP'), ...BRACKETS, wide(both('\\|')[0]!, 1.5), key('PgUp', 'PageUp', 'Page Up')],
      [{ u: 1.75, cap: 'Caps', act: 'caps', say: 'Caps Lock' }, ...HOME_ROW, key('Enter', 'Enter', undefined, 2.25), key('PgDn', 'PageDown', 'Page Down')],
      [mod('shift', 'Shift', undefined, 2.25), ...LOW_ROW, mod('shift', 'Shift', undefined, 1.75), UP, key('End', 'End')],
      [mod('ctrl', 'Ctrl', undefined, 1.25), mod('meta', 'Win', undefined, 1.25), mod('alt', 'Alt', undefined, 1.25), SPACE(4.25), mod('alt', 'Alt'),
        key('☰', 'ContextMenu', 'Trình đơn chuột phải'), SHORTCUTS, PHONE, HIDE, LEFT, DOWN, RIGHT],
    ];
  }
  return [
    [key('esc', 'Escape', undefined, 1.5), ...F(1, 12), HIDE],
    [...NUMBERS, key('delete', 'Backspace', 'Xoá lùi', 1.5)],
    [key('tab', 'Tab', undefined, 1.5), ...letters('QWERTYUIOP'), ...BRACKETS, both('\\|')[0]!],
    [{ u: 1.75, cap: 'caps lock', act: 'caps' }, ...HOME_ROW, key('return', 'Enter', undefined, 1.75)],
    // Apple stacks two half-height arrows in one key; those are too low for a fingertip, so the up arrow sits a row higher.
    [mod('shift', 'shift', undefined, 2.5), ...LOW_ROW, UP, mod('shift', 'shift')],
    [{ u: 1, cap: 'fn', act: 'fn', say: 'fn: mũi tên thành Home, End, sang trang; delete thành xoá tới' }, mod('ctrl', '⌃', 'control'), mod('alt', '⌥', 'option'), mod('meta', '⌘', 'command', 1.25),
      SPACE(4), mod('meta', '⌘', 'command', 1.25), SHORTCUTS, PHONE, LEFT, DOWN, RIGHT],
  ];
}

/** What a Mac's fn key turns other keys into. Handled here, because the remote Mac cannot be sent fn itself. */
const FN: Record<string, Partial<Key>> = {
  ArrowLeft: { cap: '↖', code: 'Home', say: 'Home' }, ArrowRight: { cap: '↘', code: 'End', say: 'End' },
  ArrowUp: { cap: '⇞', code: 'PageUp', say: 'Lên một trang' }, ArrowDown: { cap: '⇟', code: 'PageDown', say: 'Xuống một trang' },
  Backspace: { cap: '⌦', code: 'Delete', say: 'Xoá tới' },
};
export const withFn = (k: Key): Key => ({ ...k, ...(k.code ? FN[k.code] : undefined) });
