import type { DisplayInfo, HostControl, Pace, QualityMode } from '@lremote/protocol';
import { isPrivate, sameSubnet } from './network.js';
import { RESTING_BITRATE, RestingScreen } from './resting-screen.js';
import { isRelayed } from './route.js';
import type { StatsEntry, StatsReport } from './rtc-stats.js';
import { SecondCapture } from './second-capture.js';
import { RoomTest, Sharpness, type Second } from './sharpness.js';
import { steady, type Steady } from './steady.js';
import { relayAllowance, videoPlan, type VideoPlan } from './video-plan.js';

/** While nobody uses the session: enough to see that something happens over there, and for text to become sharp. */
const SLOW_FPS = 3;
const SLOW_BITRATE = 1_500_000;
/** Its part of the relay next to a session in use. */
const SLOW_WEIGHT = 1 / 8;

/** The picture of one session: what is captured, how it is encoded, and changing both without a gap. */
export class HostVideo {
  displayId = '';
  /** What the viewer says about the route, null until it has. */
  toldRelayed: boolean | null = null;
  private stream: MediaStream | null = null;
  private feed: Steady | null = null;
  private sender: RTCRtpSender | null = null;
  private readonly rest = new RestingScreen();
  private quality: QualityMode = 'auto';
  private plan: VideoPlan = videoPlan('auto', {});
  private viewerHz: number | undefined;
  private hostHz: number | undefined;
  private captureFps = 0;
  /** Of the last picture. A capture that has just started may still report the largest size it was allowed. */
  private height = 0;
  private last: StatsEntry | null = null;
  private readonly sharpness = new Sharpness();
  private readonly helper = new SecondCapture();
  private before: { out: StatsEntry; offered: number; changed: number; own: number } | null = null;
  /** What the viewer may see of it, to tell a weak network from a weak machine. */
  private latest: Second | null = null;
  private readonly roomTest = new RoomTest();
  private pace: Pace = 'full';
  /** The encoder has to stay this many times below the limit, because spare packets come on top or it overshoots. */
  private excess = 1;
  /** Makes the bitrate limit differ from the one before, see adapt(). */
  private nudge = 0;
  private swap: Promise<void> = Promise.resolve();
  private losses = 0;
  private closed = false;

  constructor(private readonly on: {
    capture(displayId: string, fps: number): Promise<MediaStream>;
    /** One more capture of the same screen that runs beside the first, null where that brings nothing. */
    second(displayId: string, fps: number): Promise<MediaStream | null>;
    /** There is no way to get a picture any more. */
    lost(): void;
    /** Another session that shows the same screen already. */
    like(): HostVideo | null;
    /** This session needs more or less of the relay than before. */
    relayUse(): void;
  }) {}

  /** What the relay may carry for this session, given what is left and who else uses it; see shareRelay(). */
  setRelayShare(left: number, share: number): void {
    const was = this.limit;
    this.relayLeft = left;
    this.relayShare = share;
    if (this.limit !== was) void this.apply();
  }
  get relayed(): boolean {
    return this.plan.relayed;
  }
  /** Bits a second that the relay has for this session beside the picture, when all of it may take `all`. */
  spare(all: number): number {
    return Math.max(0, all - Math.min(this.latest?.used ?? 0, this.limit));
  }
  /** Bits a second for the whole session through the relay, were it alone. */
  relayRate(left: number): number {
    return Math.min(this.plan.bitrate, relayAllowance(left));
  }
  private relayLeft = Infinity;
  private relayShare = 1;
  /** How much of the relay it needs compared with others. */
  get relayWeight(): number {
    return this.plan.relayed && !this.closed ? { full: 1, slow: SLOW_WEIGHT, none: 0 }[this.pace] : 0;
  }

  /** Starts capturing. Nothing leaves the machine until send(). */
  async open(d: DisplayInfo): Promise<void> {
    this.displayId = d.id;
    this.hostHz = d.hz;
    this.stream = await this.on.capture(d.id, (this.captureFps = this.plan.fps));
    if (this.closed) stopStream(this.stream);
  }

  send(pc: RTCPeerConnection): void {
    const stream = this.stream!;
    const track = stream.getVideoTracks()[0]!;
    this.watch(track);
    this.feed = this.steady(track);
    const tr = pc.addTransceiver(this.feed.track, { direction: 'sendonly', streams: [stream] });
    this.sender = tr.sender;
    preferCodec(tr);
  }

  private steady(track: MediaStreamTrack): Steady {
    return steady(track, (height) => this.onPicture(height), () => this.on.like()?.feed ?? null);
  }

  /** `before` runs once the new display gives pictures and before the first one is sent. */
  async show(d: DisplayInfo, before: () => Promise<void>): Promise<void> {
    await this.capture(d.id, this.plan.fps, before);
    if (this.closed) return;
    this.hostHz = d.hz;
    await this.apply();
  }
  /** Captures the same display again, after Windows switched to another desktop. */
  async again(): Promise<void> {
    await this.capture(null, this.plan.fps);
    await this.apply();
  }
  async setQuality(mode: QualityMode): Promise<void> {
    this.quality = mode;
    this.plan = videoPlan(mode, { relayed: this.plan.relayed });
    await this.apply();
  }
  setViewerHz(hz: number | undefined): void {
    this.viewerHz = hz ?? this.viewerHz;
  }

  /** Takes a full report of getStats(), adapts the picture to it and returns the figures for the viewer. */
  async measure(all: StatsReport): Promise<HostControl | null> {
    let o: StatsEntry | null = null;
    let lan = false;
    let relayed = false;
    for (const s of all.values()) {
      if (s.type === 'outbound-rtp' && s.kind === 'video') o = s;
      const pair = s.type === 'transport' && all.get(s.selectedCandidatePairId);
      if (!pair) continue;
      const [mine, theirs] = [all.get(pair.localCandidateId), all.get(pair.remoteCandidateId)];
      if (isRelayed(all, pair, this.toldRelayed)) relayed = true;
      else if (mine && theirs) lan ||= isPrivate(theirs.address) || sameSubnet(mine.address, theirs.address);
    }
    if (!o) return null;
    if (this.last && this.rest.sample(o.bytesSent - this.last.bytesSent, o.timestamp - this.last.timestamp)) void this.apply();
    const l = this.last ?? { framesEncoded: 0, totalEncodeTime: 0 };
    this.last = o;
    const frames = o.framesEncoded - l.framesEncoded;
    const limit = o.qualityLimitationReason;
    const encodeMs = frames > 0 ? Math.round(((o.totalEncodeTime - l.totalEncodeTime) / frames) * 10_000) / 10 : null;
    // A still screen says nothing about the encoder, so wait for a second's worth of pictures.
    if (frames >= 30 || relayed !== this.plan.relayed) await this.replan({ hardware: o.powerEfficientEncoder, encodeMs, encodedHeight: o.frameHeight, lan, relayed });
    return {
      t: 'stats', encodeMs,
      hardware: o.powerEfficientEncoder ?? null, encoder: o.encoderImplementation ?? null,
      ...(this.shrunk > 1 ? { shrunk: this.shrunk } : {}),
      ...(this.latest ? { quantiser: this.latest.quantiser === null ? null : Math.round(this.latest.quantiser), roomKbps: this.latest.room === null ? null : Math.round(this.latest.room / 1000) } : {}),
      limitedBy: this.shrunk > 1 ? 'bandwidth' : limit === 'cpu' || limit === 'bandwidth' || limit === 'none' ? limit : null,
    };
  }

  /** The picture is this many times smaller because of the network. */
  private get shrunk(): number {
    return this.plan.adapts ? this.sharpness.factor : 1;
  }

  /** Call every second with a full report of getStats(): follows the network within what the plan allows. */
  adapt(all: StatsReport): void {
    const values = [...all.values()];
    const out = values.find((x) => x.type === 'outbound-rtp' && x.kind === 'video');
    const pair = all.get(values.find((x) => x.type === 'transport')?.selectedCandidatePairId);
    if (!out || !this.feed) return;
    if (this.pace !== 'full') {
      this.feed.part();
      this.helper.reset();
      return void (this.before = null);
    }
    const before = this.before;
    const { sent: offered, fresh: changed, own } = this.feed;
    this.before = { out, offered, changed, own };
    // The encoder starts counting anew when the capture was swapped.
    if (!before || out.framesEncoded < before.out.framesEncoded || offered < before.offered) return;
    const encoded = out.framesEncoded - before.out.framesEncoded;
    const now: Second = {
      quantiser: encoded > 0 && out.qpSum !== undefined ? (out.qpSum - before.out.qpSum) / encoded : null,
      offered: offered - before.offered, encoded, changed: Math.max(changed - before.changed, own - before.own),
      used: ((out.bytesSent - before.out.bytesSent) * 8000) / (out.timestamp - before.out.timestamp),
      room: pair?.availableOutgoingBitrate ?? null,
    };
    this.latest = now;
    const help = this.helper.second({ fresh: now.changed, encoded: now.offered > 0 ? now.changed * Math.min(1, encoded / now.offered) : 0 }, this.captureFps);
    if (help === 'start') void this.speedUp().catch((e: unknown) => console.warn('second capture:', e));
    else if (help === 'stop') this.feed.part();
    const limit = this.limit;
    const over = now.used / limit;
    const excess = over > 1.02 ? Math.min(2, this.excess * Math.min(over, 1.2) ** 0.7) : over < 0.85 ? Math.max(1, this.excess * 0.98) : this.excess;
    const trimmed = excess !== this.excess;
    this.excess = excess;
    const resized = this.sharpness.second(now);
    // WebRTC tests the network when the limit changes, so change it a little.
    const test = !this.rest.capped && this.roomTest.second(now, limit);
    if (test) this.nudge = this.nudge ? 0 : 0.01;
    if (resized || test || trimmed) void this.apply();
  }

  private async speedUp(): Promise<void> {
    const feed = this.feed;
    const more = await this.on.second(this.displayId, this.captureFps).catch((e: unknown) => (console.warn('second capture:', e), null));
    if (!more) return;
    // Another display, a pause or the end of the session in the meantime.
    if (this.closed || this.feed !== feed || this.pace !== 'full' || !this.helper.active) return stopStream(more);
    feed?.join(more.getVideoTracks()[0]!, () => this.helper.broke());
  }

  /** Bits a second for everything that is sent. */
  private get limit(): number {
    return this.plan.relayed ? Math.min(this.plan.bitrate, relayAllowance(this.relayLeft)) * this.relayShare : this.plan.bitrate;
  }

  /** Sends less while nobody uses the session. The way back is quick: the encoder and the route stay as they are. */
  setPace(pace: Pace): void {
    if (pace === this.pace) return;
    const [slower, now] = [pace !== 'full', { full: null, slow: SLOW_FPS, none: 0 }[pace]];
    this.pace = pace;
    this.on.relayUse();
    // The first picture after a pause should find the full bitrate.
    if (slower) this.feed?.pace(now);
    void this.apply();
    if (!slower) this.feed?.pace(now);
  }

  /** Hands the current plan to the encoder. */
  async apply(): Promise<void> {
    const q = this.plan;
    const track = this.sender?.track;
    if (!this.sender || !track) return;
    track.contentHint = q.hint;
    const p = this.sender.getParameters();
    if (!p.encodings?.length) return;
    p.degradationPreference = q.prefer;
    p.encodings[0]!.maxBitrate = Math.round(this.pace !== 'full' ? Math.min(this.limit || SLOW_BITRATE, SLOW_BITRATE) : this.rest.capped ? Math.min(this.limit, RESTING_BITRATE) : (this.limit * (1 - this.nudge)) / this.excess);
    p.encodings[0]!.maxFramerate = q.fps;
    p.encodings[0]!.scaleResolutionDownBy = Math.max(1, this.height / q.maxHeight) * this.shrunk;
    await this.sender.setParameters(p).catch((e: unknown) => console.warn('setParameters:', e));
  }

  close(): void {
    this.closed = true;
    this.feed?.stop();
    if (this.stream) stopStream(this.stream);
  }

  private onPicture(height: number): void {
    const resized = height !== this.height;
    this.height = height;
    if (this.rest.picture(performance.now()) || resized) void this.apply();
  }

  private async replan(f: { hardware: boolean | null; encodeMs: number | null; encodedHeight: number; lan: boolean; relayed: boolean }): Promise<void> {
    const next = videoPlan(this.quality, { ...f, hostHz: this.hostHz, viewerHz: this.viewerHz }, this.plan);
    if (next.fps === this.plan.fps && next.maxHeight === this.plan.maxHeight && next.bitrate === this.plan.bitrate) return;
    const moved = next.relayed !== this.plan.relayed;
    this.plan = next;
    if (moved) this.on.relayUse();
    if (next.fps > this.captureFps) {
      try {
        await this.capture(null, next.fps);
      } catch (e) {
        // The old capture is still running, so stay with what it gives.
        console.warn('faster capture:', e);
        this.hostHz = this.captureFps;
      }
    }
    await this.apply();
  }

  /** Swaps the running capture for another without a gap in the picture. One at a time; null keeps the display. */
  private capture(displayId: string | null, fps: number, before?: () => Promise<void>): Promise<void> {
    return (this.swap = this.swap.catch(() => undefined).then(async () => {
      if (this.closed) return;
      const id = displayId ?? this.displayId;
      const next = await this.on.capture(id, fps);
      if (this.closed) return stopStream(next);
      let feed: Steady | null = null;
      try {
        const track = next.getVideoTracks()[0]!;
        this.watch(track);
        await before?.();
        feed = this.steady(track);
        await this.sender!.replaceTrack(feed.track);
      } catch (e) {
        feed?.stop();
        stopStream(next);
        throw e;
      }
      this.feed?.stop();
      this.feed = feed;
      this.helper.reset();
      if (this.pace !== 'full') feed.pace(this.pace === 'slow' ? SLOW_FPS : 0);
      if (this.stream) stopStream(this.stream);
      this.stream = next;
      this.displayId = id;
      this.captureFps = fps;
      // The session may have ended in the meantime.
      if (this.closed) this.close();
    }));
  }

  /** The person withdrew the permission or unplugged the display mid-session. */
  private watch(track: MediaStreamTrack): void {
    const since = performance.now();
    const current = () => track === this.stream?.getVideoTracks()[0];
    track.onended = () => {
      if (!current()) return;
      // Windows may end the capture whenever it switches to a lock screen or a prompt and back, which can be twice in a
      // moment. So try again, but not for ever.
      this.losses = performance.now() - since < 2000 ? this.losses + 1 : 1;
      if (this.losses > 5) return this.on.lost();
      setTimeout(() => {
        if (current()) void this.again().catch(() => this.on.lost());
      }, (this.losses - 1) * 300);
    };
  }
}

function stopStream(s: MediaStream): void {
  for (const t of s.getTracks()) {
    t.onended = null;
    t.stop();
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
