// Web variant of apps/mobile/src/lib/keys.ts. Both should move into @lremote/core.
/** Shortcuts for the host's operating system, and mapping from characters to physical keys. */
export type Mod = 'ctrl' | 'alt' | 'shift' | 'meta';
export const MOD_CODE: Record<Mod, string> = { ctrl: 'ControlLeft', alt: 'AltLeft', shift: 'ShiftLeft', meta: 'MetaLeft' };
/** Same order as on each system's physical keyboard. */
export const modOrder = (mac: boolean): Mod[] => (mac ? ['ctrl', 'alt', 'meta', 'shift'] : ['ctrl', 'meta', 'alt', 'shift']);

export const modLabel = (m: Mod, mac: boolean): string =>
  mac ? { ctrl: '⌃ Control', alt: '⌥ Option', shift: '⇧ Shift', meta: '⌘ Command' }[m] : { ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', meta: 'Win' }[m];

export interface Shortcut { label: string; hint: string; codes: string[] }
const C = 'ControlLeft', A = 'AltLeft', S = 'ShiftLeft', M = 'MetaLeft';

const WINDOWS: Shortcut[] = [
  { label: 'Chép', hint: 'Ctrl C', codes: [C, 'KeyC'] },
  { label: 'Dán', hint: 'Ctrl V', codes: [C, 'KeyV'] },
  { label: 'Cắt', hint: 'Ctrl X', codes: [C, 'KeyX'] },
  { label: 'Hoàn tác', hint: 'Ctrl Z', codes: [C, 'KeyZ'] },
  { label: 'Làm lại', hint: 'Ctrl Y', codes: [C, 'KeyY'] },
  { label: 'Chọn hết', hint: 'Ctrl A', codes: [C, 'KeyA'] },
  { label: 'Lưu', hint: 'Ctrl S', codes: [C, 'KeyS'] },
  { label: 'Đổi cửa sổ', hint: 'Alt Tab', codes: [A, 'Tab'] },
  { label: 'Menu Start', hint: 'Win', codes: [M] },
  { label: 'Ra màn hình nền', hint: 'Win D', codes: [M, 'KeyD'] },
  { label: 'Mở thư mục', hint: 'Win E', codes: [M, 'KeyE'] },
  { label: 'Chụp một vùng', hint: 'Win Shift S', codes: [M, S, 'KeyS'] },
  { label: 'Đổi bộ gõ', hint: 'Win Space', codes: [M, 'Space'] },
  { label: 'Quản lý tác vụ', hint: 'Ctrl Shift Esc', codes: [C, S, 'Escape'] },
  { label: 'Đóng cửa sổ', hint: 'Alt F4', codes: [A, 'F4'] },
];
const MAC: Shortcut[] = [
  { label: 'Chép', hint: '⌘ C', codes: [M, 'KeyC'] },
  { label: 'Dán', hint: '⌘ V', codes: [M, 'KeyV'] },
  { label: 'Cắt', hint: '⌘ X', codes: [M, 'KeyX'] },
  { label: 'Hoàn tác', hint: '⌘ Z', codes: [M, 'KeyZ'] },
  { label: 'Làm lại', hint: '⇧ ⌘ Z', codes: [S, M, 'KeyZ'] },
  { label: 'Chọn hết', hint: '⌘ A', codes: [M, 'KeyA'] },
  { label: 'Lưu', hint: '⌘ S', codes: [M, 'KeyS'] },
  { label: 'Đổi app', hint: '⌘ Tab', codes: [M, 'Tab'] },
  { label: 'Spotlight', hint: '⌘ Space', codes: [M, 'Space'] },
  { label: 'Mission Control', hint: '⌃ ↑', codes: [C, 'ArrowUp'] },
  { label: 'Chụp một vùng', hint: '⇧ ⌘ 4', codes: [S, M, 'Digit4'] },
  { label: 'Đổi bộ gõ', hint: '⌃ Space', codes: [C, 'Space'] },
  { label: 'Buộc thoát', hint: '⌥ ⌘ Esc', codes: [A, M, 'Escape'] },
  { label: 'Đóng cửa sổ', hint: '⌘ W', codes: [M, 'KeyW'] },
  { label: 'Thoát app', hint: '⌘ Q', codes: [M, 'KeyQ'] },
];
export const shortcuts = (mac: boolean) => (mac ? MAC : WINDOWS);
/** System shortcuts come first in the key row while typing, followed by copy, paste and the rest. */
export const systemFirst = (mac: boolean): Shortcut[] => {
  const all = shortcuts(mac);
  return [...all.slice(7), ...all.slice(0, 7)];
};

export interface SingleKey { label: string; code: string; name?: string }
/** Keys needed most while typing. They follow the modifiers at the start of the key row. */
export const mainKeys: SingleKey[] = [
  { label: 'Esc', code: 'Escape' }, { label: 'Tab', code: 'Tab' },
  { label: '←', code: 'ArrowLeft', name: 'Mũi tên trái' }, { label: '↑', code: 'ArrowUp', name: 'Mũi tên lên' },
  { label: '↓', code: 'ArrowDown', name: 'Mũi tên xuống' }, { label: '→', code: 'ArrowRight', name: 'Mũi tên phải' },
];
/** Rarely used keys, at the end of the key row, after the shortcuts. */
export const moreKeys = (mac: boolean): SingleKey[] => [
  mac ? { label: '⌦', code: 'Delete', name: 'Xoá tới' } : { label: 'Del', code: 'Delete' }, { label: 'Home', code: 'Home' }, { label: 'End', code: 'End' },
  { label: 'PgUp', code: 'PageUp' }, { label: 'PgDn', code: 'PageDown' },
  ...Array.from({ length: 12 }, (_, i) => ({ label: `F${i + 1}`, code: `F${i + 1}` })),
];

const PLAIN: Record<string, string> = {
  ' ': 'Space', '-': 'Minus', '=': 'Equal', '[': 'BracketLeft', ']': 'BracketRight', '\\': 'Backslash', ';': 'Semicolon',
  "'": 'Quote', '’': 'Quote', '`': 'Backquote', ',': 'Comma', '.': 'Period', '/': 'Slash',
};
const SHIFTED: Record<string, string> = {
  _: 'Minus', '+': 'Equal', '{': 'BracketLeft', '}': 'BracketRight', '|': 'Backslash', ':': 'Semicolon', '"': 'Quote', '~': 'Backquote',
  '<': 'Comma', '>': 'Period', '?': 'Slash', '!': 'Digit1', '@': 'Digit2', '#': 'Digit3', $: 'Digit4', '%': 'Digit5', '^': 'Digit6',
  '&': 'Digit7', '*': 'Digit8', '(': 'Digit9', ')': 'Digit0',
};
/** Character typed while Ctrl, Alt... is latched -> key. Capitals do not add Shift, because on-screen keyboards often auto-capitalise. */
export function charToKey(ch: string): { code: string; shift: boolean } | null {
  const base = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/, 'd').toUpperCase();
  if (/^[A-Z]$/.test(base)) return { code: `Key${base}`, shift: false };
  if (/^[0-9]$/.test(ch)) return { code: `Digit${ch}`, shift: false };
  if (Object.hasOwn(PLAIN, ch)) return { code: PLAIN[ch]!, shift: false };
  if (Object.hasOwn(SHIFTED, ch)) return { code: SHIFTED[ch]!, shift: true };
  return null;
}
