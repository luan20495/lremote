import koffi from 'koffi';
import { fromColour, fromMasks, fromPremultiplied, type Shape } from './pixels.js';

/** `png` instead of pixels where the system hands out a finished picture. Null: the pointer is hidden. */
export type Cursor = Shape | { png: Buffer; x: number; y: number; scale: number } | null;

/** Returns undefined while the pointer has not changed since the last call. */
export type CursorReader = () => Cursor | undefined;

export function createCursorReader(platform: NodeJS.Platform = process.platform): CursorReader {
  return platform === 'win32' ? windows() : platform === 'darwin' ? mac() : x11();
}

function windows(): CursorReader {
  const user32 = koffi.load('user32.dll');
  const gdi32 = koffi.load('gdi32.dll');
  const GetCursorInfo = user32.func('int __stdcall GetCursorInfo(void *info)');
  const CopyIcon = user32.func('intptr __stdcall CopyIcon(intptr icon)');
  const DestroyIcon = user32.func('int __stdcall DestroyIcon(intptr icon)');
  const GetIconInfo = user32.func('int __stdcall GetIconInfo(intptr icon, void *info)');
  const GetDC = user32.func('intptr __stdcall GetDC(intptr window)');
  const ReleaseDC = user32.func('int __stdcall ReleaseDC(intptr window, intptr dc)');
  const GetObjectW = gdi32.func('int __stdcall GetObjectW(intptr object, int size, void *out)');
  const DeleteObject = gdi32.func('int __stdcall DeleteObject(intptr object)');
  const GetDIBits = gdi32.func('int __stdcall GetDIBits(intptr dc, intptr bitmap, uint32 first, uint32 lines, void *bits, void *info, uint32 usage)');

  /** The bitmap as 32 bits per pixel, top row first. */
  const read = (dc: number, bitmap: number): { width: number; height: number; bits: Buffer } | null => {
    const b = Buffer.alloc(32); // BITMAP: type, width, height, ...
    if (!GetObjectW(bitmap, 32, b)) return null;
    const [width, height] = [b.readInt32LE(4), b.readInt32LE(8)];
    if (width < 1 || height < 1 || width > 512 || height > 1024) return null;
    const h = Buffer.alloc(40 + 12); // BITMAPINFOHEADER
    h.writeUInt32LE(40, 0);
    h.writeInt32LE(width, 4);
    h.writeInt32LE(-height, 8);
    h.writeUInt16LE(1, 12);
    h.writeUInt16LE(32, 14);
    const bits = Buffer.alloc(width * height * 4);
    return GetDIBits(dc, bitmap, 0, height, bits, h, 0) ? { width, height, bits } : null;
  };

  let last: bigint | null | undefined;
  return () => {
    const ci = Buffer.alloc(24); // CURSORINFO: size, flags, handle, point
    ci.writeUInt32LE(24, 0);
    // Fails on the lock screen, where another desktop owns the pointer.
    if (!GetCursorInfo(ci)) return undefined;
    const handle = ci.readUInt32LE(4) & 1 ? ci.readBigUInt64LE(8) : null;
    if (handle === last) return undefined;
    last = handle;
    if (!handle) return null;
    // The owner may destroy it at any moment, so work on a copy.
    const icon = CopyIcon(handle) as number;
    if (!icon) return undefined;
    const ii = Buffer.alloc(32); // ICONINFO: isIcon, x, y, padding, mask, colour
    const dc = GetDC(0) as number;
    let mask = 0;
    let colour = 0;
    try {
      if (!GetIconInfo(icon, ii)) return undefined;
      [mask, colour] = [Number(ii.readBigUInt64LE(16)), Number(ii.readBigUInt64LE(24))];
      const [x, y] = [ii.readUInt32LE(4), ii.readUInt32LE(8)];
      const m = read(dc, mask);
      if (!m) return undefined;
      if (!colour) return { width: m.width, height: m.height / 2, x, y, rgba: fromMasks(m.bits, m.width) };
      const c = read(dc, colour);
      return c ? { width: c.width, height: c.height, x, y, rgba: fromColour(c.bits, m.bits) } : undefined;
    } finally {
      if (mask) DeleteObject(mask);
      if (colour) DeleteObject(colour);
      ReleaseDC(0, dc);
      DestroyIcon(icon);
    }
  };
}

/** Never tried on a real Mac yet. It runs in a process of its own, so a fault here costs only the pointer's shape. */
function mac(): CursorReader {
  koffi.load('/System/Library/Frameworks/AppKit.framework/AppKit');
  const objc = koffi.load('/usr/lib/libobjc.A.dylib');
  const POINT = koffi.struct({ x: 'double', y: 'double' });
  const getClass = objc.func('void *objc_getClass(const char *name)');
  const selector = objc.func('void *sel_registerName(const char *name)');
  const push = objc.func('void *objc_autoreleasePoolPush()');
  const pop = objc.func('void objc_autoreleasePoolPop(void *pool)');
  const sendId = objc.func('objc_msgSend', 'void *', ['void *', 'void *']);
  const sendId1 = objc.func('objc_msgSend', 'void *', ['void *', 'void *', 'void *']);
  const sendPng = objc.func('objc_msgSend', 'void *', ['void *', 'void *', 'uint64', 'void *']);
  const sendInt = objc.func('objc_msgSend', 'int64', ['void *', 'void *']);
  const sendPoint = objc.func('objc_msgSend', POINT, ['void *', 'void *']);
  const S = Object.fromEntries(['currentSystemCursor', 'image', 'hotSpot', 'TIFFRepresentation', 'imageRepWithData:', 'representationUsingType:properties:', 'dictionary', 'bytes', 'length', 'size', 'pixelsWide'].map((n) => [n, selector(n) as unknown]));
  const [NSCursor, NSBitmapImageRep, NSDictionary] = ['NSCursor', 'NSBitmapImageRep', 'NSDictionary'].map((n) => getClass(n) as unknown);
  const data = (d: unknown): Buffer => Buffer.from(koffi.decode(sendId(d, S['bytes']), koffi.array('uint8', Number(sendInt(d, S['length'])))) as Uint8Array);
  let last: Buffer | null = null;
  return () => {
    const pool: unknown = push();
    try {
      const cursor: unknown = sendId(NSCursor, S['currentSystemCursor']);
      const image: unknown = cursor && sendId(cursor, S['image']);
      const tiff: unknown = image && sendId(image, S['TIFFRepresentation']);
      if (!tiff) return undefined;
      const now = data(tiff);
      if (last?.equals(now)) return undefined;
      last = now;
      const rep: unknown = sendId1(NSBitmapImageRep, S['imageRepWithData:'], tiff);
      const png: unknown = rep && sendPng(rep, S['representationUsingType:properties:'], 4, sendId(NSDictionary, S['dictionary']));
      if (!png) return undefined;
      const spot = sendPoint(cursor, S['hotSpot']) as { x: number; y: number };
      const scale = Number(sendInt(rep, S['pixelsWide'])) / ((sendPoint(image, S['size']) as { x: number }).x || 1);
      return { png: data(png), x: spot.x * scale, y: spot.y * scale, scale };
    } finally {
      pop(pool);
    }
  };
}

/** Linux, for tests only. */
function x11(): CursorReader {
  const x = koffi.load('libX11.so.6');
  const f = koffi.load('libXfixes.so.3');
  const IMAGE = koffi.struct({ x: 'short', y: 'short', width: 'ushort', height: 'ushort', xhot: 'ushort', yhot: 'ushort', serial: 'ulong', pixels: 'void *', atom: 'ulong', name: 'void *' });
  const display: unknown = x.func('void *XOpenDisplay(const char *name)')(null);
  if (!display) throw new Error('cannot open the X11 display');
  const Get = f.func('void *XFixesGetCursorImage(void *display)');
  const Free = x.func('int XFree(void *data)');
  let last = -1;
  return () => {
    const p: unknown = Get(display);
    if (!p) return undefined;
    const c = koffi.decode(p, IMAGE) as { width: number; height: number; xhot: number; yhot: number; serial: number; pixels: unknown };
    try {
      if (Number(c.serial) === last) return undefined;
      last = Number(c.serial);
      return { width: c.width, height: c.height, x: c.xhot, y: c.yhot, rgba: fromPremultiplied(koffi.decode(c.pixels, koffi.array('ulong', c.width * c.height)) as ArrayLike<number>) };
    } finally {
      Free(p);
    }
  };
}
