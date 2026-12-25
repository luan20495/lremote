/** Shortcuts that this app offers for each system. The web app has a list of its own, in apps/web/src/touch/shortcuts.ts. */
import { SHORTCUTS } from '@lremote/core';
import type { Shortcut } from '@lremote/core/touch';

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
