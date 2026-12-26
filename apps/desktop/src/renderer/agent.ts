import { doorOf, type DoorCalls } from './door.js';
import { chosenFile, saveFile, type FileCalls } from './files.js';
import { SecureScreen, type Picture } from './secure-screen.js';
import { alertText, ApiError, HostAgent, IndexedDbStore, LRemoteClient, SharedCapture, vouchFor, type Consent, type DisplayInfo, type Grant, type GuardNews, type HostBridge, type HostSeat, type InputEvent } from '@lremote/core';

type CursorReport = Parameters<Exclude<Parameters<NonNullable<HostSeat['watchCursor']>>[0], null>>[0];
/** See cursor-process.ts. */
type NativeCursor = { id: null } | { id: string; x: number; y: number; scale: number; png: string } | { id: string; x: number; y: number; scale: number; width: number; height: number; rgba: Uint8ClampedArray<ArrayBuffer> };

interface Bridge extends DoorCalls {
  displays(): Promise<(DisplayInfo & { sourceId: string })[]>;
  /** The next getDisplayMedia() of this window gets this display. False: not on this system. */
  allowSecond(displayId: string): Promise<boolean>;
  consent(p: { deviceId: string; publicKey: string; name: string; code: string }): Promise<Consent>;
  /** The id of the session comes first wherever only one controlling device is meant. */
  begin(id: string, p: { name: string; displayId: string }, onGuard: (m: GuardNews | { picture: Picture }) => void): Promise<void>;
  setDisplay(id: string, displayId: string): Promise<void>;
  end(id: string): Promise<void>;
  canInput(): Promise<boolean>;
  clipboardEnabled(): Promise<boolean>;
  asksWho(publicKey: string, knows: boolean): Promise<boolean>;
  locked(): Promise<boolean>;
  refused(id: string): Promise<boolean>;
  input(id: string, e: InputEvent[]): void;
  guard(id: string, m: { grant: Grant; deviceKey: string; vouch: string | null } | { event: ArrayBuffer } | { want: true }): void;
  writeClipboard(t: string): void;
  /** The keys on the list of the helper for administrator windows. */
  adminDevices(): Promise<string[]>;
  filesEnabled(): Promise<boolean>;
  /** null: a window for choosing is open already. */
  pickFiles(id: string, name: string): Promise<{ id: string; name: string; size: number }[] | null>;
  files: FileCalls;
  watchCursor(on: boolean): void;
  onCursor(fn: (c: NativeCursor) => void): void;
  state(s: { signedIn: boolean; link: string }): void;
  pending(name: string): void;
  alert(title: string, body: string): void;
  onStop(fn: (id?: string) => void): void;
  onClip(fn: (t: string) => void): void;
  onPermissions(fn: () => void): void;
  onResume(fn: () => void): void;
}
const native = (window as unknown as { host: Bridge }).host;

/** By session. */
const cursorReports = new Map<string, (c: CursorReport) => void>();
/** The shape right now, for whoever comes next. */
let lastCursor: CursorReport | null = null;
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
  drawing = drawing.then(async () => {
    lastCursor = await drawCursor(c);
    for (const report of cursorReports.values()) report(lastCursor);
  }).catch((e: unknown) => console.warn('pointer:', e));
});

const screens = new SharedCapture(async (displayId, fps) => {
  const d = (await native.displays()).find((x) => x.id === displayId);
  if (!d) throw new Error('cannot capture the display');
  return navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: d.sourceId, maxFrameRate: fps, maxWidth: 7680, maxHeight: 4320 } } as MediaTrackConstraints,
  });
});

/**
 * getUserMedia() would give the same capture once more, but getDisplayMedia() starts one of its own, on another thread.
 * One request at a time, because the main process says which display the next one is for.
 */
let asking: Promise<unknown> = Promise.resolve();
const seconds = new SharedCapture((displayId, fps) => {
  const next = asking.catch(() => undefined).then(async () => {
    if (!(await native.allowSecond(displayId))) throw new Error('no second capture here');
    return navigator.mediaDevices.getDisplayMedia({ audio: false, video: { frameRate: fps, width: { max: 7680 }, height: { max: 4320 }, cursor: 'always' } as MediaTrackConstraints });
  });
  asking = next;
  return next;
});

/** The approvals that let a device in which is not on the helper's list. */
async function vouch(deviceKey: string): Promise<string | null> {
  const [listed, all] = await Promise.all([native.adminDevices(), client.devices()]);
  const id = all.find((d) => d.publicKey === deviceKey)?.id;
  return id === undefined ? null : vouchFor(client.identity!.accountId, id, all, listed, client.identity!.publicKey);
}

/** What one controlling device sees and does. */
class Seat implements HostSeat {
  private readonly secureScreen = new SecureScreen();
  /** Windows shows its lock screen or an administrator prompt, and the helper is sending pictures of it. */
  private secure = false;
  private onNews: ((m: GuardNews) => void) | null = null;

  constructor(private readonly id: string, private readonly name: string) {}

  async capture(displayId: string, fps: number): Promise<MediaStream> {
    // The ordinary desktop may need a moment after the secure one.
    for (let left = 5; ; left--) {
      if (this.secure) return this.secureScreen.stream();
      try {
        return await screens.get(displayId, fps);
      } catch (e) {
        if (!left) {
          // Black until the helper takes over, or until someone unlocks the machine.
          if (await native.locked()) return this.secureScreen.stream();
          throw e;
        }
        if (!/Win/.test(navigator.platform)) throw e;
        await new Promise((ok) => setTimeout(ok, 300));
      }
    }
  }
  async second(displayId: string, fps: number): Promise<MediaStream | null> {
    // A Mac hands out pictures by itself, without a thread that has to rest.
    if (this.secure || /Mac/.test(navigator.platform)) return null;
    return seconds.get(displayId, fps);
  }
  begin(displayId: string): Promise<void> {
    return native.begin(this.id, { name: this.name, displayId }, (m) => {
      if ('picture' in m) {
        if (this.secure) this.secureScreen.add(m.picture);
        return native.guard(this.id, { want: true });
      }
      if ('secure' in m) {
        this.secure = m.secure;
        this.secureScreen.clear();
      }
      this.onNews?.(m);
    });
  }
  setDisplay(displayId: string): Promise<void> {
    return native.setDisplay(this.id, displayId);
  }
  end(): Promise<void> {
    this.watchCursor(null);
    return native.end(this.id);
  }
  input(events: InputEvent[]): void {
    native.input(this.id, events);
  }
  refused(): Promise<boolean> {
    return native.refused(this.id);
  }
  readonly guard: NonNullable<HostSeat['guard']> = {
    listen: (fn) => {
      this.onNews = fn;
    },
    grant: (deviceKey, grant) => void vouch(deviceKey).catch(() => null).then((v) => native.guard(this.id, { grant, deviceKey, vouch: v })),
    pass: (event) => native.guard(this.id, { event }),
  };
  watchCursor(report: ((c: CursorReport) => void) | null): void {
    if (report) cursorReports.set(this.id, report);
    else cursorReports.delete(this.id);
    if (!cursorReports.size) lastCursor = null;
    if (report && lastCursor) report(lastCursor);
    native.watchCursor(cursorReports.size > 0);
  }
}

const bridge: HostBridge = {
  async displays() {
    return (await native.displays()).map(({ sourceId: _s, ...d }) => d);
  },
  consent: (p) => native.consent(p),
  seat: ({ id, name }) => new Seat(id, name),
  canInput: () => native.canInput(),
  locked: () => native.locked(),
  clipboardEnabled: () => native.clipboardEnabled(),
  asksWho: (publicKey, knows) => native.asksWho(publicKey, knows),
  writeClipboard: (t) => native.writeClipboard(t),
  files: {
    enabled: () => native.filesEnabled(),
    accept: (name, size, from) => saveFile(native.files, name, size, from),
    pick: async (to) => (await native.pickFiles(to.id, to.name))?.map((f) => chosenFile(native.files, f)) ?? null,
  },
};

const client = new LRemoteClient({ store: new IndexedDbStore('lremote', 'noidesk'), role: 'host' });
const agent = new HostAgent(client, bridge, { platform: /Mac/.test(navigator.platform) ? 'mac' : /Win/.test(navigator.platform) ? 'windows' : 'linux', door: doorOf(native) });
// For the tests.
(window as unknown as { agent: HostAgent }).agent = agent;
native.onStop((id) => agent.stop('host-stopped', id));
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

client.on('alert', (a) => {
  // A device that asks to join is announced above.
  if (a.kind === 'device.requested') return;
  const { title, body } = alertText(a);
  native.alert(title, body);
});

let tries = 0;
async function boot(): Promise<void> {
  try {
    const me = await client.restore();
    if (me?.device.status === 'approved') client.connect();
    // Approved from another device, while no window of this app was there to notice.
    else if (me) setTimeout(() => void boot(), 30_000);
    report();
  } catch (e) {
    report();
    console.warn('start:', e instanceof Error ? e.message : e);
    // Offline at start-up, or the store is still held by the version that is just being closed: keep trying until it
    // works. Only a key that was refused is gone for good, and then the window signs in again and starts this anew.
    // After two minutes it is something else than a restart or an update, so ask less often.
    if (!(e instanceof ApiError && e.code === 'revoked')) setTimeout(() => void boot(), ++tries > 24 ? 30_000 : 5000);
  }
}
void boot();
