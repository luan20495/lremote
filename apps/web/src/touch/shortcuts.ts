/** Shortcuts that this page offers for each system. The phone app has a list of its own, in apps/mobile/src/lib/shortcuts.ts. */
import type { Shortcut } from '@lremote/core/touch';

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
