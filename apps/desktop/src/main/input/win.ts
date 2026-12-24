import { KEYS } from '@lremote/core';
import koffi from 'koffi';
import type { Backend, Button } from './types.js';

const INPUT_SIZE = 40; // sizeof(INPUT) on 64-bit Windows, both x64 and arm64.
const MOUSE = 0;
const KEYBOARD = 1;
const MOVE = 0x0001, WHEEL = 0x0800, HWHEEL = 0x1000, VIRTUALDESK = 0x4000, ABSOLUTE = 0x8000;
const BUTTONS: Record<Button, [number, number]> = { 0: [0x0002, 0x0004], 1: [0x0020, 0x0040], 2: [0x0008, 0x0010], 3: [0x0080, 0x0100], 4: [0x0080, 0x0100] };
/** Which of the two side buttons a press means, in mouseData. */
const SIDE: Partial<Record<Button, number>> = { 3: 1, 4: 2 };
const EXTENDED = 0x0001, KEYUP = 0x0002, UNICODE = 0x0004, SCANCODE = 0x0008;

/*
 * struct INPUT { DWORD type; (4 bytes of padding) union { MOUSEINPUT; KEYBDINPUT; } }
 * Written byte by byte so the layout is explicit and can be tested on any system.
 */
export function mouseInput(dx: number, dy: number, data: number, flags: number): Buffer {
  const b = Buffer.alloc(INPUT_SIZE);
  b.writeUInt32LE(MOUSE, 0);
  b.writeInt32LE(dx, 8);
  b.writeInt32LE(dy, 12);
  b.writeInt32LE(data, 16);
  b.writeUInt32LE(flags, 20);
  return b;
}

export function keyInput(scan: number, flags: number, vk = 0): Buffer {
  const b = Buffer.alloc(INPUT_SIZE);
  b.writeUInt32LE(KEYBOARD, 0);
  b.writeUInt16LE(vk, 8);
  b.writeUInt16LE(scan, 10);
  b.writeUInt32LE(flags, 12);
  return b;
}

export function codeInput(code: string, down: boolean): Buffer | null {
  const scan = KEYS[code]?.win;
  if (!scan) return null;
  // Pause sends three bytes that one scan code cannot express, so name the key instead.
  if (scan === 0xe11d) return keyInput(0x45, down ? 0 : KEYUP, 0x13);
  return keyInput(scan & 0xff, SCANCODE | (scan > 0xff ? EXTENDED : 0) | (down ? 0 : KEYUP));
}

export function textInputs(s: string): Buffer[] {
  const out: Buffer[] = [];
  for (const ch of s.replace(/\r\n?/g, '\n')) {
    if (ch === '\n' || ch === '\t') {
      const code = ch === '\n' ? 'Enter' : 'Tab';
      out.push(codeInput(code, true)!, codeInput(code, false)!);
      continue;
    }
    // Characters outside the BMP, such as emoji, go out as two UTF-16 halves.
    const units = [...Array(ch.length).keys()].map((i) => ch.charCodeAt(i));
    for (const u of units) out.push(keyInput(u, UNICODE));
    for (const u of units) out.push(keyInput(u, UNICODE | KEYUP));
  }
  return out;
}

/**
 * Turns scrolling into the units of WM_MOUSEWHEEL, 120 per step. Pixels leave a rest behind: smaller amounts than 120
 * are allowed and scroll smoothly, but only whole numbers can be sent.
 */
export class WheelUnits {
  private restX = 0;
  private restY = 0;
  add(dx: number, dy: number, steps: boolean): [number, number] {
    // An exact step must stay one, or programs that wait for a full 120 miss some.
    if (steps) this.restX = this.restY = 0;
    this.restX += dx * 1.2;
    this.restY -= dy * 1.2;
    const [x, y] = [Math.trunc(round(this.restX)), Math.trunc(round(this.restY))];
    this.restX -= x;
    this.restY -= y;
    return [x, y];
  }
}
/** 100 * 1.2 is not exactly 120 in floating point. */
const round = (v: number) => Math.round(v * 1e6) / 1e6;

/** Physical pixel on the whole desktop -> the 0..65535 that SendInput needs, rounded to land on that very pixel. */
export function toAbsolute(p: number, origin: number, size: number): number {
  return Math.ceil(((p - origin) * 65536) / size);
}

/**
 * Windows silently drops input aimed at a program with a higher integrity level, such as an administrator terminal,
 * and SendInput still reports success. So compare that program's level with ours to be able to tell the person.
 */
function higherRights(): (at: { x: number; y: number } | null) => boolean {
  const user32 = koffi.load('user32.dll');
  const kernel32 = koffi.load('kernel32.dll');
  const advapi32 = koffi.load('advapi32.dll');
  const POINT = koffi.struct({ x: 'int32', y: 'int32' });
  const WindowFromPoint = user32.func('__stdcall', 'WindowFromPoint', 'intptr', [POINT]);
  const GetForegroundWindow = user32.func('intptr __stdcall GetForegroundWindow()');
  const GetWindowThreadProcessId = user32.func('uint32 __stdcall GetWindowThreadProcessId(intptr window, _Out_ uint32 *pid)');
  const OpenProcess = kernel32.func('intptr __stdcall OpenProcess(uint32 access, int inherit, uint32 pid)');
  const CloseHandle = kernel32.func('int __stdcall CloseHandle(intptr handle)');
  const OpenProcessToken = advapi32.func('int __stdcall OpenProcessToken(intptr process, uint32 access, _Out_ intptr *token)');
  const GetTokenInformation = advapi32.func('int __stdcall GetTokenInformation(intptr token, int what, void *out, uint32 size, _Out_ uint32 *used)');
  const QUERY_LIMITED = 0x1000, TOKEN_QUERY = 0x0008, INTEGRITY = 25;
  /** null: not allowed to ask, which only happens for programs with more rights. */
  const level = (pid: number): number | null => {
    const process = OpenProcess(QUERY_LIMITED, 0, pid);
    if (!process) return null;
    const token = [0];
    const opened = OpenProcessToken(process, TOKEN_QUERY, token);
    CloseHandle(process);
    if (!opened) return null;
    // A pointer, 4 bytes of attributes, 4 of padding, then the SID: 8 bytes of header and one number, the level.
    const out = Buffer.alloc(64);
    const read = GetTokenInformation(token[0], INTEGRITY, out, out.length, [0]);
    CloseHandle(token[0]);
    return read ? out.readUInt32LE(24) : null;
  };
  const mine = level(process.pid);
  return (at) => {
    const window = at ? WindowFromPoint({ x: Math.round(at.x), y: Math.round(at.y) }) : GetForegroundWindow();
    const pid = [0];
    if (!window || mine === null || !GetWindowThreadProcessId(window, pid) || !pid[0]) return false;
    const theirs = level(pid[0]);
    return theirs === null || theirs > mine;
  };
}

export function createWinBackend(): Backend {
  const user32 = koffi.load('user32.dll');
  const SendInput = user32.func('unsigned int __stdcall SendInput(unsigned int n, const void *inputs, int size)');
  const GetSystemMetrics = user32.func('int __stdcall GetSystemMetrics(int index)');
  const GetCursorPos = user32.func('int __stdcall GetCursorPos(_Out_ int *point)');
  let warned = 0;
  const send = (...inputs: Buffer[]) => {
    if (!inputs.length) return;
    const sent = SendInput(inputs.length, Buffer.concat(inputs), INPUT_SIZE);
    // For example while the lock screen is up. One line every 10 seconds is enough.
    if (sent !== inputs.length && performance.now() - warned > 10_000) {
      warned = performance.now();
      console.error(`SendInput accepted ${sent} of ${inputs.length} events`);
    }
  };
  const refuses = higherRights();
  const absolute = (x: number, y: number): [number, number] => [
    toAbsolute(Math.round(x), GetSystemMetrics(76), GetSystemMetrics(78)),
    toAbsolute(Math.round(y), GetSystemMetrics(77), GetSystemMetrics(79)),
  ];
  const at = MOVE | ABSOLUTE | VIRTUALDESK;
  const units = new WheelUnits();
  const pinch = new WheelUnits();
  return {
    move(x, y) {
      send(mouseInput(...absolute(x, y), 0, at));
    },
    button(b, down, x, y) {
      // SendInput presses the physical button, so swap it back if the person switched the two buttons.
      const real = (b === 0 || b === 2) && GetSystemMetrics(23) ? ((2 - b) as Button) : b;
      send(mouseInput(...absolute(x, y), 0, at), mouseInput(0, 0, SIDE[real] ?? 0, BUTTONS[real][down ? 0 : 1]));
    },
    wheel(dx, dy, steps) {
      const [x, y] = units.add(dx, dy, steps);
      if (y) send(mouseInput(0, 0, y, WHEEL));
      if (x) send(mouseInput(0, 0, x, HWHEEL));
    },
    zoom(d, held) {
      // Windows itself turns a pinch on a touchpad into the wheel with Ctrl for programs without touch support.
      const [, y] = pinch.add(0, d * 10, false);
      if (!y) return;
      const turn = mouseInput(0, 0, y, WHEEL);
      if (held.has('ControlLeft') || held.has('ControlRight')) return send(turn);
      send(codeInput('ControlLeft', true)!, turn, codeInput('ControlLeft', false)!);
    },
    key(code, down) {
      const i = codeInput(code, down);
      if (i) send(i);
    },
    text(s) {
      send(...textInputs(s));
    },
    refuses,
    cursor() {
      const p = [0, 0];
      GetCursorPos(p);
      return { x: p[0]!, y: p[1]! };
    },
  };
}
