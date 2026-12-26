/**
 * A light picture for desktop.bench.mjs on Linux, BENCH_CONTENT=scroll: the whole screen moves 60 times a second, but the X server
 * does the work. A page that scrolls 3840×2160 pixels in software leaves a small test machine no time to capture anything.
 */
import koffi from 'koffi';

const x = koffi.load('libX11.so.6');
const f = (s) => x.func(s);
const d = f('void *XOpenDisplay(const char *name)')(null);
const [w, h] = [f('int XDisplayWidth(void *d, int s)')(d, 0), f('int XDisplayHeight(void *d, int s)')(d, 0)];
const win = f('unsigned long XCreateSimpleWindow(void *d, unsigned long p, int x, int y, unsigned int w, unsigned int h, unsigned int b, unsigned long bc, unsigned long bg)')(d, f('unsigned long XDefaultRootWindow(void *d)')(d), 0, 0, w, h, 0, 0, 0x0f172a);
f('int XMapWindow(void *d, unsigned long w)')(d, win);
const gc = f('void *XCreateGC(void *d, unsigned long w, unsigned long m, void *v)')(d, win, 0, null);
const colour = f('int XSetForeground(void *d, void *gc, unsigned long c)');
const fill = f('int XFillRectangle(void *d, unsigned long w, void *gc, int x, int y, unsigned int w, unsigned int h)');
const copy = f('int XCopyArea(void *d, unsigned long a, unsigned long b, void *gc, int sx, int sy, unsigned int w, unsigned int h, int dx, int dy)');
const sync = f('int XSync(void *d, int discard)');
const STEP = 4;
/** Bars like the words of a line. A small machine has no fonts for the X server. */
const line = (n, y) => { for (let x = 8, k = n; x < w * 0.3; k++) { const l = 6 + ((k * 40503) % 65536) % 60; fill(d, win, gc, x, y + 3 + (k % 3), l, 8 - (k % 4)); x += l + 6; } };
sync(d, 0);
// What is drawn before the window shows is lost.
await new Promise((ok) => setTimeout(ok, 500));
colour(d, gc, 0xe2e8f0);
for (let y = 0; y * 16 < h; y++) line(y * 101, y * 16);
let n = 0;
setInterval(() => {
  copy(d, win, win, gc, 0, STEP, w, h - STEP, 0, 0);
  if (++n % 4 === 0) {
    colour(d, gc, 0x0f172a);
    fill(d, win, gc, 0, h - 16, w, 16);
    colour(d, gc, 0xe2e8f0);
    line(1000 + n * 101, h - 16);
  }
  sync(d, 0);
}, 1000 / 60);
