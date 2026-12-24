import { KEYS } from '@lremote/core';
import koffi from 'koffi';
import type { Backend, Button } from './types.js';

const HID_SOURCE = 1; // kCGEventSourceStateHIDSystemState
const HID_TAP = 0; // kCGHIDEventTap
const CLICK_STATE = 1; // kCGMouseEventClickState
const MOVED = 5;
const BUTTONS: Record<Button, { id: number; down: number; up: number; drag: number }> = {
  0: { id: 0, down: 1, up: 2, drag: 6 },
  1: { id: 2, down: 25, up: 26, drag: 27 },
  2: { id: 1, down: 3, up: 4, drag: 7 },
  3: { id: 3, down: 25, up: 26, drag: 27 },
  4: { id: 4, down: 25, up: 26, drag: 27 },
};
const FLAGS: Record<string, number> = {
  ShiftLeft: 0x20000, ShiftRight: 0x20000, ControlLeft: 0x40000, ControlRight: 0x40000,
  AltLeft: 0x80000, AltRight: 0x80000, MetaLeft: 0x100000, MetaRight: 0x100000,
};
const FN = 0x800000, NUMPAD = 0x200000;

/** Flags a real keyboard attaches to arrow, function and keypad keys. */
export function naturalFlags(code: string): number {
  if (code.startsWith('Arrow')) return FN | NUMPAD;
  if (code.startsWith('Numpad')) return NUMPAD;
  if (/^F\d+$/.test(code) || ['Home', 'End', 'PageUp', 'PageDown', 'Delete', 'Insert'].includes(code)) return FN;
  return 0;
}

/** macOS does not turn two clicks into a double click by itself; we count and write it into the event. */
export class ClickCounter {
  private last = { at: -1e9, x: 0, y: 0, b: -1, n: 0 };
  /** `interval`: the time between two clicks of a double click, in ms, as set on this Mac. */
  constructor(private readonly interval: () => number = () => 500) {}
  down(b: Button, x: number, y: number, now: number): number {
    const l = this.last;
    const same = l.b === b && now - l.at < this.interval() && Math.abs(l.x - x) < 5 && Math.abs(l.y - y) < 5;
    this.last = { at: now, x, y, b, n: same ? l.n + 1 : 1 };
    return this.last.n;
  }
  current(): number {
    return Math.max(1, this.last.n);
  }
}

/** Counts wheel movement into whole lines, three per step as Windows does, and pinching into whole zoom steps. */
export class Steps {
  private rest = 0;
  constructor(private readonly size: number) {}
  add(d: number): number {
    if (this.rest && Math.sign(d) !== Math.sign(this.rest)) this.rest = 0;
    this.rest += d;
    // The addition also turns -0 into 0.
    const n = Math.trunc(this.rest / this.size + Math.sign(this.rest) * 1e-9) + 0;
    this.rest -= n * this.size;
    return n;
  }
}

/** The double-click speed the person chose in System Settings. */
function doubleClickInterval(): () => number {
  let ms = 500;
  let readAt = -Infinity;
  try {
    koffi.load('/System/Library/Frameworks/AppKit.framework/AppKit');
    const objc = koffi.load('/usr/lib/libobjc.A.dylib');
    const getClass = objc.func('void *objc_getClass(const char *name)');
    const selector = objc.func('void *sel_registerName(const char *name)');
    const send = objc.func('objc_msgSend', 'double', ['void *', 'void *']);
    const [NSEvent, interval] = [getClass('NSEvent') as unknown, selector('doubleClickInterval') as unknown];
    return () => {
      if (performance.now() - readAt > 10_000) {
        readAt = performance.now();
        const s = send(NSEvent, interval) as number;
        if (s > 0.05 && s < 10) ms = s * 1000;
      }
      return ms;
    };
  } catch (e) {
    console.error('double-click speed:', e);
    return () => ms;
  }
}

export function createMacBackend(): Backend {
  const cg = koffi.load('/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices');
  const cf = koffi.load('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation');
  koffi.struct('CGPoint', { x: 'double', y: 'double' });
  const SourceCreate = cg.func('void *CGEventSourceCreate(int32_t state)');
  const MouseEvent = cg.func('void *CGEventCreateMouseEvent(void *source, uint32_t type, CGPoint point, uint32_t button)');
  const KeyEvent = cg.func('void *CGEventCreateKeyboardEvent(void *source, uint16_t key, bool down)');
  const ScrollEvent = cg.func('void *CGEventCreateScrollWheelEvent2(void *source, uint32_t units, uint32_t count, int32_t w1, int32_t w2, int32_t w3)');
  const SetInt = cg.func('void CGEventSetIntegerValueField(void *event, uint32_t field, int64_t value)');
  const SetFlags = cg.func('void CGEventSetFlags(void *event, uint64_t flags)');
  const SetText = cg.func('void CGEventKeyboardSetUnicodeString(void *event, unsigned long length, const uint16_t *text)');
  const Post = cg.func('void CGEventPost(uint32_t tap, void *event)');
  const Create = cg.func('void *CGEventCreate(void *source)');
  const GetLocation = cg.func('CGPoint CGEventGetLocation(void *event)');
  const Release = cf.func('void CFRelease(void *ref)');
  const Trusted = cg.func('bool AXIsProcessTrusted()');

  const source: unknown = SourceCreate(HID_SOURCE);
  const clicks = new ClickCounter(doubleClickInterval());
  const lines = [new Steps(100 / 3), new Steps(100 / 3)] as const;
  const zooms = new Steps(10);
  const held = new Set<string>();
  const flags = () => [...held].reduce((f, c) => f | FLAGS[c]!, 0);
  const post = (ev: unknown, extra = 0, setup?: (ev: unknown) => void) => {
    if (!ev) return;
    SetFlags(ev, flags() | extra);
    setup?.(ev);
    Post(HID_TAP, ev);
    Release(ev);
  };
  let restX = 0;
  let restY = 0;

  return {
    trusted: () => Trusted() as boolean,
    move(x, y, b) {
      const t = b === null ? { id: 0, drag: MOVED } : BUTTONS[b];
      post(MouseEvent(source, t.drag, { x, y }, t.id), 0, (e) => b !== null && SetInt(e, CLICK_STATE, clicks.current()));
    },
    button(b, down, x, y) {
      const n = down ? clicks.down(b, x, y, performance.now()) : clicks.current();
      const t = BUTTONS[b];
      post(MouseEvent(source, down ? t.down : t.up, { x, y }, t.id), 0, (e) => SetInt(e, CLICK_STATE, n));
    },
    wheel(dx, dy, steps) {
      if (steps) {
        // Line by line, so programs glide between the steps as they do for a mouse plugged into this Mac.
        const [x, y] = [lines[0].add(-dx), lines[1].add(-dy)];
        if (x || y) post(ScrollEvent(source, 1, 2, y, x, 0));
        return;
      }
      restX -= dx;
      restY -= dy;
      const [x, y] = [Math.trunc(restX), Math.trunc(restY)];
      restX -= x;
      restY -= y;
      if (x || y) post(ScrollEvent(source, 0, 2, y, x, 0));
    },
    zoom(d, down) {
      // macOS has no public way to send a pinch, so use the shortcut that browsers, Preview and most editors share.
      const n = zooms.add(-d);
      if (!n) return;
      const command = !down.has('MetaLeft') && !down.has('MetaRight');
      if (command) this.key('MetaLeft', true);
      for (let i = 0; i < Math.abs(n); i++) for (const on of [true, false]) this.key(n > 0 ? 'Equal' : 'Minus', on);
      if (command) this.key('MetaLeft', false);
    },
    key(code, down) {
      const key = KEYS[code]?.mac;
      if (key === undefined || key < 0) return;
      if (FLAGS[code]) {
        if (down) held.add(code);
        else held.delete(code);
      }
      post(KeyEvent(source, key, down), naturalFlags(code));
    },
    text(s) {
      for (const ch of s.replace(/\r\n?/g, '\n')) {
        if (ch === '\n' || ch === '\t') {
          this.key(ch === '\n' ? 'Enter' : 'Tab', true);
          this.key(ch === '\n' ? 'Enter' : 'Tab', false);
          continue;
        }
        const units = Uint16Array.from(ch.split(''), (c) => c.charCodeAt(0));
        for (const down of [true, false]) {
          const ev: unknown = KeyEvent(source, 0, down);
          SetFlags(ev, 0);
          SetText(ev, units.length, units);
          Post(HID_TAP, ev);
          Release(ev);
        }
      }
    },
    cursor() {
      const ev: unknown = Create(null);
      const p = GetLocation(ev) as { x: number; y: number };
      Release(ev);
      return p;
    },
  };
}
