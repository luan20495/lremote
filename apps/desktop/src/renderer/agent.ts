import { HostAgent, IndexedDbStore, LRemoteClient, type Consent, type DisplayInfo, type HostBridge, type InputEvent } from '@lremote/core';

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
  writeClipboard(t: string): void;
  state(s: { signedIn: boolean; link: string }): void;
  pending(name: string): void;
  onStop(fn: () => void): void;
  onClip(fn: (t: string) => void): void;
  onPermissions(fn: () => void): void;
  onResume(fn: () => void): void;
}
const native = (window as unknown as { host: Bridge }).host;

const bridge: HostBridge = {
  async displays() {
    return (await native.displays()).map(({ sourceId: _s, ...d }) => d);
  },
  async capture(displayId, fps) {
    const d = (await native.displays()).find((x) => x.id === displayId);
    if (!d) throw new Error('cannot capture the display');
    return navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: d.sourceId, maxFrameRate: fps, maxWidth: 7680, maxHeight: 4320 } } as MediaTrackConstraints,
    });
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
};

const client = new LRemoteClient({ store: new IndexedDbStore('lremote', 'noidesk'), role: 'host' });
const agent = new HostAgent(client, bridge, { platform: /Mac/.test(navigator.platform) ? 'mac' : /Win/.test(navigator.platform) ? 'windows' : 'linux' });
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
