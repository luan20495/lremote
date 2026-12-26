import {
  MAX_CLIPBOARD, parseObject, GuardedInput, isKey, KeyMapper, SignalSigner, SignalVerifier, whoChallenge,
  type DeviceView, type DisplayInfo, type HostControl, type InputEvent, type MouseButton, type Pace, type QualityMode, type ServerMessage, type SignalPayload, type ViewerControl, type WhoAnswer,
} from '@lremote/protocol';
import type { LRemoteClient } from './client.js';
import { Door, type AskDoor } from './door.js';
import { Emitter } from './emitter.js';
import { FileLink, FileRefusal, type FileSink, WantedFiles } from './file-link.js';
import { LinkStatsReader, type LinkStats } from './link-stats.js';
import { goesDirectly, hasRelay, ReachReader } from './route.js';

/** waiting: calling the other machine, which may be asking the person there. */
export type ViewerState = 'waiting' | 'connecting' | 'connected' | 'unstable' | 'ended';

export interface HostInfo {
  name: string;
  platform: string;
  displays: DisplayInfo[];
  active: string;
  clipboard: boolean;
  /** false: the other machine has not granted control, so this is view-only. */
  canInput: boolean;
  /** The other machine is at its lock screen; there may be no picture or no way to type. */
  locked?: boolean;
  /** The window in use runs as administrator, so Windows drops clicks and keys for it. */
  refused?: boolean;
}

interface Events {
  /** `cause` says more than `reason` where this side knows it; both go into reasonText(). */
  state: { state: ViewerState; reason?: string; cause?: string };
  stream: MediaStream;
  info: HostInfo;
  clipboard: string;
  /** Something was copied over there that is too long to come here. In characters. */
  clipboardLong: number;
  /** The way for files is there. Machines before 0.1.17 have none. */
  files: FileLink;
  stats: LinkStats;
  /** The remote pointer changed shape; null when it is hidden there. Only with `drawCursor`. */
  cursor: CursorShape | null;
}

export interface CursorShape {
  /** data: URL of a PNG. */
  url: string;
  /** The point that clicks, in pixels of the picture. */
  x: number;
  y: number;
  /** Pixels per point, for sharp displays. */
  scale: number;
}

/** How long to go on asking for a machine that is off the link. */
const COMING_BACK_MS = 15_000;

/**
 * The machines whose last session the person here ended. Without a network the other machine does not hear of that and would
 * let this device return without a question, so the next request says so. Kept where a page that is loaded again finds it.
 */
const left = {
  key: 'lremote-left',
  all(): string[] {
    try {
      const v: unknown = JSON.parse(localStorage.getItem(this.key) ?? '[]');
      return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
    } catch {
      return this.kept;
    }
  },
  kept: [] as string[],
  put(ids: string[]): void {
    this.kept = ids.slice(-100);
    try {
      localStorage.setItem(this.key, JSON.stringify(this.kept));
    } catch {
      // No such storage here: then for as long as this runs.
    }
  },
  has(id: string): boolean { return this.all().includes(id); },
  add(id: string): void { if (!this.has(id)) this.put([...this.all(), id]); },
  delete(id: string): void { if (this.has(id)) this.put(this.all().filter((x) => x !== id)); },
};

/** One control session, seen from the controlling side. */
export class ViewerSession extends Emitter<Events> {
  readonly id = crypto.randomUUID();
  state: ViewerState = 'waiting';
  info: HostInfo | null = null;
  /** Swap Cmd and Ctrl when the two systems differ. */
  swapModifiers = true;
  private readonly keys = new KeyMapper();
  private pc: RTCPeerConnection | null = null;
  private input: RTCDataChannel | null = null;
  private moves: RTCDataChannel | null = null;
  private control: RTCDataChannel | null = null;
  files: FileLink | null = null;
  private signer!: SignalSigner;
  private verifier!: SignalVerifier;
  private pendingIce: RTCIceCandidateInit[] = [];
  private n = 0;
  private lastMove: { x: number; y: number } | null = null;
  private moveTimer: ReturnType<typeof setTimeout> | null = null;
  private statsTimer?: ReturnType<typeof setInterval>;
  private failTimer?: ReturnType<typeof setTimeout>;
  private worked = false;
  private relayOffered = false;
  private relaySpent = false;
  private movedAt = 0;
  private readonly reader = new LinkStatsReader();
  /** Which ways in each machine has, to explain why there is no direct route. */
  private readonly reach = { mine: new ReachReader(), theirs: new ReachReader() };
  private saidRelay: boolean | null = null;
  private readonly door: Door;
  private doorTimer?: ReturnType<typeof setInterval>;
  /**
   * Milliseconds without mouse or keyboard after which the other machine sends only a few pictures a second, and none
   * while this page is hidden. null: never. The first input brings everything back.
   */
  restAfter: number | null = null;
  private pace: Pace = 'full';
  private paceSaidAt = 0;
  private usedAt = performance.now();
  private hostStats: Extract<HostControl, { t: 'stats' }> | null = null;
  private off: () => void = () => {};
  private offNet: () => void = () => {};
  private readonly shapes = new Map<string, CursorShape>();
  private hz: number | null = null;
  private fast = false;
  private settle?: ReturnType<typeof setTimeout>;
  private heardAt = 0;
  private lastReroute = 0;
  private heartTimer?: ReturnType<typeof setInterval>;
  private rerouteTimer?: ReturnType<typeof setInterval>;
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly client: LRemoteClient,
    readonly host: DeviceView,
    private readonly opts: { viewerIsMac: boolean; rtc?: RTCConfiguration; /** See door.ts. */ door?: AskDoor; /** This app shows the remote pointer's shape itself, see the `cursor` event. */ drawCursor?: boolean; /** Where a file goes that the person chose over there. Without it this app only sends. */ takeFile?(name: string, size: number): Promise<FileSink>; /** The other machine asks who is there, see who.ts in the protocol package. For a password call `client.confirmSession()` first. `challenge` is what a passkey signs. null: the person does not want to. */ whoIsThere?(session: ViewerSession, challenge: string): Promise<WhoAnswer | null> },
  ) {
    super();
    this.door = new Door(opts.door, (candidate) => void this.signal({ kind: 'ice', candidate }).catch(() => undefined));
  }

  async start(): Promise<void> {
    const id = this.client.identity!;
    const list = await this.client.devices();
    const host = list.find((d) => d.id === this.host.id);
    if (!host || !(await this.client.trusts(host.id, list))) return this.finish('host-untrusted');
    this.signer = new SignalSigner(id.privateKey, this.id, id.deviceId, host.id);
    this.hostKey = host.publicKey;
    this.verifier = new SignalVerifier(host.publicKey, this.id, host.id, id.deviceId);
    this.off = this.client.on('message', (m) => {
      this.chain = this.chain.then(() => this.onMessage(m)).catch((e: unknown) => {
        console.error('viewer:', e);
        this.end('bad-signature');
      });
    });
    this.client.keep(this.id, true);
    this.offNet = this.client.on('network', () => this.reroute());
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.keepPace);
    this.emit('state', { state: 'waiting' });
    this.startedAt = performance.now();
    await this.ask();
  }
  private startedAt = 0;
  private async ask(): Promise<void> {
    this.client.send({ t: 'session.open', sessionId: this.id, hostId: this.host.id });
    await this.signal({ kind: 'request', name: this.client.me?.device.name ?? '', ...(this.opts.whoIsThere ? { who: true as const } : {}), ...(left.has(this.host.id) ? { fresh: true as const } : {}) });
  }

  private async signal(p: SignalPayload): Promise<void> {
    this.client.send({ t: 'signal', sessionId: this.id, ...(await this.signer.seal(p)) });
  }

  private async onMessage(m: ServerMessage): Promise<void> {
    if (this.state === 'ended' || !('sessionId' in m) || m.sessionId !== this.id) return;
    if (m.t === 'error') {
      // It is probably on its way back, after a restart of its app or of the server for example, or nobody could have pressed the button.
      if (m.code !== 'host_offline' || this.pc || performance.now() - this.startedAt > COMING_BACK_MS) return this.finish(m.code);
      setTimeout(() => void (this.state !== 'ended' && this.ask().catch(() => undefined)), 1000);
      return;
    }
    if (m.t === 'session.ended') {
      // Losing the server link does not end a session that runs directly between the two machines.
      if (m.reason === 'disconnected' && this.pc?.connectionState === 'connected') return;
      return this.finish(m.reason);
    }
    if (m.t !== 'signal') return;
    const p = await this.verifier.open(m.body, m.sig);
    if (p.kind === 'offer') await this.onOffer(p.sdp, p.n);
    else if (p.kind === 'who') void this.answerWho(p.nonce).catch((e: unknown) => {
      console.warn('who is there:', e);
      this.end('who-refused');
    });
    else if (p.kind === 'ice' && p.candidate) {
      this.reach.theirs.add((p.candidate as RTCIceCandidateInit).candidate);
      if (this.pc?.remoteDescription) await this.pc.addIceCandidate(p.candidate as RTCIceCandidateInit).catch(() => undefined);
      else this.pendingIce.push(p.candidate as RTCIceCandidateInit);
    }
  }

  private async answerWho(nonce: string): Promise<void> {
    const answer = await this.opts.whoIsThere?.(this, await whoChallenge(nonce, this.id, this.hostKey));
    if (this.state === 'ended') return;
    if (!answer) return this.end('viewer-ended');
    // The server tells the other machine about a password.
    if (answer.by !== 'password') await this.signal({ kind: 'me', nonce, answer });
  }

  /** Asks the other machine to find a new route. Picture and keys keep using the old route until then. */
  private reroute(): void {
    if (!this.pc || this.state === 'ended' || performance.now() - this.lastReroute < 6000) return;
    this.lastReroute = performance.now();
    this.client.probe();
    void this.signal({ kind: 'restart' }).catch(() => undefined);
  }

  private async onOffer(sdp: string, n?: number): Promise<void> {
    if (!this.pc) {
      let ice: Awaited<ReturnType<LRemoteClient['ice']>>;
      try {
        ice = await this.client.ice();
      } catch (e) {
        // The server was out of reach for a moment. That says nothing about the other machine, and is worth another try.
        console.warn('ice:', e);
        return this.end('disconnected');
      }
      const { iceServers, relayLeft } = ice;
      // Someone pressed stop in the meantime.
      if ((this.state as ViewerState) === 'ended') return;
      this.relaySpent = relayLeft === 0;
      this.relayOffered = hasRelay(iceServers) || hasRelay(this.opts.rtc?.iceServers);
      const pc = (this.pc = new RTCPeerConnection({ iceServers, ...this.opts.rtc }));
      this.set('connecting');
      pc.onicecandidate = (e) => {
        if (!e.candidate) return;
        this.reach.mine.add(e.candidate.candidate);
        this.door.add(e.candidate.toJSON());
        void this.signal({ kind: 'ice', candidate: e.candidate.toJSON() });
      };
      pc.ontrack = (e) => {
        // No buffering: for remote control a fresh frame matters more than a smooth one.
        if ('jitterBufferTarget' in e.receiver) (e.receiver as { jitterBufferTarget: number | null }).jitterBufferTarget = 0;
        this.emit('stream', e.streams[0] ?? new MediaStream([e.track]));
      };
      pc.ondatachannel = (e) => this.onChannel(e.channel);
      pc.onconnectionstatechange = () => this.onConnection(pc.connectionState);
      if (this.opts.door) this.doorTimer = setInterval(() => void goesDirectly(pc, null).then((yes) => this.door.look(yes), () => undefined), 1000);
    }
    // The search for a route starts anew, on both sides.
    this.reach.mine.clear();
    this.reach.theirs.clear();
    await this.pc.setRemoteDescription({ type: 'offer', sdp });
    for (const c of this.pendingIce.splice(0)) await this.pc.addIceCandidate(c);
    await this.pc.setLocalDescription();
    await this.signal({ kind: 'answer', sdp: this.pc.localDescription!.sdp, ...(n === undefined ? {} : { n }) });
  }

  private onConnection(s: RTCPeerConnectionState): void {
    if (s === 'connected') {
      clearTimeout(this.failTimer);
      clearInterval(this.rerouteTimer);
      this.failTimer = this.rerouteTimer = undefined;
      this.worked = true;
      left.delete(this.host.id);
      this.set('connected');
      this.statsTimer ??= setInterval(() => void this.stats(), 1000);
    } else if ((s === 'disconnected' || s === 'failed') && this.state !== 'ended') {
      if (this.state === 'connecting' && s === 'failed') return this.end('link-failed');
      this.set('unstable');
      this.failTimer ??= setTimeout(() => this.end('link-failed'), 45_000);
      this.rerouteTimer ??= setInterval(() => this.reroute(), 5000);
      this.reroute();
    }
  }

  private onChannel(ch: RTCDataChannel): void {
    if (ch.label === 'input') this.input = ch;
    else if (ch.label === 'moves') {
      this.moves = ch;
      ch.onmessage = () => {
        this.heardAt = performance.now();
        this.heartTimer ??= setInterval(() => {
          if (performance.now() - this.heardAt > 1000) this.reroute();
        }, 300);
      };
    }
    else if (ch.label === 'files') {
      const take = this.opts.takeFile;
      const files = (this.files = new FileLink(ch, {
        files: () => !!take,
        texts: () => true,
        // Only what this side asked for, so that a machine that was taken over cannot leave files here.
        accept: async (name, size) => {
          const sink = take && (await this.wanted.take(() => take(name, size)));
          if (!sink) throw new FileRefusal('unwanted');
          return sink;
        },
      }));
      files.on('answer', (a) => this.wanted.answered(a.count));
      files.on('text', (t) => this.emit('clipboard', t));
      this.emit('files', files);
    } else if (ch.label === 'control') {
      this.control = ch;
      ch.onmessage = (e) => {
        const m = parseObject(e.data) as HostControl | null;
        if (m?.t === 'info') {
          if (!this.info) this.sendView();
          this.info = m;
          this.emit('info', m);
        } else if (m?.t === 'stats') this.hostStats = m;
        else if (m?.t === 'cursor') this.onCursor(m);
        else if (m?.t === 'guard') void this.onGuard(m).catch((x: unknown) => console.warn('guard:', x));
        else if (m?.t === 'clip-long' && typeof m.length === 'number') this.emit('clipboardLong', m.length);
        else if (m?.t === 'clip' && typeof m.text === 'string' && m.text.length <= MAX_CLIPBOARD) this.emit('clipboard', m.text);
      };
    }
  }

  /** Pictures per second of the display this session is shown on. The other machine sends no more than it can use. */
  setRefreshRate(hz: number): void {
    if (this.hz === hz) return;
    this.hz = hz;
    if (this.info) this.sendView();
  }
  private sendView(): void {
    if (this.control?.readyState !== 'open' || (this.hz === null && !this.opts.drawCursor)) return;
    this.control.send(JSON.stringify({ t: 'view', ...(this.hz === null ? {} : { hz: this.hz }), ...(this.opts.drawCursor ? { cursor: true } : {}) } satisfies ViewerControl));
  }

  /** Asks for as many pictures as somebody can use. */
  private readonly keepPace = (): void => {
    const idle = performance.now() - this.usedAt;
    const pace = this.restAfter === null ? 'full' : typeof document !== 'undefined' && document.hidden ? 'none' : idle > this.restAfter ? 'slow' : 'full';
    // Said again now and then: an input that was still on its way may have ended the pause over there.
    if (pace === this.pace && (pace === 'full' || performance.now() - this.paceSaidAt < 10_000)) return;
    this.pace = pace;
    this.paceSaidAt = performance.now();
    this.ctl({ t: 'view', pace });
  };

  /** The remote pointer's shape now, see the `cursor` event. */
  cursor: CursorShape | null = null;
  private onCursor(m: Extract<HostControl, { t: 'cursor' }>): void {
    if (typeof m.id !== 'string') return this.emit('cursor', (this.cursor = null));
    if (typeof m.png === 'string' && m.png.length < 400_000 && /^[A-Za-z0-9+/=]+$/.test(m.png)) {
      const n = (v: unknown, or: number) => (typeof v === 'number' && Number.isFinite(v) ? v : or);
      if (this.shapes.size > 200) this.shapes.clear();
      this.shapes.set(m.id, { url: `data:image/png;base64,${m.png}`, x: Math.max(0, n(m.x, 0)), y: Math.max(0, n(m.y, 0)), scale: Math.max(0.5, Math.min(8, n(m.scale, 1))) });
    }
    const shape = this.shapes.get(m.id);
    if (shape) this.emit('cursor', (this.cursor = shape));
  }

  private set(state: ViewerState, reason?: string, cause?: string): void {
    if (this.state === state || this.state === 'ended') return;
    this.state = state;
    this.emit('state', { state, ...(reason ? { reason } : {}), ...(cause ? { cause } : {}) });
  }

  // --- Control. x and y are within 0..1 of the display being viewed. ---

  private event(ch: RTCDataChannel | null, e: InputEvent): void {
    if (e.t !== 'r') {
      this.usedAt = performance.now();
      if (this.pace !== 'full') this.keepPace();
    }
    if (ch?.readyState !== 'open') return;
    const g = this.guard;
    if (!g) return ch.send(JSON.stringify(e));
    // One after the other, so that events leave in the order they happened.
    this.sealing = this.sealing.then(async () => {
      const sealed = await g.seal(e);
      if (sealed && ch.readyState === 'open' && this.guard === g) ch.send(sealed);
    }).catch((x: unknown) => console.warn('guard:', x));
  }

  /**
   * The other machine has a helper that can use administrator windows, and it takes events only from devices it knows.
   * If anything here fails, input keeps going the ordinary way.
   */
  private async onGuard(m: Extract<HostControl, { t: 'guard' }>): Promise<void> {
    if ('on' in m) {
      // What is held down was pressed the ordinary way, so it has to be let go that way too.
      if (m.on === true && this.offered) this.releaseAll();
      this.guard = m.on === true ? this.offered : null;
      this.offered = null;
      return;
    }
    if (!isKey(m.key)) return;
    this.guard = null;
    this.offered = await GuardedInput.create(this.client.identity!.privateKey, this.hostKey, m.key);
    this.ctl({ t: 'guard', ...this.offered.grant });
  }
  private guard: GuardedInput | null = null;
  private offered: GuardedInput | null = null;
  /** Checked against the chain of trust in start(). */
  private hostKey = '';
  private sealing: Promise<void> = Promise.resolve();
  /** Whether the events reach windows with administrator rights too. */
  get reachesAdministrator(): boolean {
    return this.guard !== null;
  }

  move(x: number, y: number): void {
    this.lastMove = { x: clamp(x), y: clamp(y) };
    if (this.moveTimer) return;
    // The first one goes out at once; bursts after that are merged to about 250 per second, or 125 over the internet.
    const wait = this.movedAt + (this.fast ? 4 : 8) - performance.now();
    if (wait <= 0) return this.flushMove();
    this.moveTimer = setTimeout(() => {
      this.moveTimer = null;
      this.flushMove();
    }, wait);
  }
  private flushMove(): void {
    const p = this.lastMove;
    this.lastMove = null;
    this.movedAt = performance.now();
    if (!p) return;
    if ((this.moves?.bufferedAmount ?? 0) < 32_768) this.event(this.moves, { t: 'm', n: ++this.n, ...p });
    // Moves may get lost. Repeat the last one once the pointer rests, or it would rest in the wrong place over there.
    clearTimeout(this.settle);
    this.settle = setTimeout(() => this.event(this.moves, { t: 'm', n: ++this.n, ...p }), 60);
  }
  button(b: MouseButton, down: boolean, x: number, y: number): void {
    this.lastMove = null;
    clearTimeout(this.settle);
    this.event(this.input, { t: 'b', n: ++this.n, b, d: down, x: clamp(x), y: clamp(y) });
  }
  click(x: number, y: number, b: MouseButton = 0): void {
    this.button(b, true, x, y);
    this.button(b, false, x, y);
  }
  /** In pixels; positive scrolls down or right, like WheelEvent. `steps`: a wheel that turns in steps of 100. */
  wheel(dx: number, dy: number, steps = false): void {
    if (dx || dy) this.event(this.input, { t: 'w', n: ++this.n, dx: wide(dx), dy: wide(dy), ...(steps ? { s: true } : {}) });
  }
  /** Pinching on a trackpad; negative zooms in. */
  pinch(d: number): void {
    if (d) this.event(this.input, { t: 'z', n: ++this.n, d: wide(d) });
  }
  /** `code` is KeyboardEvent.code. */
  key(code: string, down: boolean): void {
    const keys = this.swapModifiers ? this.keys.map(code, down, this.opts.viewerIsMac, this.info?.platform === 'mac') : [{ code, down }];
    for (const k of keys) this.event(this.input, { t: 'k', n: ++this.n, c: k.code, d: k.down });
  }
  combo(...codes: string[]): void {
    for (const c of codes) this.key(c, true);
    for (const c of [...codes].reverse()) this.key(c, false);
  }
  /** Types finished text, for example from a touch keyboard or a Vietnamese input method. */
  text(s: string): void {
    for (let i = 0; i < s.length; ) {
      let end = Math.min(i + 500, s.length);
      if (end < s.length && /[\uD800-\uDBFF]/.test(s[end - 1]!)) end--;
      this.event(this.input, { t: 'x', n: ++this.n, s: s.slice(i, end) });
      i = end;
    }
  }
  /** Releases every held key and button. Call when the window loses focus. */
  releaseAll(): void {
    this.keys.reset();
    this.event(this.input, { t: 'r', n: ++this.n });
  }

  private ctl(m: ViewerControl): void {
    if (this.control?.readyState === 'open') this.control.send(JSON.stringify(m));
  }
  setDisplay = (id: string) => this.ctl({ t: 'display', id });
  setQuality = (mode: QualityMode) => this.ctl({ t: 'quality', mode });
  /** False: too long, or the other machine's version takes less. */
  sendClipboard(text: string): boolean {
    if (this.control?.readyState !== 'open') return false;
    if (!fitsOneMessage(text, this.pc)) return this.files?.sendText(text) ?? false;
    this.ctl({ t: 'clip', text });
    return true;
  }
  private readonly wanted = new WantedFiles();
  /** Lets the person choose files over there, in a window they see in the picture. They come here one after the other. */
  askForFiles(): void {
    if (this.files) this.wanted.asked();
    this.files?.ask();
  }

  /** For whoever starts to listen in the middle of a second. */
  lastStats: LinkStats | null = null;
  private async stats(): Promise<void> {
    if (!this.pc) return;
    const out = this.reader.read(await this.pc.getStats(), this.hostStats);
    this.fast = out.network === 'lan';
    out.reach = { mine: this.reach.mine.reach, theirs: this.reach.theirs.reach };
    if (out.route && this.control?.readyState === 'open' && (out.route === 'relay') !== this.saidRelay) this.ctl({ t: 'view', relay: (this.saidRelay = out.route === 'relay') });
    this.keepPace();
    out.pace = this.pace;
    this.emit('stats', (this.lastStats = out));
  }

  /** By the person, unless a reason is given. Also after the session broke off, when they do not want it back. */
  end(reason = 'viewer-ended'): void {
    if (reason === 'viewer-ended' && !this.replaced) left.add(this.host.id);
    if (this.state === 'ended') return;
    this.releaseAll();
    this.client.send({ t: 'session.end', sessionId: this.id, reason });
    this.finish(reason);
  }

  /** This device has another session there, so closing this one says nothing about that. */
  private replaced = false;
  private finish(reason: string): void {
    if (this.state === 'ended') return;
    this.replaced = reason === 'replaced';
    // Say which side of the link broke: the way to the server, the way to the other machine, or a way that never existed.
    let cause: string | undefined;
    if (this.worked && (reason === 'disconnected' || reason === 'link-failed')) cause = this.client.link === 'online' ? 'lost' : 'offline';
    else if (reason === 'link-failed' && !this.relayOffered) cause = this.relaySpent ? 'relay-limit' : 'no-relay';
    this.off();
    this.offNet();
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.keepPace);
    this.files?.close();
    this.client.keep(this.id, false);
    clearInterval(this.statsTimer);
    clearInterval(this.doorTimer);
    this.door.close();
    clearInterval(this.rerouteTimer);
    clearInterval(this.heartTimer);
    clearTimeout(this.failTimer);
    if (this.moveTimer) clearTimeout(this.moveTimer);
    clearTimeout(this.settle);
    this.set('ended', reason, cause);
    // Give the channel time to send the final key releases.
    const pc = this.pc;
    setTimeout(() => pc?.close(), 100);
  }
}

/** Every engine takes 256 KB, one of them closes the channel when it gets more, and older versions of LRemote throw. */
const MAX_MESSAGE = 262_144;
export function fitsOneMessage(text: string, pc: RTCPeerConnection | null): boolean {
  if (text.length > MAX_CLIPBOARD) return false;
  const most = Math.min(pc?.sctp?.maxMessageSize || 65_536, MAX_MESSAGE);
  return text.length * 6 + 100 < most || new TextEncoder().encode(JSON.stringify(text)).length + 100 < most;
}

const clamp = (v: number) => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);
const wide = (v: number) => Math.max(-10_000, Math.min(10_000, v));
