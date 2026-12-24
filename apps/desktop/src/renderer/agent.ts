import { SecureScreen, type Picture } from './secure-screen.js';
import { HostAgent, IndexedDbStore, LRemoteClient, type Consent, type DisplayInfo, type Grant, type GuardNews, type HostBridge, type InputEvent } from '@lremote/core';

type CursorReport = Parameters<Exclude<Parameters<NonNullable<HostBridge['watchCursor']>>[0], null>>[0];
/** See cursor-process.ts. */
type NativeCursor = { id: null } | { id: string; x: number; y: number; scale: number; png: string } | { id: string; x: number; y: number; scale: number; width: number; height: number; rgba: Uint8ClampedArray<ArrayBuffer> };

interface Bridge {
  displays(): Promise<(DisplayInfo & { sourceId: string })[]>;
  consent(p: { deviceId: string; publicKey: string; name: string; code: string }): Promise<Consent>;
  begin(p: { name: string; displayId: string }): Promise<void>;
  setDisplay(id: string): Promise<void>;
  end(): Promise<void>;
  canInput(): Promise<boolean>;
  clipboardEnabled(): Promise<boolean>;
  locked(): Promise<boolean>;
  refused(): Promise<boolean>;
  input(e: InputEvent[]): void;
  onGuard(fn: (m: GuardNews | { picture: Picture }) => void): void;
  guard(m: { grant: Grant; deviceKey: string } | { event: ArrayBuffer } | { want: true }): void;
  writeClipboard(t: string): void;
  watchCursor(on: boolean): void;
  onCursor(fn: (c: NativeCursor) => void): void;
  state(s: { signedIn: boolean; link: string }): void;
  pending(name: string): void;
  onStop(fn: () => void): void;
  onClip(fn: (t: string) => void): void;
  onPermissions(fn: () => void): void;
  onResume(fn: () => void): void;
}
const native = (window as unknown as { host: Bridge }).host;

let reportCursor: ((c: CursorReport) => void) | null = null;
/** One at a time, so a small picture that encodes faster cannot overtake the one before it. */
let drawing: Promise<void> = Promise.resolve();
/** Browsers refuse larger pointers. */
const MAX_POINTER = 128;
async function drawCursor(c: NativeCursor): Promise<CursorReport> {
  if (c.id === null) return {};
  if ('png' in c) return c;
  const { id, x, y, width, height, rgba } = c;
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext('2d')!.putImageData(new ImageData(rgba, width, height), 0, 0);
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
  return { id, x, y, scale: Math.max(c.scale, width / MAX_POINTER, height / MAX_POINTER), png: btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join('')) };
}
native.onCursor((c) => {
  drawing = drawing.then(async () => reportCursor?.(await drawCursor(c))).catch((e: unknown) => console.warn('pointer:', e));
});

const secureScreen = new SecureScreen();
/** Windows shows its lock screen or an administrator prompt, and the helper is sending pictures of it. */
let secure = false;

const bridge: HostBridge = {
  async displays() {
    return (await native.displays()).map(({ sourceId: _s, ...d }) => d);
  },
  async capture(displayId, fps) {
    const d = (await native.displays()).find((x) => x.id === displayId);
    if (!d) throw new Error('cannot capture the display');
    // The ordinary desktop may need a moment after the secure one.
    for (let left = 5; ; left--) {
      if (secure) return secureScreen.stream();
      try {
        return await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: d.sourceId, maxFrameRate: fps, maxWidth: 7680, maxHeight: 4320 } } as MediaTrackConstraints,
        });
      } catch (e) {
        if (!left) {
          // Black until the helper takes over, or until someone unlocks the machine.
          if (await native.locked()) return secureScreen.stream();
          throw e;
        }
        if (!/Win/.test(navigator.platform)) throw e;
        await new Promise((ok) => setTimeout(ok, 300));
      }
    }
  },
  consent: (p) => native.consent(p),
  begin: (p) => native.begin(p),
  setDisplay: (id) => native.setDisplay(id),
  end: () => native.end(),
  input: (e) => native.input(e),
  canInput: () => native.canInput(),
  locked: () => native.locked(),
  refused: () => native.refused(),
  clipboardEnabled: () => native.clipboardEnabled(),
  writeClipboard: (t) => native.writeClipboard(t),
  guard: {
    listen(fn) {
      // A session starts and ends on the ordinary desktop until the helper says otherwise, and leaves no picture behind.
      secure = false;
      secureScreen.clear();
      native.onGuard((m) => {
        if ('picture' in m) {
          if (secure) secureScreen.add(m.picture);
          return native.guard({ want: true });
        }
        if ('secure' in m) {
          secure = m.secure;
          secureScreen.clear();
        }
        fn?.(m);
      });
    },
    grant: (deviceKey, grant) => native.guard({ grant, deviceKey }),
    pass: (event) => native.guard({ event }),
  },
  watchCursor(report) {
    reportCursor = report;
    native.watchCursor(report !== null);
  },
};

const client = new LRemoteClient({ store: new IndexedDbStore('lremote', 'noidesk'), role: 'host' });
const agent = new HostAgent(client, bridge, { platform: /Mac/.test(navigator.platform) ? 'mac' : /Win/.test(navigator.platform) ? 'windows' : 'linux' });
// For the tests.
(window as unknown as { agent: HostAgent }).agent = agent;
native.onStop(() => agent.stop());
native.onClip((t) => agent.pushClipboard(t));
native.onPermissions(() => void agent.refreshInfo());
native.onResume(() => client.probe());
const report = () => native.state({ signedIn: !!client.identity, link: client.link });
client.on('link', report);
client.on('signedOut', report);
// The window is usually closed, so say it out loud when a device asks to join.
const announced = new Set<string>();
client.on('devices', () => void client.devices().then((l) => {
  for (const d of l) if (d.status === 'pending' && !announced.has(d.id)) {
    announced.add(d.id);
    native.pending(d.name);
  }
}, () => undefined));

async function boot(): Promise<void> {
  try {
    const me = await client.restore();
    if (me?.device.status === 'approved') client.connect();
    report();
  } catch (e) {
    report();
    // Offline at start-up: keep trying until it works.
    if (client.identity) setTimeout(() => void boot(), 5000);
    else console.warn(e);
  }
}
void boot();
