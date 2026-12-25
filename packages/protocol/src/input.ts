import { parseObject } from './control.js';

/** As in PointerEvent.button: left, middle, right, back, forward. */
export type MouseButton = 0 | 1 | 2 | 3 | 4;

/**
 * Mouse and keyboard events. `n` increases across both channels: moves travel on the unreliable (fast)
 * channel, clicks and keys on the ordered one, so a late move is dropped instead of dragging the pointer back.
 * x and y are within 0..1 of the display being viewed.
 */
export type InputEvent =
  | { t: 'm'; n: number; x: number; y: number }
  | { t: 'b'; n: number; b: MouseButton; d: boolean; x: number; y: number }
  /** `s`: from a wheel that turns in steps, where 100 is one step. Without it, exact pixels, as from a trackpad. */
  | { t: 'w'; n: number; dx: number; dy: number; s?: true }
  /** Pinching on a trackpad; negative zooms in, in the units of a wheel event with ctrlKey. */
  | { t: 'z'; n: number; d: number }
  | { t: 'k'; n: number; c: string; d: boolean }
  | { t: 'x'; n: number; s: string }
  | { t: 'r'; n: number };

const unit = (v: unknown): v is number => typeof v === 'number' && v >= 0 && v <= 1;
const small = (v: unknown): v is number => typeof v === 'number' && Math.abs(v) <= 10_000;

/** Strict check of everything from the network before it may touch the machine's keyboard and mouse. */
export function parseInput(raw: unknown): InputEvent | null {
  const m = parseObject(raw);
  if (!m || !Number.isSafeInteger(m['n'])) return null;
  const n = m['n'] as number;
  switch (m['t']) {
    case 'm':
      return unit(m['x']) && unit(m['y']) ? { t: 'm', n, x: m['x'], y: m['y'] } : null;
    case 'b':
      return [0, 1, 2, 3, 4].includes(m['b'] as number) && typeof m['d'] === 'boolean' && unit(m['x']) && unit(m['y'])
        ? { t: 'b', n, b: m['b'] as MouseButton, d: m['d'], x: m['x'], y: m['y'] }
        : null;
    case 'w':
      return small(m['dx']) && small(m['dy']) ? { t: 'w', n, dx: m['dx'], dy: m['dy'], ...(m['s'] === true ? { s: true } : {}) } : null;
    case 'z':
      return small(m['d']) ? { t: 'z', n, d: m['d'] } : null;
    case 'k':
      return typeof m['c'] === 'string' && Object.hasOwn(KEYS, m['c']) && typeof m['d'] === 'boolean'
        ? { t: 'k', n, c: m['c'], d: m['d'] }
        : null;
    case 'x':
      return typeof m['s'] === 'string' && m['s'].length > 0 && m['s'].length <= 1000 ? { t: 'x', n, s: m['s'] } : null;
    case 'r':
      return { t: 'r', n };
    default:
      return null;
  }
}

interface KeyMap {
  /** macOS virtual key code (kVK_*); -1 if a Mac has no such key. */
  mac: number;
  /** Windows Set 1 scan code; plus 0xE000 for extended keys. 0xE11D is Pause, which has a sequence of its own. */
  win: number;
  /** X11 evdev keycode + 8 (the Linux build is for testing only). */
  x11: number;
}
const k = (mac: number, win: number, x11: number): KeyMap => ({ mac, win, x11 });

/** Keyed by `KeyboardEvent.code`, the physical key position, so layouts and input methods do not matter. */
export const KEYS: Readonly<Record<string, KeyMap>> = {
  KeyA: k(0x00, 0x1e, 38), KeyB: k(0x0b, 0x30, 56), KeyC: k(0x08, 0x2e, 54), KeyD: k(0x02, 0x20, 40),
  KeyE: k(0x0e, 0x12, 26), KeyF: k(0x03, 0x21, 41), KeyG: k(0x05, 0x22, 42), KeyH: k(0x04, 0x23, 43),
  KeyI: k(0x22, 0x17, 31), KeyJ: k(0x26, 0x24, 44), KeyK: k(0x28, 0x25, 45), KeyL: k(0x25, 0x26, 46),
  KeyM: k(0x2e, 0x32, 58), KeyN: k(0x2d, 0x31, 57), KeyO: k(0x1f, 0x18, 32), KeyP: k(0x23, 0x19, 33),
  KeyQ: k(0x0c, 0x10, 24), KeyR: k(0x0f, 0x13, 27), KeyS: k(0x01, 0x1f, 39), KeyT: k(0x11, 0x14, 28),
  KeyU: k(0x20, 0x16, 30), KeyV: k(0x09, 0x2f, 55), KeyW: k(0x0d, 0x11, 25), KeyX: k(0x07, 0x2d, 53),
  KeyY: k(0x10, 0x15, 29), KeyZ: k(0x06, 0x2c, 52),
  Digit1: k(0x12, 0x02, 10), Digit2: k(0x13, 0x03, 11), Digit3: k(0x14, 0x04, 12), Digit4: k(0x15, 0x05, 13),
  Digit5: k(0x17, 0x06, 14), Digit6: k(0x16, 0x07, 15), Digit7: k(0x1a, 0x08, 16), Digit8: k(0x1c, 0x09, 17),
  Digit9: k(0x19, 0x0a, 18), Digit0: k(0x1d, 0x0b, 19),
  Minus: k(0x1b, 0x0c, 20), Equal: k(0x18, 0x0d, 21), BracketLeft: k(0x21, 0x1a, 34), BracketRight: k(0x1e, 0x1b, 35),
  Backslash: k(0x2a, 0x2b, 51), Semicolon: k(0x29, 0x27, 47), Quote: k(0x27, 0x28, 48), Backquote: k(0x32, 0x29, 49),
  Comma: k(0x2b, 0x33, 59), Period: k(0x2f, 0x34, 60), Slash: k(0x2c, 0x35, 61), IntlBackslash: k(0x0a, 0x56, 94),
  Space: k(0x31, 0x39, 65), Enter: k(0x24, 0x1c, 36), Tab: k(0x30, 0x0f, 23), Backspace: k(0x33, 0x0e, 22),
  Escape: k(0x35, 0x01, 9), CapsLock: k(0x39, 0x3a, 66),
  ShiftLeft: k(0x38, 0x2a, 50), ShiftRight: k(0x3c, 0x36, 62),
  ControlLeft: k(0x3b, 0x1d, 37), ControlRight: k(0x3e, 0xe01d, 105),
  AltLeft: k(0x3a, 0x38, 64), AltRight: k(0x3d, 0xe038, 108),
  MetaLeft: k(0x37, 0xe05b, 133), MetaRight: k(0x36, 0xe05c, 134), ContextMenu: k(0x6e, 0xe05d, 135),
  ArrowUp: k(0x7e, 0xe048, 111), ArrowDown: k(0x7d, 0xe050, 116), ArrowLeft: k(0x7b, 0xe04b, 113), ArrowRight: k(0x7c, 0xe04d, 114),
  Insert: k(0x72, 0xe052, 118), Delete: k(0x75, 0xe053, 119), Home: k(0x73, 0xe047, 110), End: k(0x77, 0xe04f, 115),
  PageUp: k(0x74, 0xe049, 112), PageDown: k(0x79, 0xe051, 117),
  F1: k(0x7a, 0x3b, 67), F2: k(0x78, 0x3c, 68), F3: k(0x63, 0x3d, 69), F4: k(0x76, 0x3e, 70),
  F5: k(0x60, 0x3f, 71), F6: k(0x61, 0x40, 72), F7: k(0x62, 0x41, 73), F8: k(0x64, 0x42, 74),
  F9: k(0x65, 0x43, 75), F10: k(0x6d, 0x44, 76), F11: k(0x67, 0x57, 95), F12: k(0x6f, 0x58, 96),
  F13: k(0x69, 0x64, 191), F14: k(0x6b, 0x65, 192), F15: k(0x71, 0x66, 193), F16: k(0x6a, 0x67, 194),
  F17: k(0x40, 0x68, 195), F18: k(0x4f, 0x69, 196), F19: k(0x50, 0x6a, 197), F20: k(0x5a, 0x6b, 198),
  F21: k(-1, 0x6c, 199), F22: k(-1, 0x6d, 200), F23: k(-1, 0x6e, 201), F24: k(-1, 0x76, 202),
  Pause: k(0x71, 0xe11d, 127), IntlYen: k(0x5d, 0x7d, 132), IntlRo: k(0x5e, 0x73, 97), KanaMode: k(-1, 0x70, 101),
  Convert: k(-1, 0x79, 100), NonConvert: k(-1, 0x7b, 102), Lang1: k(0x68, 0x72, 130), Lang2: k(0x66, 0x71, 131),
  NumLock: k(0x47, 0xe045, 77), ScrollLock: k(0x6b, 0x46, 78), PrintScreen: k(0x69, 0xe037, 107),
  Numpad0: k(0x52, 0x52, 90), Numpad1: k(0x53, 0x4f, 87), Numpad2: k(0x54, 0x50, 88), Numpad3: k(0x55, 0x51, 89),
  Numpad4: k(0x56, 0x4b, 83), Numpad5: k(0x57, 0x4c, 84), Numpad6: k(0x58, 0x4d, 85), Numpad7: k(0x59, 0x47, 79),
  Numpad8: k(0x5b, 0x48, 80), Numpad9: k(0x5c, 0x49, 81), NumpadAdd: k(0x45, 0x4e, 86), NumpadSubtract: k(0x4e, 0x4a, 82),
  NumpadMultiply: k(0x43, 0x37, 63), NumpadDivide: k(0x4b, 0xe035, 106), NumpadDecimal: k(0x41, 0x53, 91),
  NumpadEnter: k(0x4c, 0xe01c, 104), NumpadEqual: k(0x51, 0x59, 125),
};

/** Maps shortcut keys between Mac and Windows: Cmd on one side becomes Ctrl on the other. */
export function remapModifier(code: string, viewerIsMac: boolean, hostIsMac: boolean): string {
  if (viewerIsMac === hostIsMac) return code;
  if (viewerIsMac) return code === 'MetaLeft' || code === 'MetaRight' ? 'ControlLeft' : code === 'ControlLeft' ? 'MetaLeft' : code;
  return code === 'ControlLeft' ? 'MetaLeft' : code === 'ControlRight' ? 'MetaRight' : code === 'MetaLeft' ? 'ControlLeft' : code;
}

/** Shortcuts of each system, for one-tap buttons. Codes are the real keys of the controlled machine. */
export const SHORTCUTS: Record<'mac' | 'windows', { label: string; codes: string[] }[]> = {
  windows: [
    { label: 'Phím Windows', codes: ['MetaLeft'] },
    { label: 'Đổi cửa sổ (Alt + Tab)', codes: ['AltLeft', 'Tab'] },
    { label: 'Xem mọi cửa sổ (Win + Tab)', codes: ['MetaLeft', 'Tab'] },
    { label: 'Hiện màn hình nền (Win + D)', codes: ['MetaLeft', 'KeyD'] },
    { label: 'Mở thư mục (Win + E)', codes: ['MetaLeft', 'KeyE'] },
    { label: 'Hộp Run (Win + R)', codes: ['MetaLeft', 'KeyR'] },
    { label: 'Chụp một vùng (Win + Shift + S)', codes: ['MetaLeft', 'ShiftLeft', 'KeyS'] },
    { label: 'Đổi bàn phím (Win + Space)', codes: ['MetaLeft', 'Space'] },
    { label: 'Quản lý tác vụ (Ctrl + Shift + Esc)', codes: ['ControlLeft', 'ShiftLeft', 'Escape'] },
    { label: 'Đóng cửa sổ (Alt + F4)', codes: ['AltLeft', 'F4'] },
    { label: 'Esc', codes: ['Escape'] },
  ],
  mac: [
    { label: 'Spotlight (⌘ Space)', codes: ['MetaLeft', 'Space'] },
    { label: 'Đổi ứng dụng (⌘ Tab)', codes: ['MetaLeft', 'Tab'] },
    { label: 'Đổi cửa sổ cùng app (⌘ `)', codes: ['MetaLeft', 'Backquote'] },
    { label: 'Mission Control (⌃ ↑)', codes: ['ControlLeft', 'ArrowUp'] },
    { label: 'Sang màn hình trái (⌃ ←)', codes: ['ControlLeft', 'ArrowLeft'] },
    { label: 'Sang màn hình phải (⌃ →)', codes: ['ControlLeft', 'ArrowRight'] },
    { label: 'Chụp một vùng (⇧ ⌘ 4)', codes: ['MetaLeft', 'ShiftLeft', 'Digit4'] },
    { label: 'Đổi bàn phím (⌃ Space)', codes: ['ControlLeft', 'Space'] },
    { label: 'Buộc thoát (⌥ ⌘ Esc)', codes: ['MetaLeft', 'AltLeft', 'Escape'] },
    { label: 'Thoát ứng dụng (⌘ Q)', codes: ['MetaLeft', 'KeyQ'] },
    { label: 'Esc', codes: ['Escape'] },
  ],
};

/**
 * Turns a key pressed here into the key with the same meaning there, when the two systems differ.
 * Ctrl and Cmd trade places (Ctrl+C becomes Cmd+C). Switching apps needs state:
 * Alt+Tab on Windows becomes Cmd+Tab on a Mac, and the other way round.
 */
export class KeyMapper {
  private held: string | null = null;
  private switching = false;

  map(code: string, down: boolean, viewerIsMac: boolean, hostIsMac: boolean): { code: string; down: boolean }[] {
    const out = { code: remapModifier(code, viewerIsMac, hostIsMac), down };
    if (viewerIsMac === hostIsMac) return [out];
    const [from, to] = viewerIsMac ? ['ControlLeft', 'AltLeft'] : ['AltLeft', 'MetaLeft'];
    if (code === (viewerIsMac ? 'MetaLeft' : 'AltLeft')) {
      const was = this.switching;
      this.held = down ? code : null;
      if (!down) this.switching = false;
      return was ? [{ code: to!, down }] : [out];
    }
    if (code === 'Tab' && down && this.held && !this.switching) {
      this.switching = true;
      return [{ code: from!, down: false }, { code: to!, down: true }, out];
    }
    return [out];
  }

  reset(): void {
    this.held = null;
    this.switching = false;
  }
}
