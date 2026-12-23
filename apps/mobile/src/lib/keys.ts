/** Shortcuts for the remote computer's OS, and mapping from characters to physical keys. */
import { SHORTCUTS } from '@noidesk/core';

export type Mod = 'ctrl' | 'alt' | 'shift' | 'meta';
export const MOD_CODE: Record<Mod, string> = { ctrl: 'ControlLeft', alt: 'AltLeft', shift: 'ShiftLeft', meta: 'MetaLeft' };
/** Same order as on a real keyboard for each OS. */
export const modOrder = (mac: boolean): Mod[] => (mac ? ['ctrl', 'alt', 'meta', 'shift'] : ['ctrl', 'meta', 'alt', 'shift']);

export const modLabel = (m: Mod, mac: boolean): string =>
  mac ? { ctrl: '⌃ Control', alt: '⌥ Option', shift: '⇧ Shift', meta: '⌘ Command' }[m] : { ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', meta: 'Win' }[m];

export interface Shortcut { label: string; hint: string; codes: string[] }
const C = 'ControlLeft', S = 'ShiftLeft', M = 'MetaLeft';

const EDITING: Record<'mac' | 'windows', Shortcut[]> = {
  windows: [
    { label: 'Chép', hint: 'Ctrl + C', codes: [C, 'KeyC'] },
    { label: 'Dán', hint: 'Ctrl + V', codes: [C, 'KeyV'] },
    { label: 'Cắt', hint: 'Ctrl + X', codes: [C, 'KeyX'] },
    { label: 'Hoàn tác', hint: 'Ctrl + Z', codes: [C, 'KeyZ'] },
    { label: 'Làm lại', hint: 'Ctrl + Y', codes: [C, 'KeyY'] },
    { label: 'Chọn hết', hint: 'Ctrl + A', codes: [C, 'KeyA'] },
    { label: 'Lưu', hint: 'Ctrl + S', codes: [C, 'KeyS'] },
  ],
  mac: [
    { label: 'Chép', hint: '⌘ C', codes: [M, 'KeyC'] },
    { label: 'Dán', hint: '⌘ V', codes: [M, 'KeyV'] },
    { label: 'Cắt', hint: '⌘ X', codes: [M, 'KeyX'] },
    { label: 'Hoàn tác', hint: '⌘ Z', codes: [M, 'KeyZ'] },
    { label: 'Làm lại', hint: '⇧ ⌘ Z', codes: [S, M, 'KeyZ'] },
    { label: 'Chọn hết', hint: '⌘ A', codes: [M, 'KeyA'] },
    { label: 'Lưu', hint: '⌘ S', codes: [M, 'KeyS'] },
    { label: 'Đóng cửa sổ', hint: '⌘ W', codes: [M, 'KeyW'] },
  ],
};
const os = (mac: boolean) => (mac ? 'mac' : 'windows');

/** The shared list from the core, with "Name (keys)" split in two. Esc already has its own key in the row. */
const systemShortcuts = (mac: boolean): Shortcut[] =>
  SHORTCUTS[os(mac)].filter((s) => s.codes.join() !== 'Escape').map(({ label, codes }) => {
    const m = /^(.*?) \((.*)\)$/.exec(label);
    return { label: m?.[1] ?? label, hint: m?.[2] ?? '', codes };
  });
export const shortcuts = (mac: boolean): Shortcut[] => [...EDITING[os(mac)], ...systemShortcuts(mac)];
/** OS-specific combinations come first in the key row while typing; copy, paste and the rest follow. */
export const systemFirst = (mac: boolean): Shortcut[] => [...systemShortcuts(mac), ...EDITING[os(mac)]];

export const extraKeys = (mac: boolean): { label: string; code: string; name?: string }[] => [
  { label: 'Esc', code: 'Escape' }, { label: 'Tab', code: 'Tab' },
  { label: '←', code: 'ArrowLeft', name: 'Mũi tên trái' }, { label: '↑', code: 'ArrowUp', name: 'Mũi tên lên' },
  { label: '↓', code: 'ArrowDown', name: 'Mũi tên xuống' }, { label: '→', code: 'ArrowRight', name: 'Mũi tên phải' },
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
/** Character typed while Ctrl, Alt... is active -> key. Capitals do not imply Shift, because on-screen keyboards capitalise sentences. */
export function charToKey(ch: string): { code: string; shift: boolean } | null {
  const base = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/, 'd').toUpperCase();
  if (/^[A-Z]$/.test(base)) return { code: `Key${base}`, shift: false };
  if (/^[0-9]$/.test(ch)) return { code: `Digit${ch}`, shift: false };
  if (Object.hasOwn(PLAIN, ch)) return { code: PLAIN[ch]!, shift: false };
  if (Object.hasOwn(SHIFTED, ch)) return { code: SHIFTED[ch]!, shift: true };
  return null;
}
