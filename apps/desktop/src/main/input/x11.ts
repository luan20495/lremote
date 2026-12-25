import { KEYS } from '@lremote/core';
import koffi from 'koffi';
import type { Backend, Button } from './types.js';

/** Linux/X11. Only for end-to-end tests on CI, not a build for users. */
export function createX11Backend(): Backend {
  const x = koffi.load('libX11.so.6');
  const t = koffi.load('libXtst.so.6');
  const dpy: unknown = x.func('void *XOpenDisplay(const char *name)')(null);
  if (!dpy) throw new Error('cannot open the X11 display');
  const Flush = x.func('int XFlush(void *d)');
  const Sync = x.func('int XSync(void *d, int discard)');
  const Root = x.func('unsigned long XDefaultRootWindow(void *d)');
  const Query = x.func('int XQueryPointer(void *d, unsigned long w, _Out_ unsigned long *r, _Out_ unsigned long *c, _Out_ int *rx, _Out_ int *ry, _Out_ int *wx, _Out_ int *wy, _Out_ unsigned int *mask)');
  const Remap = x.func('int XChangeKeyboardMapping(void *d, int first, int per, const unsigned long *syms, int n)');
  const Motion = t.func('int XTestFakeMotionEvent(void *d, int screen, int x, int y, unsigned long delay)');
  const Btn = t.func('int XTestFakeButtonEvent(void *d, unsigned int b, int down, unsigned long delay)');
  const Key = t.func('int XTestFakeKeyEvent(void *d, unsigned int code, int down, unsigned long delay)');
  const map: Record<Button, number> = { 0: 1, 1: 2, 2: 3, 3: 8, 4: 9 };
  // Unused key codes, taken in turn: a busy app looks a key up late, so its code must not be remapped too soon.
  const SPARE = [247, 248, 249, 250, 251, 252, 253, 254];
  let turn = 0;
  let restX = 0;
  let restY = 0;
  const notch = (n: number, plus: number, minus: number) => {
    for (let i = 0; i < Math.abs(n); i++) for (const d of [1, 0]) Btn(dpy, n > 0 ? plus : minus, d, 0);
  };
  return {
    move(px, py) {
      Motion(dpy, -1, Math.round(px), Math.round(py), 0);
      Flush(dpy);
    },
    button(b, down, px, py) {
      Motion(dpy, -1, Math.round(px), Math.round(py), 0);
      Btn(dpy, map[b], down ? 1 : 0, 0);
      Flush(dpy);
    },
    wheel(dx, dy) {
      restX += dx / 100;
      restY += dy / 100;
      const [nx, ny] = [Math.trunc(restX), Math.trunc(restY)];
      restX -= nx;
      restY -= ny;
      notch(ny, 5, 4);
      notch(nx, 7, 6);
      Flush(dpy);
    },
    zoom(d, held) {
      const ctrl = !held.has('ControlLeft') && !held.has('ControlRight');
      if (ctrl) this.key('ControlLeft', true);
      this.wheel(0, d * 10, false);
      if (ctrl) this.key('ControlLeft', false);
    },
    key(code, down) {
      const k = KEYS[code]?.x11;
      if (k) Key(dpy, k, down ? 1 : 0, 0);
      Flush(dpy);
    },
    text(s) {
      for (const ch of s) {
        const cp = ch.codePointAt(0)!;
        const sym = ch === '\n' ? 0xff0d : cp < 0x100 ? cp : 0x01000000 | cp;
        const code = SPARE[turn++ % SPARE.length]!;
        Remap(dpy, code, 2, [sym, sym], 1);
        Sync(dpy, 0);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40);
        Key(dpy, code, 1, 0);
        Key(dpy, code, 0, 0);
        Sync(dpy, 0);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40);
      }
    },
    cursor() {
      const [r, c, rx, ry, wx, wy, m] = [[0], [0], [0], [0], [0], [0], [0]];
      Query(dpy, Root(dpy), r, c, rx, ry, wx, wy, m);
      return { x: rx[0]!, y: ry[0]! };
    },
  };
}
