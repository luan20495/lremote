import {
  checkPasskey, deviceCode, MAX_LONG_TEXT, newNonce, parseInput, parseViewerControl, SignalSigner, SignalVerifier, whoChallenge,
  type DeviceView, type HostControl, type ServerMessage, type SignalPayload, type WhoAnswer,
} from '@lremote/protocol';
import type { GuardNews, HostAgent, HostCursor, HostSeat } from './host.js';
import { HostVideo, startFast } from './host-video.js';
import { Door } from './door.js';
import { RelayCount } from './relay-count.js';
import { goesDirectly, hasRelay } from './route.js';
import type { StatsReport } from './rtc-stats.js';
import { FileLink } from './file-link.js';
import { fitsOneMessage } from './viewer.js';

/** While files are on their way through the relay, this part of the session's share is theirs, and more when the picture leaves some. */
const FILE_SHARE = 0.25;

/** Time to find one's glasses and type a password. */
const WHO_MS = 90_000;

/** Ends that nobody chose. Any other one, such as a press on stop while the link was down, means a new question next time. */
const BREAKS = new Set(['link-failed', 'disconnected', 'replaced', 'timeout']);

/** One session, seen from the machine being controlled: consent, the encrypted link and what the viewer sends. */
export class HostSession {
  private pc: RTCPeerConnection | null = null;
  private control: RTCDataChannel | null = null;
  /** @internal */
  files: FileLink | null = null;
  private signer!: SignalSigner;
  private verifier!: SignalVerifier;
  private readonly relay: RelayCount;
  /** @internal */
  readonly video: HostVideo;
  private seat: HostSeat | null = null;
  private readonly door: Door;
  private readonly inbox: ServerMessage[] = [];
  private chain: Promise<void> = Promise.resolve();
  private ready = false;
  private ended = false;
  /** Controls this machine now; its name is on the sign. */
  active = false;
  private lastN = 0;
  private sentShapes = new Set<string>();
  private pendingIce: RTCIceCandidateInit[] = [];
  private failTimer?: ReturnType<typeof setTimeout>;
  private lastClip: string | null = null;
  private statsTimer?: ReturnType<typeof setInterval>;
  private offerN = 0;
  private beat?: ReturnType<typeof setInterval>;
  private lastRestart = 0;
  private restartTimer?: ReturnType<typeof setInterval>;

  constructor(private readonly agent: HostAgent, readonly id: string, readonly peerId: string) {
    this.relay = new RelayCount(agent.relay);
    this.door = new Door(agent.opts.door, (candidate) => void this.signal({ kind: 'ice', candidate }));
    this.video = new HostVideo({
      capture: (display, fps) => this.seat!.capture(display, fps),
      second: async (display, fps) => (await this.seat?.second?.(display, fps)) ?? null,
      lost: () => this.end('no-permission'),
      like: () => agent.sessions.find((s) => s !== this && s.active && s.video.displayId === this.video.displayId && s.secure === this.secure)?.video ?? null,
      relayUse: () => agent.shareRelay(),
    });
  }

  get peerName(): string {
    return this.peer.name;
  }
  /** It was connected, and now nothing gets through. */
  get lost(): boolean {
    return !!this.statsTimer && this.pc?.connectionState !== 'connected';
  }

  push(m: ServerMessage): void {
    if (this.ready) this.enqueue(m);
    else this.inbox.push(m);
  }
  private enqueue(m: ServerMessage): void {
    this.chain = this.chain.then(() => this.onMessage(m)).catch((e: unknown) => {
      console.error('host:', e);
      this.end('bad-signature');
    });
  }

  async start(): Promise<void> {
    const { client } = this.agent;
    const me = client.identity!;
    try {
      const list = await client.devices();
      const peer = list.find((d) => d.id === this.peerId);
      // Do not believe the server: check the signature chain against the keys pinned on this machine.
      if (!peer || !(await client.trusts(peer.id, list))) return this.end('untrusted');
      this.signer = new SignalSigner(me.privateKey, this.id, me.deviceId, peer.id);
      this.verifier = new SignalVerifier(peer.publicKey, this.id, peer.id, me.deviceId);
      this.peer = peer;
      this.ready = true;
      for (const m of this.inbox.splice(0)) this.enqueue(m);
      this.failTimer = setTimeout(() => this.end('timeout'), 15_000);
    } catch (e) {
      console.error('host:', e);
      this.end('disconnected');
    }
  }
  private peer!: DeviceView;

  private async onMessage(m: ServerMessage): Promise<void> {
    if (this.ended) return;
    if (m.t === 'session.ended') {
      if (m.reason === 'disconnected' && this.pc?.connectionState === 'connected') return;
      // Only this side knows whether the same device took its own place.
      return this.close(m.reason === 'replaced' ? 'viewer-ended' : m.reason);
    }
    if (m.t === 'session.confirmed') return this.onWho?.(true);
    if (m.t !== 'signal') return;
    const p = await this.verifier.open(m.body, m.sig);
    if (p.kind === 'request' && !this.pc) {
      if (this.asked) return;
      this.asked = true;
      clearTimeout(this.failTimer);
      if (p.fresh === true) this.agent.askAgain(this.peerId);
      // Wait for people outside the queue, so a cancel from the other side still gets through.
      void this.whoIsThere(p.who === true).then((ok) => (ok ? this.accept() : undefined)).catch((e: unknown) => {
        console.error('host:', e);
        this.end('no-permission');
      });
    } else if (p.kind === 'me') {
      if (p.nonce === this.nonce) this.onWho?.(await this.believes(p.answer));
    } else if (p.kind === 'restart') {
      await this.restart();
    } else if (p.kind === 'answer' && this.pc) {
      // An answer to a negotiation that has already been replaced.
      if ((p.n !== undefined && p.n !== this.offerN) || this.pc.signalingState !== 'have-local-offer') return;
      await this.pc.setRemoteDescription({ type: 'answer', sdp: startFast(p.sdp) });
      for (const c of this.pendingIce.splice(0)) await this.pc.addIceCandidate(c).catch(() => undefined);
    } else if (p.kind === 'ice' && p.candidate) {
      // While a new answer is pending, this candidate belongs to that answer.
      if (this.pc?.remoteDescription && this.pc.signalingState === 'stable') await this.pc.addIceCandidate(p.candidate as RTCIceCandidateInit).catch(() => undefined);
      else this.pendingIce.push(p.candidate as RTCIceCandidateInit);
    }
  }

  private asked = false;
  private nonce = '';
  private onWho: ((yes: boolean) => void) | null = null;
  /** Asks for the person before anything else happens. False: the session has ended. */
  private async whoIsThere(knows: boolean): Promise<boolean> {
    if (!(await this.agent.bridge.asksWho?.(this.peer.publicKey, knows || this.peer.platform === 'web')) || this.agent.mayReturn(this.peerId)) return !this.ended;
    // The device could answer before, so this is not merely an app from before 0.1.20. A page is as new as the last time it was loaded.
    if (!knows) return this.end('who-unknown'), false;
    this.nonce = newNonce();
    const answer = new Promise<boolean>((ok) => (this.onWho = ok));
    this.failTimer = setTimeout(() => this.end('who-timeout'), WHO_MS);
    await this.signal({ kind: 'who', nonce: this.nonce });
    const yes = await answer;
    clearTimeout(this.failTimer);
    this.onWho = null;
    if (!yes) this.end('who-refused');
    return !this.ended;
  }
  private async believes(a: WhoAnswer): Promise<boolean> {
    if (a.by === 'passkey') return checkPasskey(this.peer.id, this.peer.publicKey, this.peer.passkey, await whoChallenge(this.nonce, this.id, this.agent.client.identity!.publicKey), a);
    // A page in a browser cannot ask the system, and the server speaks for a password, not the viewer.
    return a.by === 'system' && ['mac', 'windows'].includes(this.peer.platform);
  }

  private async accept(): Promise<void> {
    const { bridge, client } = this.agent;
    const answer = await bridge.consent({ deviceId: this.peer.id, publicKey: this.peer.publicKey, name: this.peer.name, code: await deviceCode(this.peer.publicKey) });
    if (this.ended) return;
    if (answer !== 'yes') return this.end(answer);
    const displays = await bridge.displays();
    const first = displays.find((d) => d.primary) ?? displays[0];
    if (!first) return this.end('no-permission');
    const seat = (this.seat = bridge.seat({ id: this.id, name: this.peer.name }));
    await this.video.open(first);
    if (this.ended) return;
    // The sign appears BEFORE any frame leaves the machine.
    this.active = true;
    seat.guard?.listen((m) => this.onGuard(m));
    await seat.begin(first.id);
    if (this.ended) return void seat.end();
    this.agent.changed();

    const ice = await client.ice().catch((e: unknown) => console.warn('ice:', e));
    if (this.ended) return;
    // The server was out of reach for a moment, which has nothing to do with the rights of this app.
    if (!ice) return this.end('disconnected');
    const { iceServers, relayLeft } = ice;
    if (relayLeft !== undefined) this.agent.relay.left = relayLeft;
    this.agent.shareRelay();
    if (!hasRelay(iceServers)) this.video.toldRelayed = false;
    const pc = (this.pc = new RTCPeerConnection({ iceServers, ...this.agent.opts.rtc }));
    pc.onicecandidate = (e) => {
      if (!e.candidate) return;
      this.door.add(e.candidate.toJSON());
      void this.signal({ kind: 'ice', candidate: e.candidate.toJSON() });
    };
    // Also while no route works at all, which is how it stays without a relay.
    if (this.agent.opts.door) this.doorTimer = setInterval(() => void goesDirectly(pc, this.video.toldRelayed).then((yes) => this.door.look(yes), () => undefined), 1000);
    pc.onconnectionstatechange = () => this.onConnection(pc.connectionState);
    this.video.send(pc);
    const input = pc.createDataChannel('input');
    const moves = pc.createDataChannel('moves', { ordered: false, maxRetransmits: 0 });
    input.binaryType = moves.binaryType = 'arraybuffer';
    input.onmessage = moves.onmessage = (e) => this.onInput(e.data);
    // A steady beat lets the other side notice a dead route within about 1 second, instead of the 5 seconds WebRTC takes.
    this.beat = setInterval(() => moves.readyState === 'open' && moves.bufferedAmount < 1000 && moves.send('{"t":"hb"}'), 250);
    this.control = pc.createDataChannel('control');
    this.control.onopen = () => void this.sendInfo().then(() => this.guardKey && this.onGuard({ key: this.guardKey }));
    // The other side closing WebRTC means it hung up, even if the server no longer remembers the session.
    this.control.onclose = () => this.end('viewer-ended');
    this.control.onmessage = (e) => void this.onControl(e.data).catch((x: unknown) => console.error('control:', x));
    this.openFiles(pc.createDataChannel('files'));
    await pc.setLocalDescription();
    await this.signal({ kind: 'offer', sdp: pc.localDescription!.sdp, n: ++this.offerN });
    this.failTimer = setTimeout(() => this.end('link-failed'), 30_000);
  }

  private openFiles(ch: RTCDataChannel): void {
    const { bridge, relay } = this.agent;
    const refuse = (size: number) => (this.video.relayed && size * 1.05 > relay.left - relay.unreported ? 'relay-limit' : null);
    const enabled = async () => (await bridge.files?.enabled()) ?? false;
    const files = (this.files = new FileLink(ch, {
      files: enabled,
      texts: () => bridge.clipboardEnabled(),
      refuse,
      accept: (name, size) => bridge.files!.accept(name, size, this.peer.name),
    }));
    files.on('text', (t) => this.takeClipboard(t));
    files.on('busy', () => this.agent.shareRelay());
    files.on('ask', () => void (async () => {
      if (!(await enabled())) return files.answer(0, 'off');
      const chosen = await bridge.files!.pick({ id: this.id, name: this.peer.name });
      if (this.ended) return chosen?.forEach((f) => f.close?.());
      const why = chosen ? refuse(chosen.reduce((n, f) => n + f.size, 0)) : 'busy';
      if (!chosen || why) {
        chosen?.forEach((f) => f.close?.());
        return files.answer(0, why!);
      }
      files.answer(chosen.length);
      files.send(...chosen);
    })().catch((e: unknown) => {
      console.warn('choosing files:', e);
      files.answer(0, 'failed');
    }));
  }

  /** How much of the relay this session needs compared with others. Files go on when nobody looks at the picture. */
  get relayWeight(): number {
    return this.video.relayed && this.files?.busy ? 1 : this.video.relayWeight;
  }
  /** `share` of what this machine may send through the relay goes to this session, for the picture and files together. */
  setRelayShare(share: number): void {
    this.relayShare = share;
    this.video.setRelayShare(this.agent.relay.left, this.files?.busy ? share * (1 - FILE_SHARE) : share);
    this.paceFiles();
  }
  private relayShare = 1;
  private paceFiles(): void {
    if (!this.files?.busy) return;
    if (!this.video.relayed) return this.files.setLimit(null, true);
    const all = this.video.relayRate(this.agent.relay.left) * this.relayShare;
    // In steps, or every second would bring another figure.
    this.files.setLimit(Math.max(10_000, Math.round(Math.max(all * FILE_SHARE, this.video.spare(all)) / 8 / 25_000) * 25_000), true);
  }

  private async signal(p: SignalPayload): Promise<void> {
    if (!this.ended) this.agent.client.send({ t: 'signal', sessionId: this.id, ...(await this.signer.seal(p)) });
  }

  private doorTimer?: ReturnType<typeof setInterval>;

  private onConnection(s: RTCPeerConnectionState): void {
    if (s === 'connected') {
      clearTimeout(this.failTimer);
      clearInterval(this.restartTimer);
      this.failTimer = this.restartTimer = undefined;
      void this.video.apply();
      this.statsTimer ??= setInterval(() => void this.everySecond().catch((e: unknown) => console.warn('stats:', e)), 1000);
    } else if ((s === 'disconnected' || s === 'failed') && this.statsTimer) {
      // The route died mid-session: look for another and keep the session for up to 45 seconds.
      this.failTimer ??= setTimeout(() => this.end('link-failed'), 45_000);
      this.restartTimer ??= setInterval(() => {
        // A key that was held when the route died must not stay down for the others. This lets go of all.
        void this.seat?.setDisplay(this.video.displayId);
        void this.restart();
      }, 5000);
      void this.restart();
    }
  }

  /** Renegotiates ICE within the same encrypted session. A working old route stays in use until the new one is up. */
  async restart(): Promise<void> {
    const pc = this.pc;
    if (!pc || this.ended || !this.statsTimer || Date.now() - this.lastRestart < 4500) return;
    this.lastRestart = Date.now();
    this.agent.client.probe();
    try {
      const { iceServers } = await this.agent.client.ice();
      if (!this.ended) pc.setConfiguration({ ...pc.getConfiguration(), iceServers });
    } catch {
      // Server unreachable for now: reuse the old list; handshake messages go out once reconnected.
    }
    if (this.ended) return;
    this.pendingIce = [];
    await pc.setLocalDescription(await pc.createOffer({ iceRestart: true }));
    await this.signal({ kind: 'offer', sdp: pc.localDescription!.sdp, n: ++this.offerN });
  }

  /** The helper for administrator windows is there and wants to know the viewer, or has decided about it. */
  private onGuard(m: GuardNews): void {
    if (this.ended) return;
    if ('secure' in m) {
      this.secure = m.secure;
      void this.video.again().then(() => this.sendInfo()).catch((e: unknown) => {
        console.error('secure desktop:', e);
        this.end('no-permission');
      });
      return;
    }
    this.guardKey = 'key' in m ? m.key : null;
    this.guarded = 'on' in m && m.on;
    if (this.control?.readyState === 'open') this.control.send(JSON.stringify({ t: 'guard', ...m } satisfies HostControl));
  }
  /** Waits for a viewer that has not answered yet. */
  private guardKey: string | null = null;
  private guarded = false;
  private secure = false;

  private onInput(raw: unknown): void {
    if (raw instanceof ArrayBuffer) {
      // Only the helper can read these, and it checks everything itself.
      if (this.guarded && !this.ended && raw.byteLength < 4096) {
        this.video.setPace('full');
        this.seat!.guard!.pass(raw);
      }
      return;
    }
    const e = parseInput(raw);
    if (!e || this.ended) return;
    if (e.t === 'm' && e.n < this.lastN) return;
    this.lastN = Math.max(this.lastN, e.n);
    // Letting go of everything is what a window does when it is left.
    if (e.t !== 'r') this.video.setPace('full');
    this.seat?.input([e]);
  }

  private async onControl(raw: unknown): Promise<void> {
    const m = parseViewerControl(raw);
    const { bridge } = this.agent;
    if (!m || this.ended) return;
    if (m.t === 'quality') {
      await this.video.setQuality(m.mode);
    } else if (m.t === 'clip') {
      if (await bridge.clipboardEnabled()) this.takeClipboard(m.text);
    } else if (m.t === 'display') {
      const d = (await bridge.displays()).find((x) => x.id === m.id);
      if (!d || d.id === this.video.displayId) return;
      await this.video.show(d, () => this.seat!.setDisplay(d.id));
      if (this.ended) return;
      await this.sendInfo();
    } else if (m.t === 'guard') {
      if (this.guardKey) this.seat?.guard?.grant(this.peer.publicKey, { key: m.key, sig: m.sig });
    } else if (m.t === 'view') {
      this.video.setViewerHz(m.hz);
      this.video.toldRelayed = m.relay ?? this.video.toldRelayed;
      if (m.pace) this.video.setPace(m.pace);
      if (m.cursor !== undefined) {
        this.sentShapes.clear();
        this.seat?.watchCursor?.(m.cursor ? (c) => this.sendCursor(c) : null);
      }
    }
  }

  /** The picture travels once per shape; after that its id is enough. */
  private sendCursor(c: HostCursor): void {
    if (this.control?.readyState !== 'open') return;
    const known = c.id !== undefined && this.sentShapes.has(c.id);
    if (c.id !== undefined) {
      if (this.sentShapes.size > 200) this.sentShapes.clear();
      this.sentShapes.add(c.id);
    }
    this.control.send(JSON.stringify({ t: 'cursor', ...(known ? { id: c.id! } : c) } satisfies HostControl));
  }

  async sendInfo(): Promise<void> {
    if (this.control?.readyState !== 'open') return;
    const { bridge, client, opts } = this.agent;
    const info: HostControl = {
      t: 'info', name: client.me?.device.name ?? '', platform: opts.platform, displays: await bridge.displays(),
      active: this.video.displayId, clipboard: await bridge.clipboardEnabled(), canInput: await bridge.canInput(), locked: !this.secure && ((await bridge.locked?.()) ?? false), refused: (await this.seat?.refused?.()) ?? false,
    };
    this.control.send(JSON.stringify(info));
  }

  private async everySecond(): Promise<void> {
    if (!this.pc) return;
    const all = await this.pc.getStats() as unknown as StatsReport;
    if (this.ended) return;
    this.video.adapt(all);
    this.paceFiles();
    if (++this.seconds % 2 === 0) await this.sendStats(all);
  }
  private seconds = 0;

  private async sendStats(all: StatsReport): Promise<void> {
    this.relay.read(all, this.video.toldRelayed);
    this.reportRelay(false);
    if (this.relay.spent) return this.end('relay-limit');
    if (this.control?.readyState !== 'open') return;
    const stats = await this.video.measure(all);
    if (stats && this.control?.readyState === 'open') this.control.send(JSON.stringify(stats));
  }

  private takeClipboard(text: string): void {
    this.lastClip = text;
    this.agent.bridge.writeClipboard(text);
    this.agent.pushClipboard(text, this);
  }
  sendClipboard(text: string): void {
    if (text === this.lastClip || this.control?.readyState !== 'open') return;
    this.lastClip = text;
    const m: HostControl | null = fitsOneMessage(text, this.pc) ? { t: 'clip', text }
      : text.length <= MAX_LONG_TEXT && this.files?.sendText(text) ? null : { t: 'clip-long', length: text.length };
    if (m) this.control.send(JSON.stringify(m));
  }

  /** About every 10 seconds, only while the server can hear it. The count waits here otherwise, and the limit still holds. */
  private reportRelay(now: boolean): void {
    const { client } = this.agent;
    if (client.link !== 'online') return;
    const bytes = this.relay.take(now);
    if (bytes) client.send({ t: 'relay', sessionId: this.id, bytes });
  }

  end(reason: string): void {
    if (this.ended) return;
    this.agent.client.send({ t: 'session.end', sessionId: this.id, reason });
    this.close(reason);
  }

  private close(reason: string): void {
    if (this.ended) return;
    this.ended = true;
    // Replaced: the same device came back before its old session was given up.
    const how = !BREAKS.has(reason) ? 'chosen' : !this.statsTimer ? 'never-began' : this.lost || reason === 'replaced' ? 'broke-off' : 'chosen';
    this.reportRelay(true);
    clearTimeout(this.failTimer);
    clearInterval(this.statsTimer);
    clearInterval(this.restartTimer);
    clearInterval(this.beat);
    clearInterval(this.doorTimer);
    this.door.close();
    this.video.close();
    this.files?.close();
    this.pc?.close();
    this.seat?.guard?.listen(null);
    if (this.active) void this.seat?.end();
    this.agent.closed(this, how);
  }
}
