/** Keys that a touch screen offers for the remote computer, and the way from characters to physical keys. */
export type Mod = 'ctrl' | 'alt' | 'shift' | 'meta';
export const MOD_CODE: Record<Mod, string> = { ctrl: 'ControlLeft', alt: 'AltLeft', shift: 'ShiftLeft', meta: 'MetaLeft' };
/** Same order as on each system's physical keyboard. */
export const modOrder = (mac: boolean): Mod[] => (mac ? ['ctrl', 'alt', 'meta', 'shift'] : ['ctrl', 'meta', 'alt', 'shift']);

export const modLabel = (m: Mod, mac: boolean): string =>
  mac ? { ctrl: '⌃ Control', alt: '⌥ Option', shift: '⇧ Shift', meta: '⌘ Command' }[m] : { ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', meta: 'Win' }[m];

/** `hint` names the keys. */
export interface Shortcut { label: string; hint: string; codes: string[] }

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
