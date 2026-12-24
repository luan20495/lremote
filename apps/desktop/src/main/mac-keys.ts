/**
 * Shortcuts that macOS keeps for itself, so a window never sees them: Cmd+Tab, Cmd+Space, Mission Control and so on.
 * In full screen they should reach the other machine instead. An event tap sees them first and needs the Accessibility
 * permission. It runs in a process of its own (mac-keys-process.ts) and only while the remote window is in front.
 */
import { KEYS } from '@lremote/core';

export const SHIFT = 0x20000, CONTROL = 0x40000, OPTION = 0x80000, COMMAND = 0x100000;
const MODIFIERS = SHIFT | CONTROL | OPTION | COMMAND;

const TAKEN: Record<string, readonly number[]> = {
  Tab: [COMMAND, COMMAND | SHIFT],
  Backquote: [COMMAND, COMMAND | SHIFT],
  Space: [COMMAND, COMMAND | OPTION, CONTROL, CONTROL | OPTION],
  ArrowUp: [CONTROL], ArrowDown: [CONTROL], ArrowLeft: [CONTROL], ArrowRight: [CONTROL],
  Digit3: [COMMAND | SHIFT], Digit4: [COMMAND | SHIFT], Digit5: [COMMAND | SHIFT],
};
// Cmd+Option+Esc stays here on purpose: it must always be possible to quit an app that hangs in full screen.
const BY_KEYCODE = new Map(Object.keys(TAKEN).map((code) => [KEYS[code]!.mac, code]));

/** Decides which key events go to the other machine. Remembers what it took, so press and release go the same way. */
export class Taken {
  private readonly down = new Set<number>();
  /** The KeyboardEvent.code to send, or null to leave the event to macOS. */
  take(keycode: number, down: boolean, flags: number): string | null {
    const code = BY_KEYCODE.get(keycode);
    if (!code) return null;
    // Releasing the modifier first must not leave the key pressed on the other machine.
    if (!down) return this.down.delete(keycode) ? code : null;
    if (!this.down.has(keycode) && !TAKEN[code]!.includes(flags & MODIFIERS)) return null;
    this.down.add(keycode);
    return code;
  }
}
