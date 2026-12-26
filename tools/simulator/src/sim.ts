import { ApiError, deviceCode, HostAgent, IndexedDbStore, LRemoteClient, SharedCapture, type Consent, type DisplayInfo, type HostBridge, type InputEvent, type Platform } from '@lremote/core';

const q = new URLSearchParams(location.search);
const get = (k: string) => q.get(k) ?? '';
const log = (kind: string, data?: unknown) => console.log(`SIM ${kind}${data === undefined ? '' : ` ${JSON.stringify(data)}`}`);

const DISPLAYS: DisplayInfo[] = [
  { id: 'sim-1', label: 'Display 1', width: 1280, height: 720, primary: true },
  { id: 'sim-2', label: 'Display 2', width: 1920, height: 1080, primary: false },
];
const COLORS: Record<string, string> = { 'sim-1': '#1d4ed8', 'sim-2': '#15803d' };

const canvas = document.getElementById('screen') as HTMLCanvasElement;
const g = canvas.getContext('2d')!;
let shown = DISPLAYS[0]!;
/** Who controls it, by session, and what each of them holds down. */
const seats = new Map<string, { name: string; keys: Set<string>; buttons: Set<number> }>();
const controlled = () => [...seats.values()].map((s) => s.name).join(' + ') || null;
const held = <T>(of: (s: { keys: Set<string>; buttons: Set<number> }) => Set<T>) => [...new Set([...seats.values()].flatMap((s) => [...of(s)]))];
let text = '';
let clip = '';
let cursor = { x: 0.5, y: 0.5 };
let clicks = 0;
let scroll = 0;

let film: OffscreenCanvas[] = [];
function filmPicture(w: number, h: number, t: number): OffscreenCanvas {
  const c = new OffscreenCanvas(w, h);
  const g = c.getContext('2d')!;
  for (let i = 0; i < 14; i++) {
    const [x, y, r] = [w * (0.5 + 0.5 * Math.sin(t * 0.7 + i * 1.7)), h * (0.5 + 0.5 * Math.cos(t * 0.9 + i * 2.3)), h * (0.25 + 0.1 * Math.sin(t + i))];
    const s = g.createRadialGradient(x, y, 0, x, y, r);
    s.addColorStop(0, `hsl(${(i * 47 + t * 40) % 360} 80% 55%)`);
    s.addColorStop(1, `hsl(${(i * 47 + t * 40) % 360} 80% 55% / 0)`);
    g.fillStyle = s;
    g.fillRect(0, 0, w, h);
  }
  for (let i = 0; i < 9000; i++) {
    g.fillStyle = `rgb(255 255 255 / ${Math.random() * 0.25})`;
    g.fillRect(Math.random() * w, Math.random() * h, 3, 3);
  }
  return c;
}

/** A terminal over a background picture: some lines at once every few seconds, a line that keeps turning, and rest in between. */
const printed = { lines: 0, left: 0, next: 0, turn: 0 };
function terminal(): boolean {
  const now = performance.now();
  if (now > printed.next && !printed.left) printed.left = 24;
  const turn = Math.floor(now / 120);
  if (!printed.left && turn === printed.turn) return false;
  if (printed.left) {
    printed.lines++;
    if (!--printed.left) printed.next = now + 2500 + Math.random() * 2500;
  }
  printed.turn = turn;
  return true;
}
let wall: OffscreenCanvas | null = null;
function drawTerminal(w: number, h: number): void {
  if (wall?.width !== w || wall.height !== h) wall = filmPicture(w, h, 3);
  g.globalAlpha = 0.25;
  g.fillStyle = '#000';
  g.fillRect(0, 0, w, h);
  g.drawImage(wall, 0, 0);
  g.globalAlpha = 1;
  g.fillStyle = 'rgb(20 24 28 / 0.75)';
  g.fillRect(0, 0, w, h);
  g.font = '16px monospace';
  g.fillStyle = '#d6dde4';
  const rows = Math.floor((h - 90) / 20);
  for (let y = 0; y < rows - 1; y++) {
    const n = printed.lines + y;
    g.fillText(`${((n * 2654435761) % 4294967296).toString(36)} ${((n * 40503) % 65536).toString(36)} ok `.repeat(1 + (n * 7) % 7), 24, 40 + y * 20);
  }
  g.fillText(`${'|/-\\'[printed.turn % 4]} working, ${printed.turn} steps`, 24, 40 + (rows - 1) * 20);
}

/** A desktop on which every press opens or closes a window full of text, with a yellow corner that shows when all of it has arrived. */
let opened = 0;
function drawWindow(w: number, h: number): void {
  if (wall?.width !== w || wall.height !== h) wall = filmPicture(w, h, 3);
  g.drawImage(wall, 0, 0);
  if (!(opened % 2)) return;
  const [x, y, ww, wh] = [w * 0.1, h * 0.08, w * 0.8, h * 0.84];
  g.fillStyle = '#f8fafc';
  g.fillRect(x, y, ww, wh);
  g.font = '15px system-ui';
  g.fillStyle = '#1e293b';
  for (let i = 0; i * 21 < wh - 60; i++) g.fillText(`${(((i + opened * 50) * 2654435761) % 4294967296).toString(36)} `.repeat(3 + ((i * 7) % 14)), x + 20, y + 40 + i * 21, ww - 40);
  g.fillStyle = '#facc15';
  g.fillRect(x + ww - 90, y + wh - 90, 80, 80);
}

/** For tests: a screen on which nothing changes, not even the clock. */
let frozen = false;
function draw(): void {
  if (frozen || (get('motion') === 'terminal' && !terminal())) return;
  if (canvas.width !== shown.width) [canvas.width, canvas.height] = [shown.width, shown.height];
  const { width: w, height: h } = canvas;
  g.fillStyle = COLORS[shown.id]!;
  g.fillRect(0, 0, w, h);
  g.fillStyle = '#fff';
  g.font = '28px system-ui';
  g.fillText(`${get('name')} · ${shown.label} · ${w}×${h}`, 40, 60);
  g.font = '22px system-ui';
  const lines = [
    controlled() ? `Controlled by ${controlled()}` : 'No session',
    `Typed: ${text.slice(-60)}`, `Clicks: ${clicks}   Scroll: ${Math.round(scroll)}`,
    `Held keys: ${held((s) => s.keys).join(' ')}   Held buttons: ${held((s) => s.buttons).join(' ')}`,
    `Clipboard: ${clip.slice(0, 60)}`, `Clock: ${Math.floor(Date.now() / (get('motion') === 'still' ? 1000 : 1)) % 100_000}`,
  ];
  lines.forEach((l, i) => g.fillText(l, 40, 130 + i * 44));
  if (get('motion') === 'still') {
    // A page of text on which one line changes a second, captured the way Windows does: a picture only after a change.
    g.font = '15px monospace';
    g.fillStyle = '#0f172a';
    g.fillRect(40, 370, w * 0.7, h - 400);
    g.fillStyle = '#e2e8f0';
    const n = Math.floor(Date.now() / 1000);
    for (let y = 0; y * 20 < h - 400; y++) g.fillText(`${y}  ${((y ? y : n) * 2654435761 % 4294967296).toString(36).repeat(9)}`, 50, 390 + y * 20);
  }
  if (get('motion') === '1') {
    // Like scrolling a page full of text, the hardest everyday content to compress.
    g.font = '15px monospace';
    const top = Math.floor(performance.now() / 4) % 20;
    const first = Math.floor(performance.now() / 4 / 20);
    g.fillStyle = '#0f172a';
    g.fillRect(40, 370, w * 0.7, h - 400);
    g.save();
    g.beginPath();
    g.rect(40, 370, w * 0.7, h - 400);
    g.clip();
    g.fillStyle = '#e2e8f0';
    for (let y = 0; y * 20 < h - 380; y++) g.fillText(`${first + y}  ${((first + y) * 2654435761 % 4294967296).toString(36).repeat(9)}`, 50, 390 + y * 20 - top);
    g.restore();
  }
  if (get('motion') === 'video') {
    // Like a film in a window: soft shapes that drift, turn and change colour, with grain. Drawn once and then repeated,
    // to and fro, so that drawing leaves the processor to the encoder.
    const [vw, vh] = [Math.round(w * 0.7), h - 400];
    if (film[0]?.width !== vw) film = Array.from({ length: 30 }, (_, i) => filmPicture(vw, vh, i / 60));
    const i = Math.floor(performance.now() / 1000 * 60) % 58;
    g.drawImage(film[i < 30 ? i : 58 - i]!, 40, 370);
  }
  if (get('motion') === 'terminal') drawTerminal(w, h);
  if (get('motion') === 'window') drawWindow(w, h);
  if (get('stamp')) {
    // The time this was drawn, as 16 black or white squares, so that a test can tell how old a picture is when it arrives.
    const now = Date.now();
    for (let i = 0; i < 16; i++) {
      g.fillStyle = (now >> i) & 1 ? '#fff' : '#000';
      g.fillRect(i * 48, h - 48, 48, 48);
    }
  }
  g.beginPath();
  g.arc(cursor.x * w, cursor.y * h, 12, 0, 7);
  g.fillStyle = held((s) => s.buttons).length ? '#facc15' : '#ef4444';
  g.fill();
}
if (get('motion') !== 'still') setInterval(draw, 1000 / 60);
else setInterval(() => (draw(), captured?.requestFrame()), 1000);
let captured: CanvasCaptureMediaStreamTrack | null = null;
draw();

function apply(id: string, e: InputEvent): void {
  const seat = seats.get(id);
  if (!seat) return;
  const { keys, buttons } = seat;
  if (e.t === 'm' || e.t === 'b') cursor = { x: e.x, y: e.y };
  if (e.t === 'b') {
    if (e.d) {
      buttons.add(e.b);
      opened++;
    }
    else if (buttons.delete(e.b)) clicks++;
  } else if (e.t === 'w') scroll += e.dy;
  else if (e.t === 'x') text += e.s;
  else if (e.t === 'k') {
    if (e.d) keys.add(e.c);
    else keys.delete(e.c);
    if (e.d && /^Key.$/.test(e.c)) text += keys.has('ShiftLeft') ? e.c[3] : e.c[3]!.toLowerCase();
    if (e.d && e.c === 'Space') text += ' ';
    if (e.d && e.c === 'Backspace') text = text.slice(0, -1);
  } else if (e.t === 'r') {
    keys.clear();
    buttons.clear();
  }
  if (e.t !== 'm') log('input', e);
  if (captured && e.t !== 'm') {
    draw();
    captured.requestFrame();
  }
}

const screens = new SharedCapture(async (_id, fps) => {
  if (get('motion') !== 'still' && get('motion') !== 'window') return canvas.captureStream(fps);
  const stream = canvas.captureStream(0);
  captured = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack;
  draw();
  captured.requestFrame();
  return stream;
});

const bridge: HostBridge = {
  displays: async () => DISPLAYS,
  async consent(p): Promise<Consent> {
    log('consent', p);
    const mode = get('consent');
    return mode === 'denied' || mode === 'timeout' ? mode : 'yes';
  },
  seat: ({ id, name }) => ({
    async capture(displayId, fps) {
      if (get('consent') === 'no-permission') throw new Error('simulated missing permission');
      // There is one canvas, so everyone sees the display chosen last.
      shown = DISPLAYS.find((d) => d.id === displayId)!;
      draw();
      return screens.get(displayId, fps);
    },
    async begin(displayId) {
      seats.set(id, { name, keys: new Set(), buttons: new Set() });
      log('begin', { name, displayId });
    },
    async setDisplay(displayId) {
      log('display', displayId);
    },
    async end() {
      if (seats.delete(id)) log('end', { name });
    },
    input: (events) => events.forEach((e) => apply(id, e)),
  }),
  canInput: async () => true,
  asksWho: async (key, knows) => { if (knows) answers.add(key); return asksWho && (knows || answers.has(key)); },
  clipboardEnabled: async () => true,
  writeClipboard(t) {
    clip = t;
    log('clipboard', t.length > 1000 ? `${t.length} letters` : t);
  },
  files: {
    enabled: async () => takesFiles,
    async accept(name, size) {
      const parts: Uint8Array<ArrayBuffer>[] = [];
      return {
        write: async (d) => void parts.push(d.slice()),
        finish: async () => {
          received.push({ name, size, sum: sumOf(new Uint8Array(await new Blob(parts).arrayBuffer())) });
          log('file', name);
        },
        abort: () => log('file aborted', name),
        show: () => log('show', name),
      };
    },
    // The person over there always chooses the same one.
    pick: async () => [{ name: 'từ máy kia.bin', size: 300_000, read: async (at, length) => testBytes(300_000).slice(at, at + length) }],
  },
};
let asksWho = false;
const answers = new Set<string>();
/** For tests of files. */
let takesFiles = true;
const received: { name: string; size: number; sum: number }[] = [];
const testBytes = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 7 + (i >> 9)) & 255);
const sumOf = (b: Uint8Array) => b.reduce((n, x) => (n * 31 + x) >>> 0, 0);

const client = new LRemoteClient({ store: new IndexedDbStore('lremote-sim'), role: 'host' });
/** e2e/net/lab.mjs answers for the router. */
const lab = window as unknown as { labOpenDoor?(mine: { address: string; port: number }[]): Promise<{ address: string; port: number; inner: number } | null>; labCloseDoor(inner: number): void };
const agent = new HostAgent(client, bridge, {
  platform: get('platform'),
  door: async (mine) => {
    const d = await lab.labOpenDoor?.(mine);
    return d ? { address: d.address, port: d.port, close: () => lab.labCloseDoor(d.inner) } : null;
  },
});
Object.assign(window, { sim: { client, password: get('password'), agent, received, testBytes, sumOf, askWho: (on: boolean) => { asksWho = on; answers.clear(); }, takeFiles: (on: boolean) => { takesFiles = on; void agent.refreshInfo(); }, freeze: (on: boolean) => (frozen = on), state: () => ({ text, clip, cursor, clicks, scroll, keys: held((s) => s.keys), buttons: held((s) => s.buttons), shown: shown.id, controlled: controlled() }) } });

async function signIn(): Promise<void> {
  try {
    if (await client.restore()) return;
  } catch (e) {
    if (!(e instanceof ApiError) || e.code !== 'revoked') throw e;
  }
  const p = { serverUrl: get('server'), email: get('email'), password: get('password'), name: get('name'), platform: get('platform') as Platform, canHost: true, signupCode: get('signup') };
  try {
    await client.register(p);
  } catch (e) {
    if (!(e instanceof ApiError) || !['email_taken', 'signup_closed'].includes(e.code)) throw e;
    await client.login(p);
    log('pending', { code: await deviceCode(client.identity!.publicKey), note: 'Approve the simulator from another device' });
  }
}

async function approveAll(): Promise<void> {
  if (get('approve') !== 'auto' || client.me?.device.status !== 'approved') return;
  for (const d of await client.devices()) {
    if (d.status !== 'pending') continue;
    log('approve', { name: d.name, code: await deviceCode(d.publicKey) });
    await client.approve(d, get('password')).catch(() => undefined);
  }
}

try {
  await signIn();
  client.on('devices', () => void approveAll().catch(() => undefined));
  client.connect();
  log('ready', { email: get('email'), password: get('password'), deviceId: client.identity!.deviceId });
} catch (e) {
  log('error', String(e));
}
