import {
  deviceCode, MAX_CLIPBOARD, parseInput, parseViewerControl, SignalSigner, SignalVerifier,
  type DeviceView, type DisplayInfo, type HostControl, type InputEvent, type QualityMode, type ServerMessage, type SignalPayload,
} from '@noidesk/protocol';
import type { NoiDeskClient } from './client.js';
import { Emitter } from './emitter.js';

export type Consent = 'yes' | 'denied' | 'timeout';

/** Phần phụ thuộc hệ điều hành. App máy tính và máy giả lập mỗi bên có một bản. */
export interface HostBridge {
  displays(): Promise<DisplayInfo[]>;
  /** Ném lỗi nếu chưa có quyền ghi màn hình. */
  capture(displayId: string, fps: number): Promise<MediaStream>;
  consent(p: { deviceId: string; publicKey: string; name: string; code: string }): Promise<Consent>;
  /** Bật dấu hiệu "đang được điều khiển". Từ đây input() mới được phép có tác dụng. */
  begin(p: { name: string; displayId: string }): Promise<void>;
  setDisplay(displayId: string): Promise<void>;
  /** Nhả hết phím, tắt dấu hiệu. */
  end(): Promise<void>;
  input(events: InputEvent[]): void;
  canInput(): Promise<boolean>;
  clipboardEnabled(): Promise<boolean>;
  writeClipboard(text: string): void;
  locked?(): Promise<boolean>;
}

interface Events {
  active: { name: string; deviceId: string } | null;
}

const QUALITY: Record<QualityMode, { fps: number; bitrate: number; maxHeight: number; hint: string; prefer: RTCDegradationPreference }> = {
  auto: { fps: 60, bitrate: 15_000_000, maxHeight: 1440, hint: 'motion', prefer: 'maintain-framerate' },
  sharp: { fps: 60, bitrate: 30_000_000, maxHeight: 4320, hint: 'detail', prefer: 'maintain-resolution' },
  smooth: { fps: 60, bitrate: 12_000_000, maxHeight: 1080, hint: 'motion', prefer: 'maintain-framerate' },
};

/** Phần nhận điều khiển. Mỗi lúc chỉ một phiên. */
export class HostAgent extends Emitter<Events> {
  private current: HostSession | null = null;

  constructor(
    readonly client: NoiDeskClient,
    readonly bridge: HostBridge,
    readonly opts: { platform: string; rtc?: RTCConfiguration },
  ) {
    super();
    client.on('message', (m) => void this.onMessage(m).catch((e: unknown) => console.error('NoiDesk host:', e)));
    client.on('devices', () => void this.recheck().catch(() => undefined));
    client.on('signedOut', () => this.stop('revoked'));
    client.on('network', () => void this.current?.restart());
  }

  private async onMessage(m: ServerMessage): Promise<void> {
    if (m.t === 'session.incoming') {
      if (this.current) return this.client.send({ t: 'session.end', sessionId: m.sessionId, reason: 'busy' });
      this.client.keep(m.sessionId, true);
      const s = (this.current = new HostSession(this, m.sessionId, m.from));
      await s.start();
    } else if ('sessionId' in m && this.current && m.sessionId === this.current.id) this.current.push(m);
  }

  /** Thiết bị đang điều khiển bị thu hồi giữa chừng thì ngắt ngay, kể cả khi nó đã rời máy chủ. */
  private async recheck(): Promise<void> {
    const s = this.current;
    if (!s) return;
    const list = await this.client.devices();
    if (this.current === s && !(await this.client.trusts(s.peerId, list))) s.end('revoked');
  }

  /** Người ngồi ở máy bấm ngắt. */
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
  private sender: RTCRtpSender | null = null;
  private control: RTCDataChannel | null = null;
  private signer!: SignalSigner;
  private verifier!: SignalVerifier;
  private readonly inbox: ServerMessage[] = [];
  private chain: Promise<void> = Promise.resolve();
  private ready = false;
  private ended = false;
  private began = false;
  private lastN = 0;
  private displayId = '';
  private quality: QualityMode = 'auto';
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

  push(m: ServerMessage): void {
    if (this.ready) this.enqueue(m);
    else this.inbox.push(m);
  }
  private enqueue(m: ServerMessage): void {
    this.chain = this.chain.then(() => this.onMessage(m)).catch((e: unknown) => {
      console.error('NoiDesk host:', e);
      this.end('bad-signature');
    });
  }

  async start(): Promise<void> {
    const { client } = this.agent;
    const me = client.identity!;
    try {
      const list = await client.devices();
      const peer = list.find((d) => d.id === this.peerId);
      // Không tin lời máy chủ: tự kiểm tra chuỗi chữ ký về khoá đã ghim trên máy này.
      if (!peer || !(await client.trusts(peer.id, list))) return this.end('untrusted');
      this.signer = new SignalSigner(me.privateKey, this.id, me.deviceId, peer.id);
      this.verifier = new SignalVerifier(peer.publicKey, this.id, peer.id, me.deviceId);
      this.peer = peer;
      this.ready = true;
      for (const m of this.inbox.splice(0)) this.enqueue(m);
      this.failTimer = setTimeout(() => this.end('timeout'), 15_000);
    } catch (e) {
      console.error('NoiDesk host:', e);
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
      // Chờ hỏi ý kiến ở ngoài hàng đợi, để vẫn nhận được tin huỷ từ bên kia.
      void this.accept().catch((e: unknown) => {
        console.error('NoiDesk host:', e);
        this.end('no-permission');
      });
    } else if (p.kind === 'restart') {
      await this.restart();
    } else if (p.kind === 'answer' && this.pc) {
      // Trả lời cho một lần thương lượng đã bị thay thế.
      if ((p.n !== undefined && p.n !== this.offerN) || this.pc.signalingState !== 'have-local-offer') return;
      await this.pc.setRemoteDescription({ type: 'answer', sdp: startFast(p.sdp) });
      for (const c of this.pendingIce.splice(0)) await this.pc.addIceCandidate(c).catch(() => undefined);
    } else if (p.kind === 'ice' && p.candidate) {
      // Đang chờ answer mới thì ứng viên này thuộc về answer đó.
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
    this.stream = await bridge.capture(first.id, QUALITY.smooth.fps);
    if (this.ended) return this.stopStream(this.stream);
    // Dấu hiệu hiện lên TRƯỚC khi có bất kỳ hình nào rời khỏi máy.
    this.began = true;
    await bridge.begin({ name: this.peer.name, displayId: first.id });
    if (this.ended) return void bridge.end();
    this.agent.emit('active', { name: this.peer.name, deviceId: this.peer.id });

    const { iceServers } = await client.ice();
    if (this.ended) return;
    const pc = (this.pc = new RTCPeerConnection({ iceServers, ...this.agent.opts.rtc }));
    pc.onicecandidate = (e) => void (e.candidate && this.signal({ kind: 'ice', candidate: e.candidate.toJSON() }));
    pc.onconnectionstatechange = () => this.onConnection(pc.connectionState);
    const track = this.stream.getVideoTracks()[0]!;
    this.watch(track);
    const tr = pc.addTransceiver(track, { direction: 'sendonly', streams: [this.stream] });
    this.sender = tr.sender;
    preferCodec(tr);
    const input = pc.createDataChannel('input');
    const moves = pc.createDataChannel('moves', { ordered: false, maxRetransmits: 0 });
    input.onmessage = moves.onmessage = (e) => this.onInput(e.data);
    // Nhịp đều để bên kia biết đường truyền đứt trong khoảng 1 giây, thay vì chờ WebRTC tự nhận ra sau 5 giây.
    this.beat = setInterval(() => moves.readyState === 'open' && moves.bufferedAmount < 1000 && moves.send('{"t":"hb"}'), 250);
    this.control = pc.createDataChannel('control');
    this.control.onopen = () => void this.sendInfo();
    // Bên kia đóng WebRTC là đã ngắt, kể cả khi máy chủ không còn nhớ phiên để báo.
    this.control.onclose = () => this.end('viewer-ended');
    this.control.onmessage = (e) => void this.onControl(e.data).catch((x: unknown) => console.error('NoiDesk control:', x));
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
      this.statsTimer ??= setInterval(() => void this.sendStats(), 2000);
    } else if ((s === 'disconnected' || s === 'failed') && this.statsTimer) {
      // Đang chạy mà đứt đường: tìm đường khác, giữ phiên tối đa 45 giây.
      this.failTimer ??= setTimeout(() => this.end('link-failed'), 45_000);
      this.restartTimer ??= setInterval(() => void this.restart(), 5000);
      void this.restart();
    }
  }

  /** Thương lượng lại ICE trên cùng phiên mã hoá. Đường cũ còn dùng được thì vẫn chạy cho tới khi có đường mới. */
  async restart(): Promise<void> {
    const pc = this.pc;
    if (!pc || this.ended || !this.statsTimer || Date.now() - this.lastRestart < 4500) return;
    this.lastRestart = Date.now();
    this.agent.client.probe();
    try {
      const { iceServers } = await this.agent.client.ice();
      if (!this.ended) pc.setConfiguration({ ...pc.getConfiguration(), iceServers });
    } catch {
      // Máy chủ chưa tới được: dùng tiếp danh sách cũ, tin bắt tay sẽ đi khi nối lại.
    }
    if (this.ended) return;
    this.pendingIce = [];
    await pc.setLocalDescription(await pc.createOffer({ iceRestart: true }));
    await this.signal({ kind: 'offer', sdp: pc.localDescription!.sdp, n: ++this.offerN });
  }

  private onInput(raw: unknown): void {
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
      await this.applyQuality();
    } else if (m.t === 'clip') {
      if (!(await bridge.clipboardEnabled())) return;
      this.lastClip = m.text;
      bridge.writeClipboard(m.text);
    } else if (m.t === 'display') {
      const d = (await bridge.displays()).find((x) => x.id === m.id);
      if (!d || d.id === this.displayId) return;
      const next = await bridge.capture(d.id, QUALITY.smooth.fps);
      if (this.ended) return this.stopStream(next);
      const track = next.getVideoTracks()[0]!;
      this.watch(track);
      await bridge.setDisplay(d.id);
      await this.sender!.replaceTrack(track);
      if (this.stream) this.stopStream(this.stream);
      this.stream = next;
      this.displayId = d.id;
      await this.applyQuality();
      await this.sendInfo();
    }
  }

  async sendInfo(): Promise<void> {
    if (this.control?.readyState !== 'open') return;
    const { bridge, client, opts } = this.agent;
    const info: HostControl = {
      t: 'info', name: client.me?.device.name ?? '', platform: opts.platform, displays: await bridge.displays(),
      active: this.displayId, clipboard: await bridge.clipboardEnabled(), canInput: await bridge.canInput(), locked: (await bridge.locked?.()) ?? false,
    };
    this.control.send(JSON.stringify(info));
  }

  private async sendStats(): Promise<void> {
    if (this.control?.readyState !== 'open' || !this.sender) return;
    let o: any = null;
    (await this.sender.getStats()).forEach((s: any) => {
      if (s.type === 'outbound-rtp' && s.kind === 'video') o = s;
    });
    if (!o || this.control?.readyState !== 'open') return;
    const l = this.lastOut ?? { framesEncoded: 0, totalEncodeTime: 0 };
    this.lastOut = o;
    const frames = o.framesEncoded - l.framesEncoded;
    const limit = o.qualityLimitationReason;
    this.control.send(JSON.stringify({
      t: 'stats', encodeMs: frames > 0 ? Math.round(((o.totalEncodeTime - l.totalEncodeTime) / frames) * 10_000) / 10 : null,
      hardware: o.powerEfficientEncoder ?? null, encoder: o.encoderImplementation ?? null,
      limitedBy: limit === 'cpu' || limit === 'bandwidth' || limit === 'none' ? limit : null,
    } satisfies HostControl));
  }

  sendClipboard(text: string): void {
    if (text === this.lastClip || text.length > MAX_CLIPBOARD || this.control?.readyState !== 'open') return;
    this.lastClip = text;
    this.control.send(JSON.stringify({ t: 'clip', text } satisfies HostControl));
  }

  private async applyQuality(): Promise<void> {
    const q = QUALITY[this.quality];
    const track = this.sender?.track;
    if (!this.sender || !track) return;
    track.contentHint = q.hint;
    const height = track.getSettings().height ?? 1080;
    const p = this.sender.getParameters();
    if (!p.encodings?.length) return;
    p.degradationPreference = q.prefer;
    p.encodings[0]!.maxBitrate = q.bitrate;
    p.encodings[0]!.maxFramerate = q.fps;
    p.encodings[0]!.scaleResolutionDownBy = Math.max(1, height / q.maxHeight);
    await this.sender.setParameters(p).catch((e: unknown) => console.warn('setParameters:', e));
  }

  /** Người dùng tắt quyền hoặc rút màn hình giữa chừng. */
  private watch(track: MediaStreamTrack): void {
    track.onended = () => {
      if (track === this.sender?.track) this.end('no-permission');
    };
  }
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
    clearTimeout(this.failTimer);
    clearInterval(this.statsTimer);
    clearInterval(this.restartTimer);
    clearInterval(this.beat);
    if (this.stream) this.stopStream(this.stream);
    this.pc?.close();
    if (this.began) void this.agent.bridge.end();
    this.agent.closed(this);
  }
}

/** H.264 trước vì cả Mac và Windows thường mã hoá được bằng phần cứng; các chuẩn khác vẫn để dự phòng. */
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

/** Bắt đầu ở 6 Mb/s thay vì 0,3 Mb/s mặc định, để hình nét ngay từ giây đầu. Mạng yếu thì WebRTC tự hạ. */
export function startFast(sdp: string): string {
  const video = sdp.indexOf('m=video');
  if (video < 0) return sdp;
  const next = sdp.indexOf('\nm=', video);
  const part = sdp.slice(video, next < 0 ? undefined : next);
  const fast = part.replace(/^(a=fmtp:\d+ )(?!apt=)(.*?)(\r?)$/gm, '$1$2;x-google-start-bitrate=6000$3');
  return sdp.slice(0, video) + fast + (next < 0 ? '' : sdp.slice(next));
}
