import { KEYS } from '@noidesk/core';
import koffi from 'koffi';
import type { Backend, Button } from './types.js';

const INPUT_SIZE = 40; // sizeof(INPUT) on 64-bit Windows, both x64 and arm64.
const MOUSE = 0;
const KEYBOARD = 1;
const MOVE = 0x0001, WHEEL = 0x0800, HWHEEL = 0x1000, VIRTUALDESK = 0x4000, ABSOLUTE = 0x8000;
const BUTTONS: Record<Button, [number, number]> = { 0: [0x0002, 0x0004], 1: [0x0020, 0x0040], 2: [0x0008, 0x0010] };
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

/** Physical pixel on the whole desktop -> the 0..65535 that SendInput needs, rounded to land on that very pixel. */
export function toAbsolute(p: number, origin: number, size: number): number {
  return Math.ceil(((p - origin) * 65536) / size);
}

export function createWinBackend(): Backend {
  const user32 = koffi.load('user32.dll');
  const SendInput = user32.func('unsigned int __stdcall SendInput(unsigned int n, const void *inputs, int size)');
  const GetSystemMetrics = user32.func('int __stdcall GetSystemMetrics(int index)');
  const GetCursorPos = user32.func('int __stdcall GetCursorPos(_Out_ int *point)');
  const send = (...inputs: Buffer[]) => {
    if (inputs.length) SendInput(inputs.length, Buffer.concat(inputs), INPUT_SIZE);
  };
  const absolute = (x: number, y: number): [number, number] => [
    toAbsolute(Math.round(x), GetSystemMetrics(76), GetSystemMetrics(78)),
    toAbsolute(Math.round(y), GetSystemMetrics(77), GetSystemMetrics(79)),
  ];
  const at = MOVE | ABSOLUTE | VIRTUALDESK;
  let restX = 0;
  let restY = 0;
  return {
    move(x, y) {
      send(mouseInput(...absolute(x, y), 0, at));
    },
    button(b, down, x, y) {
      // SendInput presses the physical button, so swap it back if the person switched the two buttons.
      const real = b !== 1 && GetSystemMetrics(23) ? ((2 - b) as Button) : b;
      send(mouseInput(...absolute(x, y), 0, at), mouseInput(0, 0, 0, BUTTONS[real][down ? 0 : 1]));
    },
    wheel(dx, dy) {
      // Browsers report about 100 pixels per notch; Windows counts a notch as 120.
      restX += dx * 1.2;
      restY -= dy * 1.2;
      const [x, y] = [Math.trunc(restX), Math.trunc(restY)];
      restX -= x;
      restY -= y;
      if (y) send(mouseInput(0, 0, y, WHEEL));
      if (x) send(mouseInput(0, 0, x, HWHEEL));
    },
    key(code, down) {
      const i = codeInput(code, down);
      if (i) send(i);
    },
    text(s) {
      send(...textInputs(s));
    },
    cursor() {
      const p = [0, 0];
      GetCursorPos(p);
      return { x: p[0]!, y: p[1]! };
    },
  };
}
