import {
  MAX_CLIPBOARD, parseObject, remapModifier, SignalSigner, SignalVerifier,
  type DeviceView, type DisplayInfo, type HostControl, type InputEvent, type QualityMode, type ServerMessage, type SignalPayload, type ViewerControl,
} from '@noidesk/protocol';
import type { NoiDeskClient } from './client.js';
import { Emitter } from './emitter.js';

/** waiting: đang chờ người ngồi ở máy kia đồng ý. */
export type ViewerState = 'waiting' | 'connecting' | 'connected' | 'unstable' | 'ended';

export interface HostInfo {
  name: string;
  platform: string;
  displays: DisplayInfo[];
  active: string;
  clipboard: boolean;
  /** false: máy kia chưa cấp quyền điều khiển, chỉ xem được. */
  canInput: boolean;
}

export interface LinkStats {
  rttMs: number | null;
  fps: number | null;
  kbps: number | null;
  width: number | null;
  height: number | null;
  codec: string | null;
  /** direct: hai máy nối thẳng. relay: đi qua TURN. */
  route: 'direct' | 'relay' | null;
}

interface Events {
  state: { state: ViewerState; reason?: string };
  stream: MediaStream;
  info: HostInfo;
  clipboard: string;
  stats: LinkStats;
}

const REASONS: Record<string, string> = {
  denied: 'Máy kia đã từ chối.',
  timeout: 'Không ai bấm đồng ý trên máy kia.',
  busy: 'Máy kia đang được một thiết bị khác điều khiển.',
  untrusted: 'Máy kia chưa tin thiết bị này. Hãy xác nhận trên chính máy đó.',
  'no-permission': 'Máy kia chưa cấp quyền ghi màn hình cho NoiDesk.',
  'host-stopped': 'Người ở máy kia đã ngắt phiên.',
  host_offline: 'Máy kia không trực tuyến.',
  same_device: 'Không thể điều khiển chính máy này.',
  revoked: 'Thiết bị đã bị thu hồi.',
  disconnected: 'Máy kia mất kết nối.',
  'link-failed': 'Hai máy không nối được với nhau. Máy chủ có thể cần thêm TURN.',
  'bad-signature': 'Phiên bị dừng vì chữ ký của máy kia không khớp.',
  'host-untrusted': 'Chưa xác minh được máy kia. So mã rồi bấm tin thiết bị trước khi kết nối.',
};
export const reasonText = (r: string | undefined) => (r ? (REASONS[r] ?? 'Phiên đã kết thúc.') : '');

/** Một phiên điều khiển, nhìn từ phía người điều khiển. */
export class ViewerSession extends Emitter<Events> {
  readonly id = crypto.randomUUID();
  state: ViewerState = 'waiting';
  info: HostInfo | null = null;
  /** Đổi Cmd và Ctrl khi hai bên khác hệ điều hành. */
  swapModifiers = true;
  private pc: RTCPeerConnection | null = null;
  private input: RTCDataChannel | null = null;
  private moves: RTCDataChannel | null = null;
  private control: RTCDataChannel | null = null;
  private signer!: SignalSigner;
  private verifier!: SignalVerifier;
  private pendingIce: RTCIceCandidateInit[] = [];
  private n = 0;
  private lastMove: { x: number; y: number } | null = null;
  private moveTimer: ReturnType<typeof setTimeout> | null = null;
  private statsTimer?: ReturnType<typeof setInterval>;
  private failTimer?: ReturnType<typeof setTimeout>;
  private lastBytes: { at: number; bytes: number } | null = null;
  private off: () => void = () => {};
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly client: NoiDeskClient,
    readonly host: DeviceView,
    private readonly opts: { viewerIsMac: boolean; rtc?: RTCConfiguration },
  ) {
    super();
  }

  async start(): Promise<void> {
    const id = this.client.identity!;
    const list = await this.client.devices();
    const host = list.find((d) => d.id === this.host.id);
    if (!host || !(await this.client.trusts(host.id, list))) return this.finish('host-untrusted');
    this.signer = new SignalSigner(id.privateKey, this.id, id.deviceId, host.id);
    this.verifier = new SignalVerifier(host.publicKey, this.id, host.id, id.deviceId);
    this.off = this.client.on('message', (m) => {
      this.chain = this.chain.then(() => this.onMessage(m)).catch((e: unknown) => {
        console.error('NoiDesk viewer:', e);
        this.end('bad-signature');
      });
    });
    this.emit('state', { state: 'waiting' });
    this.client.send({ t: 'session.open', sessionId: this.id, hostId: host.id });
    await this.signal({ kind: 'request', name: this.client.me?.device.name ?? '' });
  }

  private async signal(p: SignalPayload): Promise<void> {
    this.client.send({ t: 'signal', sessionId: this.id, ...(await this.signer.seal(p)) });
  }

  private async onMessage(m: ServerMessage): Promise<void> {
    if (this.state === 'ended' || !('sessionId' in m) || m.sessionId !== this.id) return;
    if (m.t === 'error') return this.finish(m.code);
    if (m.t === 'session.ended') {
      // Mất kênh tới máy chủ không làm đứt phiên đang chạy thẳng giữa hai máy.
      if (m.reason === 'disconnected' && this.pc?.connectionState === 'connected') return;
      return this.finish(m.reason);
    }
    if (m.t !== 'signal') return;
    const p = await this.verifier.open(m.body, m.sig);
    if (p.kind === 'offer') await this.onOffer(p.sdp);
    else if (p.kind === 'ice' && p.candidate) {
      if (this.pc?.remoteDescription) await this.pc.addIceCandidate(p.candidate as RTCIceCandidateInit);
      else this.pendingIce.push(p.candidate as RTCIceCandidateInit);
    }
  }

  private async onOffer(sdp: string): Promise<void> {
    if (!this.pc) {
      const { iceServers } = await this.client.ice();
      const pc = (this.pc = new RTCPeerConnection({ iceServers, ...this.opts.rtc }));
      this.set('connecting');
      pc.onicecandidate = (e) => void (e.candidate && this.signal({ kind: 'ice', candidate: e.candidate.toJSON() }));
      pc.ontrack = (e) => {
        // Không giữ đệm: với điều khiển từ xa, hình mới quan trọng hơn hình mượt.
        if ('jitterBufferTarget' in e.receiver) (e.receiver as { jitterBufferTarget: number | null }).jitterBufferTarget = 0;
        this.emit('stream', e.streams[0] ?? new MediaStream([e.track]));
      };
      pc.ondatachannel = (e) => this.onChannel(e.channel);
      pc.onconnectionstatechange = () => this.onConnection(pc.connectionState);
    }
    await this.pc.setRemoteDescription({ type: 'offer', sdp });
    for (const c of this.pendingIce.splice(0)) await this.pc.addIceCandidate(c);
    await this.pc.setLocalDescription();
    await this.signal({ kind: 'answer', sdp: this.pc.localDescription!.sdp });
  }

  private onConnection(s: RTCPeerConnectionState): void {
    clearTimeout(this.failTimer);
    if (s === 'connected') {
      this.set('connected');
      this.statsTimer ??= setInterval(() => void this.stats(), 1000);
    } else if (s === 'disconnected') {
      this.set('unstable');
      this.failTimer = setTimeout(() => this.end('link-failed'), 15_000);
    } else if (s === 'failed') this.end('link-failed');
  }

  private onChannel(ch: RTCDataChannel): void {
    if (ch.label === 'input') this.input = ch;
    else if (ch.label === 'moves') this.moves = ch;
    else if (ch.label === 'control') {
      this.control = ch;
      ch.onmessage = (e) => {
        const m = parseObject(e.data) as HostControl | null;
        if (m?.t === 'info') {
          this.info = m;
          this.emit('info', m);
        } else if (m?.t === 'clip' && typeof m.text === 'string' && m.text.length <= MAX_CLIPBOARD) this.emit('clipboard', m.text);
      };
    }
  }

  private set(state: ViewerState, reason?: string): void {
    if (this.state === state || this.state === 'ended') return;
    this.state = state;
    this.emit('state', { state, ...(reason ? { reason } : {}) });
  }

  // --- Điều khiển. x và y trong 0..1 của màn hình đang xem. ---

  private event(ch: RTCDataChannel | null, e: InputEvent): void {
    if (ch?.readyState === 'open') ch.send(JSON.stringify(e));
  }

  move(x: number, y: number): void {
    this.lastMove = { x: clamp(x), y: clamp(y) };
    // Gộp còn tối đa khoảng 125 lần mỗi giây.
    this.moveTimer ??= setTimeout(() => {
      this.moveTimer = null;
      this.flushMove();
    }, 8);
  }
  private flushMove(): void {
    const p = this.lastMove;
    this.lastMove = null;
    if (p && (this.moves?.bufferedAmount ?? 0) < 32_768) this.event(this.moves, { t: 'm', n: ++this.n, ...p });
  }
  button(b: 0 | 1 | 2, down: boolean, x: number, y: number): void {
    this.lastMove = null;
    this.event(this.input, { t: 'b', n: ++this.n, b, d: down, x: clamp(x), y: clamp(y) });
  }
  click(x: number, y: number, b: 0 | 1 | 2 = 0): void {
    this.button(b, true, x, y);
    this.button(b, false, x, y);
  }
  /** Theo pixel, dương là cuộn xuống hoặc sang phải, giống WheelEvent. */
  wheel(dx: number, dy: number): void {
    const c = (v: number) => Math.max(-10_000, Math.min(10_000, v));
    if (dx || dy) this.event(this.input, { t: 'w', n: ++this.n, dx: c(dx), dy: c(dy) });
  }
  /** `code` là KeyboardEvent.code. */
  key(code: string, down: boolean): void {
    const c = this.swapModifiers ? remapModifier(code, this.opts.viewerIsMac, this.info?.platform === 'mac') : code;
    this.event(this.input, { t: 'k', n: ++this.n, c, d: down });
  }
  combo(...codes: string[]): void {
    for (const c of codes) this.key(c, true);
    for (const c of codes.reverse()) this.key(c, false);
  }
  /** Gõ chữ đã hoàn chỉnh, ví dụ từ bàn phím cảm ứng hoặc bộ gõ tiếng Việt. */
  text(s: string): void {
    for (let i = 0; i < s.length; ) {
      let end = Math.min(i + 500, s.length);
      if (end < s.length && /[\uD800-\uDBFF]/.test(s[end - 1]!)) end--;
      this.event(this.input, { t: 'x', n: ++this.n, s: s.slice(i, end) });
      i = end;
    }
  }
  /** Nhả mọi phím và nút đang giữ. Gọi khi cửa sổ mất tiêu điểm. */
  releaseAll(): void {
    this.event(this.input, { t: 'r', n: ++this.n });
  }

  private ctl(m: ViewerControl): void {
    if (this.control?.readyState === 'open') this.control.send(JSON.stringify(m));
  }
  setDisplay = (id: string) => this.ctl({ t: 'display', id });
  setQuality = (mode: QualityMode) => this.ctl({ t: 'quality', mode });
  sendClipboard = (text: string) => text.length <= MAX_CLIPBOARD && this.ctl({ t: 'clip', text });

  private async stats(): Promise<void> {
    if (!this.pc) return;
    const out: LinkStats = { rttMs: null, fps: null, kbps: null, width: null, height: null, codec: null, route: null };
    const report = await this.pc.getStats();
    const all = new Map<string, any>();
    report.forEach((s) => all.set(s.id, s));
    for (const s of all.values()) {
      if (s.type === 'inbound-rtp' && s.kind === 'video') {
        out.fps = s.framesPerSecond ?? null;
        out.width = s.frameWidth ?? null;
        out.height = s.frameHeight ?? null;
        out.codec = all.get(s.codecId)?.mimeType?.replace('video/', '') ?? null;
        if (this.lastBytes) out.kbps = Math.round(((s.bytesReceived - this.lastBytes.bytes) * 8) / (s.timestamp - this.lastBytes.at));
        this.lastBytes = { at: s.timestamp, bytes: s.bytesReceived };
      }
      if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') {
        out.rttMs = s.currentRoundTripTime != null ? Math.round(s.currentRoundTripTime * 1000) : null;
        const types = [all.get(s.localCandidateId)?.candidateType, all.get(s.remoteCandidateId)?.candidateType];
        out.route = types.includes('relay') ? 'relay' : 'direct';
      }
    }
    this.emit('stats', out);
  }

  end(reason = 'viewer-ended'): void {
    if (this.state === 'ended') return;
    this.releaseAll();
    this.client.send({ t: 'session.end', sessionId: this.id, reason });
    this.finish(reason);
  }

  private finish(reason: string): void {
    if (this.state === 'ended') return;
    this.off();
    clearInterval(this.statsTimer);
    clearTimeout(this.failTimer);
    if (this.moveTimer) clearTimeout(this.moveTimer);
    this.set('ended', reason);
    // Cho kênh kịp gửi nốt lệnh nhả phím.
    const pc = this.pc;
    setTimeout(() => pc?.close(), 100);
  }
}

const clamp = (v: number) => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);
