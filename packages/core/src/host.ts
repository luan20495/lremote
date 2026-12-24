import {
  deviceCode, MAX_CLIPBOARD, parseInput, parseViewerControl, SignalSigner, SignalVerifier,
  type DeviceView, type DisplayInfo, type Grant, type HostControl, type InputEvent, type QualityMode, type ServerMessage, type SignalPayload,
} from '@lremote/protocol';
import type { LRemoteClient } from './client.js';
import { Emitter } from './emitter.js';
import { RelayCount } from './relay-count.js';
import { RESTING_BITRATE, RestingScreen } from './resting-screen.js';
import { steady, type Steady } from './steady.js';
import { videoPlan, type VideoPlan } from './video-plan.js';
import { isPrivate, sameSubnet } from './viewer.js';

/** `secure`: Windows shows the lock screen or an administrator prompt, and capture() now gives pictures of that, or no longer does. */
export type GuardNews = { key: string } | { on: boolean } | { secure: boolean };
export type Consent = 'yes' | 'denied' | 'timeout';

/** The part that depends on the operating system. The desktop app and the simulator each have one. */
export interface HostBridge {
  displays(): Promise<DisplayInfo[]>;
  /** Throws if screen recording is not permitted yet. */
  capture(displayId: string, fps: number): Promise<MediaStream>;
  consent(p: { deviceId: string; publicKey: string; name: string; code: string }): Promise<Consent>;
  /** Turns on the "being controlled" sign. Only from here on may input() have any effect. */
  begin(p: { name: string; displayId: string }): Promise<void>;
  setDisplay(displayId: string): Promise<void>;
  /** Releases every key and turns the sign off. */
  end(): Promise<void>;
  input(events: InputEvent[]): void;
  /**
   * Windows: a helper that also reaches administrator windows, and takes events only from viewers it knows; see guard.ts.
   * `listen` is called before begin() and reports the helper's key, and later whether it accepted the viewer.
   */
  guard?: {
    listen(fn: ((m: GuardNews) => void) | null): void;
    grant(deviceKey: string, g: Grant): void;
    pass(event: ArrayBuffer): void;
  };
  canInput(): Promise<boolean>;
  clipboardEnabled(): Promise<boolean>;
  writeClipboard(text: string): void;
  locked?(): Promise<boolean>;
  refused?(): Promise<boolean>;
  /** Reports the shape of the pointer now and whenever it changes, until called with null or the session ends. */
  watchCursor?(report: ((c: Omit<Extract<HostControl, { t: 'cursor' }>, 't'>) => void) | null): void;
}

interface Events {
  active: { name: string; deviceId: string } | null;
}

/** The side that receives control. One session at a time. */
export class HostAgent extends Emitter<Events> {
  private current: HostSession | null = null;

  constructor(
    readonly client: LRemoteClient,
    readonly bridge: HostBridge,
    readonly opts: { platform: string; rtc?: RTCConfiguration },
  ) {
    super();
    client.on('message', (m) => void this.onMessage(m).catch((e: unknown) => console.error('host:', e)));
    client.on('devices', () => void this.recheck().catch(() => undefined));
    client.on('signedOut', () => this.stop('revoked'));
    client.on('network', () => void this.current?.restart());
  }

  private async onMessage(m: ServerMessage): Promise<void> {
    if (m.t === 'relay.left') this.current?.setRelayLeft(m.bytes);
    else if (m.t === 'session.incoming') {
      // A closed browser tab says no goodbye. Do not keep people out for the 45 seconds a lost session may take to return.
      if (this.current && (this.current.peerId === m.from || this.current.lost)) this.current.end('replaced');
      if (this.current) return this.client.send({ t: 'session.end', sessionId: m.sessionId, reason: 'busy' });
      this.client.keep(m.sessionId, true);
      const s = (this.current = new HostSession(this, m.sessionId, m.from));
      await s.start();
    } else if ('sessionId' in m && this.current && m.sessionId === this.current.id) this.current.push(m);
  }

  /** Ends at once if the controlling device is revoked mid-session, even if it has already left the server. */
  private async recheck(): Promise<void> {
    const s = this.current;
    if (!s) return;
    const list = await this.client.devices();
    if (this.current === s && !(await this.client.trusts(s.peerId, list))) s.end('revoked');
  }

  /** The person at the machine pressed stop. */
  stop(reason = 'host-stopped'): void {
    this.current?.end(reason);
  }
  pushClipboard(text: string): void {
    this.current?.sendClipboard(text);
  }
  async refreshInfo(): Promise<void> {
    await this.current?.sendInfo();
  }
  /** @internal */
  closed(s: HostSession): void {
    this.client.keep(s.id, false);
    if (this.current !== s) return;
    this.current = null;
    this.emit('active', null);
  }
}

class HostSession {
  private pc: RTCPeerConnection | null = null;
  private stream: MediaStream | null = null;
  private feed: Steady | null = null;
  private sender: RTCRtpSender | null = null;
  private control: RTCDataChannel | null = null;
  private signer!: SignalSigner;
  private verifier!: SignalVerifier;
  private readonly relay = new RelayCount();
  private readonly rest = new RestingScreen();
  private readonly inbox: ServerMessage[] = [];
  private chain: Promise<void> = Promise.resolve();
  private ready = false;
  private ended = false;
  private began = false;
  private lastN = 0;
  private displayId = '';
  private quality: QualityMode = 'auto';
  private plan: VideoPlan = videoPlan('auto', {});
  private viewerHz: number | undefined;
  private hostHz: number | undefined;
  private captureFps = 0;
  /** Of the last picture. A capture that has just started may still report the largest size it was allowed. */
  private height = 0;
  private sentShapes = new Set<string>();
  private pendingIce: RTCIceCandidateInit[] = [];
  private failTimer?: ReturnType<typeof setTimeout>;
  private lastClip: string | null = null;
  private statsTimer?: ReturnType<typeof setInterval>;
  private lastOut: any = null;
  private offerN = 0;
  private beat?: ReturnType<typeof setInterval>;
  private lastRestart = 0;
  private restartTimer?: ReturnType<typeof setInterval>;

  constructor(private readonly agent: HostAgent, readonly id: string, readonly peerId: string) {}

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
      return this.close();
    }
    if (m.t !== 'signal') return;
    const p = await this.verifier.open(m.body, m.sig);
    if (p.kind === 'request' && !this.pc) {
      clearTimeout(this.failTimer);
      // Wait for consent outside the queue, so a cancel from the other side still gets through.
      void this.accept().catch((e: unknown) => {
        console.error('host:', e);
        this.end('no-permission');
      });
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

  private async accept(): Promise<void> {
    const { bridge, client } = this.agent;
    const answer = await bridge.consent({ deviceId: this.peer.id, publicKey: this.peer.publicKey, name: this.peer.name, code: await deviceCode(this.peer.publicKey) });
    if (this.ended) return;
    if (answer !== 'yes') return this.end(answer);
    const displays = await bridge.displays();
    const first = displays.find((d) => d.primary) ?? displays[0];
    if (!first) return this.end('no-permission');
    this.displayId = first.id;
    this.hostHz = first.hz;
    this.stream = await bridge.capture(first.id, (this.captureFps = this.plan.fps));
    if (this.ended) return this.stopStream(this.stream);
    // The sign appears BEFORE any frame leaves the machine.
    this.began = true;
    bridge.guard?.listen((m) => this.onGuard(m));
    await bridge.begin({ name: this.peer.name, displayId: first.id });
    if (this.ended) return void bridge.end();
    this.agent.emit('active', { name: this.peer.name, deviceId: this.peer.id });

    const { iceServers, relayLeft } = await client.ice();
    if (this.ended) return;
    if (relayLeft !== undefined) this.relay.left = relayLeft;
    const pc = (this.pc = new RTCPeerConnection({ iceServers, ...this.agent.opts.rtc }));
    pc.onicecandidate = (e) => void (e.candidate && this.signal({ kind: 'ice', candidate: e.candidate.toJSON() }));
    pc.onconnectionstatechange = () => this.onConnection(pc.connectionState);
    const track = this.stream.getVideoTracks()[0]!;
    this.watch(track);
    this.feed = steady(track, (height) => this.onPicture(height));
    const tr = pc.addTransceiver(this.feed.track, { direction: 'sendonly', streams: [this.stream] });
    this.sender = tr.sender;
    preferCodec(tr);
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
    await pc.setLocalDescription();
    await this.signal({ kind: 'offer', sdp: pc.localDescription!.sdp, n: ++this.offerN });
    this.failTimer = setTimeout(() => this.end('link-failed'), 30_000);
  }

  private async signal(p: SignalPayload): Promise<void> {
    if (!this.ended) this.agent.client.send({ t: 'signal', sessionId: this.id, ...(await this.signer.seal(p)) });
  }

  private onConnection(s: RTCPeerConnectionState): void {
    if (s === 'connected') {
      clearTimeout(this.failTimer);
      clearInterval(this.restartTimer);
      this.failTimer = this.restartTimer = undefined;
      void this.applyQuality();
      this.statsTimer ??= setInterval(() => void this.sendStats().catch((e: unknown) => console.warn('stats:', e)), 2000);
    } else if ((s === 'disconnected' || s === 'failed') && this.statsTimer) {
      // The route died mid-session: look for another and keep the session for up to 45 seconds.
      this.failTimer ??= setTimeout(() => this.end('link-failed'), 45_000);
      this.restartTimer ??= setInterval(() => {
        // A key that was held when the route died must not stay down for the person at this machine. This lets go of all.
        void this.agent.bridge.setDisplay(this.displayId);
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
      void this.capture(null, this.plan.fps).then(() => this.applyQuality()).then(() => this.sendInfo()).catch((e: unknown) => {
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
      if (this.guarded && !this.ended && raw.byteLength < 4096) this.agent.bridge.guard!.pass(raw);
      return;
    }
    const e = parseInput(raw);
    if (!e || this.ended) return;
    if (e.t === 'm' && e.n < this.lastN) return;
    this.lastN = Math.max(this.lastN, e.n);
    this.agent.bridge.input([e]);
  }

  private async onControl(raw: unknown): Promise<void> {
    const m = parseViewerControl(raw);
    const { bridge } = this.agent;
    if (!m || this.ended) return;
    if (m.t === 'quality') {
      this.quality = m.mode;
      this.plan = videoPlan(m.mode, { relayed: this.plan.relayed });
      await this.applyQuality();
    } else if (m.t === 'clip') {
      if (!(await bridge.clipboardEnabled())) return;
      this.lastClip = m.text;
      bridge.writeClipboard(m.text);
    } else if (m.t === 'display') {
      const d = (await bridge.displays()).find((x) => x.id === m.id);
      if (!d || d.id === this.displayId) return;
      await this.capture(d.id, this.plan.fps, () => bridge.setDisplay(d.id));
      if (this.ended) return;
      this.hostHz = d.hz;
      await this.applyQuality();
      await this.sendInfo();
    } else if (m.t === 'guard') {
      if (this.guardKey) bridge.guard?.grant(this.peer.publicKey, { key: m.key, sig: m.sig });
    } else if (m.t === 'view') {
      this.viewerHz = m.hz ?? this.viewerHz;
      if (m.cursor !== undefined) {
        this.sentShapes.clear();
        bridge.watchCursor?.(m.cursor ? (c) => this.sendCursor(c) : null);
      }
    }
  }

  /** Swaps the running capture for another without a gap in the picture. One at a time; null keeps the display. */
  private capture(displayId: string | null, fps: number, before?: () => Promise<void>): Promise<void> {
    return (this.swap = this.swap.catch(() => undefined).then(async () => {
      if (this.ended) return;
      const id = displayId ?? this.displayId;
      const next = await this.agent.bridge.capture(id, fps);
      if (this.ended) return this.stopStream(next);
      const track = next.getVideoTracks()[0]!;
      this.watch(track);
      await before?.();
      const feed = steady(track, (height) => this.onPicture(height));
      await this.sender!.replaceTrack(feed.track);
      this.feed?.stop();
      this.feed = feed;
      if (this.stream) this.stopStream(this.stream);
      this.stream = next;
      this.displayId = id;
      this.captureFps = fps;
    }));
  }
  private swap: Promise<void> = Promise.resolve();

  /** The picture travels once per shape; after that its id is enough. */
  private sendCursor(c: Omit<Extract<HostControl, { t: 'cursor' }>, 't'>): void {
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
      active: this.displayId, clipboard: await bridge.clipboardEnabled(), canInput: await bridge.canInput(), locked: !this.secure && ((await bridge.locked?.()) ?? false), refused: (await bridge.refused?.()) ?? false,
    };
    this.control.send(JSON.stringify(info));
  }

  private async sendStats(): Promise<void> {
    if (!this.pc || !this.sender) return;
    let o: any = null;
    let lan = false;
    let relayed = false;
    const all = await this.pc.getStats() as unknown as Map<string, any>;
    this.relay.read(all);
    this.reportRelay(false);
    if (this.relay.spent) return this.end('relay-limit');
    if (this.control?.readyState !== 'open') return;
    all.forEach((s: any) => {
      if (s.type === 'outbound-rtp' && s.kind === 'video') o = s;
      const pair = s.type === 'transport' && all.get(s.selectedCandidatePairId);
      const [mine, theirs] = [all.get(pair?.localCandidateId), all.get(pair?.remoteCandidateId)];
      if (mine?.candidateType === 'relay' || theirs?.candidateType === 'relay') relayed = true;
      else if (mine && theirs) lan ||= isPrivate(theirs.address) || sameSubnet(mine.address, theirs.address);
    });
    if (!o || this.control?.readyState !== 'open') return;
    if (this.lastOut && this.rest.sample(o.bytesSent - this.lastOut.bytesSent, o.timestamp - this.lastOut.timestamp)) void this.applyQuality();
    const l = this.lastOut ?? { framesEncoded: 0, totalEncodeTime: 0 };
    this.lastOut = o;
    const frames = o.framesEncoded - l.framesEncoded;
    const limit = o.qualityLimitationReason;
    const encodeMs = frames > 0 ? Math.round(((o.totalEncodeTime - l.totalEncodeTime) / frames) * 10_000) / 10 : null;
    // A still screen says nothing about the encoder, so wait for a second's worth of pictures.
    if (frames >= 30 || relayed !== this.plan.relayed) await this.replan({ hardware: o.powerEfficientEncoder, encodeMs, encodedHeight: o.frameHeight, lan, relayed });
    if (this.control?.readyState !== 'open') return;
    this.control.send(JSON.stringify({
      t: 'stats', encodeMs,
      hardware: o.powerEfficientEncoder ?? null, encoder: o.encoderImplementation ?? null,
      limitedBy: limit === 'cpu' || limit === 'bandwidth' || limit === 'none' ? limit : null,
    } satisfies HostControl));
  }

  sendClipboard(text: string): void {
    if (text === this.lastClip || text.length > MAX_CLIPBOARD || this.control?.readyState !== 'open') return;
    this.lastClip = text;
    this.control.send(JSON.stringify({ t: 'clip', text } satisfies HostControl));
  }

  private onPicture(height: number): void {
    const resized = height !== this.height;
    this.height = height;
    if (this.rest.picture(performance.now()) || resized) void this.applyQuality();
  }
  setRelayLeft(bytes: number): void {
    this.relay.left = bytes;
  }
  /** About every 10 seconds, only while the server can hear it. The count waits here otherwise, and the limit still holds. */
  private reportRelay(now: boolean): void {
    const { client } = this.agent;
    if (client.link !== 'online') return;
    const bytes = this.relay.take(now);
    if (bytes) client.send({ t: 'relay', sessionId: this.id, bytes });
  }

  private async replan(f: { hardware: boolean | null; encodeMs: number | null; encodedHeight: number; lan: boolean; relayed: boolean }): Promise<void> {
    const next = videoPlan(this.quality, { ...f, hostHz: this.hostHz, viewerHz: this.viewerHz }, this.plan);
    if (next.fps === this.plan.fps && next.maxHeight === this.plan.maxHeight && next.bitrate === this.plan.bitrate) return;
    this.plan = next;
    if (next.fps > this.captureFps) {
      try {
        await this.capture(null, next.fps);
      } catch (e) {
        // The old capture is still running, so stay with what it gives.
        console.warn('faster capture:', e);
        this.hostHz = this.captureFps;
      }
    }
    await this.applyQuality();
  }

  private async applyQuality(): Promise<void> {
    const q = this.plan;
    const track = this.sender?.track;
    if (!this.sender || !track) return;
    track.contentHint = q.hint;
    const p = this.sender.getParameters();
    if (!p.encodings?.length) return;
    p.degradationPreference = q.prefer;
    p.encodings[0]!.maxBitrate = this.rest.capped ? Math.min(q.bitrate, RESTING_BITRATE) : q.bitrate;
    p.encodings[0]!.maxFramerate = q.fps;
    p.encodings[0]!.scaleResolutionDownBy = Math.max(1, this.height / q.maxHeight);
    await this.sender.setParameters(p).catch((e: unknown) => console.warn('setParameters:', e));
  }

  /** The person withdrew the permission or unplugged the display mid-session. */
  private watch(track: MediaStreamTrack): void {
    const since = performance.now();
    track.onended = () => {
      if (track !== this.stream?.getVideoTracks()[0]) return;
      // Windows may end the capture whenever it switches to a lock screen or a prompt and back, which can be twice in a
      // moment. So try again, but not for ever.
      this.captureLosses = performance.now() - since < 2000 ? this.captureLosses + 1 : 1;
      if (this.captureLosses > 5) return this.end('no-permission');
      setTimeout(() => {
        if (track !== this.stream?.getVideoTracks()[0]) return;
        void this.capture(null, this.plan.fps).then(() => this.applyQuality()).catch(() => this.end('no-permission'));
      }, (this.captureLosses - 1) * 300);
    };
  }
  private captureLosses = 0;
  private stopStream(s: MediaStream): void {
    for (const t of s.getTracks()) {
      t.onended = null;
      t.stop();
    }
  }

  end(reason: string): void {
    if (this.ended) return;
    this.agent.client.send({ t: 'session.end', sessionId: this.id, reason });
    this.close();
  }

  private close(): void {
    if (this.ended) return;
    this.ended = true;
    this.reportRelay(true);
    clearTimeout(this.failTimer);
    clearInterval(this.statsTimer);
    clearInterval(this.restartTimer);
    clearInterval(this.beat);
    this.feed?.stop();
    if (this.stream) this.stopStream(this.stream);
    this.pc?.close();
    this.agent.bridge.guard?.listen(null);
    if (this.began) void this.agent.bridge.end();
    this.agent.closed(this);
  }
}

/** H.264 first, since Mac and Windows usually encode it in hardware; the other codecs stay as fallbacks. */
function preferCodec(tr: RTCRtpTransceiver): void {
  const caps = RTCRtpSender.getCapabilities('video')?.codecs;
  if (!caps || !tr.setCodecPreferences) return;
  const rank = (m: string) => ['video/H264', 'video/VP9', 'video/VP8'].indexOf(m);
  try {
    tr.setCodecPreferences([...caps].sort((a, b) => (rank(a.mimeType) + 1 || 9) - (rank(b.mimeType) + 1 || 9)));
  } catch (e) {
    console.warn('setCodecPreferences:', e);
  }
}

/** Starts at 6 Mb/s instead of the default 0.3 Mb/s, so the first second is already sharp. WebRTC backs off on weak networks. */
export function startFast(sdp: string): string {
  const video = sdp.indexOf('m=video');
  if (video < 0) return sdp;
  const next = sdp.indexOf('\nm=', video);
  const part = sdp.slice(video, next < 0 ? undefined : next);
  const fast = part.replace(/^(a=fmtp:\d+ )(?!apt=)(.*?)(\r?)$/gm, '$1$2;x-google-start-bitrate=6000$3');
  return sdp.slice(0, video) + fast + (next < 0 ? '' : sdp.slice(next));
}
