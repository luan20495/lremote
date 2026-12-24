/** See mac-keys.ts. Never tried on a real Mac yet. If this process ends for any reason, macOS gets its shortcuts back. */
import koffi from 'koffi';
import { Taken } from './mac-keys.js';

export type FromMacKeys = { code: string; down: boolean };

const parent = (process as unknown as { parentPort: Electron.ParentPort }).parentPort;
const cg = koffi.load('/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices');
const cf = koffi.load('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation');
const Callback = koffi.proto('void *TapCallback(void *proxy, uint32_t type, void *event, void *info)');
const TapCreate = cg.func('CGEventTapCreate', 'void *', ['uint32_t', 'uint32_t', 'uint32_t', 'uint64_t', koffi.pointer(Callback), 'void *']);
const TapEnable = cg.func('void CGEventTapEnable(void *tap, bool enable)');
const GetInt = cg.func('int64_t CGEventGetIntegerValueField(void *event, uint32_t field)');
const GetFlags = cg.func('uint64_t CGEventGetFlags(void *event)');
const SourceCreate = cf.func('void *CFMachPortCreateRunLoopSource(void *allocator, void *port, long order)');
const Current = cf.func('void *CFRunLoopGetCurrent()');
const AddSource = cf.func('void CFRunLoopAddSource(void *loop, void *source, void *mode)');
const RunInMode = cf.func('int32_t CFRunLoopRunInMode(void *mode, double seconds, bool returnAfterOne)');
const String = cf.func('void *CFStringCreateWithCString(void *allocator, const char *text, uint32_t encoding)');

const KEY_DOWN = 10, KEY_UP = 11, KEYCODE = 9, DISABLED = 0xfffffffe;
const taken = new Taken();
let tap: unknown = null;
const onEvent = koffi.register((_proxy: unknown, type: number, event: unknown) => {
  // macOS switches a slow tap off by itself.
  if (type >= DISABLED) {
    TapEnable(tap, true);
    return event;
  }
  const code = taken.take(Number(GetInt(event, KEYCODE)), type === KEY_DOWN, Number(GetFlags(event)));
  if (!code) return event;
  parent.postMessage({ code, down: type === KEY_DOWN } satisfies FromMacKeys);
  return null;
}, koffi.pointer(Callback));

// Session tap, ahead of other taps, able to hold events back.
tap = TapCreate(1, 0, 0, (1 << KEY_DOWN) | (1 << KEY_UP), onEvent, null);
if (!tap) {
  console.error('no permission to read system shortcuts');
  process.exit(0);
}
const mode: unknown = String(null, 'kCFRunLoopDefaultMode', 0x0600);
AddSource(Current(), SourceCreate(null, tap, 0), mode);
TapEnable(tap, true);
// Events are handled inside this call. Coming back often keeps the rest of the process alive.
const turn = () => {
  RunInMode(mode, 0.02, true);
  setImmediate(turn);
};
turn();
