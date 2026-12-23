import {
  MAX_CLIPBOARD, parseObject, KeyMapper, SignalSigner, SignalVerifier,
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
  /** Máy kia đang ở màn hình khoá, có thể không thấy hình hoặc không gõ được. */
  locked?: boolean;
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
  /** lan: cùng mạng. internet: nối thẳng qua internet. relay: qua TURN. */
  network: 'lan' | 'internet' | 'relay' | null;
  /** Thời gian một hình nằm chờ ghép và giải mã ở máy này. */
  receiveMs: number | null;
  /** Thời gian nén một hình ở máy kia, và có dùng phần cứng không. */
  encodeMs: number | null;
  hardware: boolean | null;
  /** Điều gì đang giữ chất lượng lại ở máy kia. */
  limitedBy: 'none' | 'cpu' | 'bandwidth' | null;
  /** Ước tính từ lúc màn hình kia đổi tới lúc hình tới tay: nén + nửa vòng mạng + nhận. Không gồm lúc quay và lúc hiện hình. */
  latencyMs: number | null;
  /** Tỷ lệ gói mất trong giây vừa rồi, 0..1. */
  loss: number | null;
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
  private readonly keys = new KeyMapper();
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
  private movedAt = 0;
  private last: any = null;
  private hostStats: Extract<HostControl, { t: 'stats' }> | null = null;
  private off: () => void = () => {};
  private offNet: () => void = () => {};
  private heardAt = 0;
  private lastReroute = 0;
  private heartTimer?: ReturnType<typeof setInterval>;
  private rerouteTimer?: ReturnType<typeof setInterval>;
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
    this.client.keep(this.id, true);
    this.offNet = this.client.on('network', () => this.reroute());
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
    if (p.kind === 'offer') await this.onOffer(p.sdp, p.n);
    else if (p.kind === 'ice' && p.candidate) {
      if (this.pc?.remoteDescription) await this.pc.addIceCandidate(p.candidate as RTCIceCandidateInit).catch(() => undefined);
      else this.pendingIce.push(p.candidate as RTCIceCandidateInit);
    }
  }

  /** Nhờ máy kia tìm lại đường truyền. Hình và phím vẫn chạy trên đường cũ cho tới khi có đường mới. */
  private reroute(): void {
    if (!this.pc || this.state === 'ended' || performance.now() - this.lastReroute < 6000) return;
    this.lastReroute = performance.now();
    this.client.probe();
    void this.signal({ kind: 'restart' }).catch(() => undefined);
  }

  private async onOffer(sdp: string, n?: number): Promise<void> {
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
    await this.signal({ kind: 'answer', sdp: this.pc.localDescription!.sdp, ...(n === undefined ? {} : { n }) });
  }

  private onConnection(s: RTCPeerConnectionState): void {
    if (s === 'connected') {
      clearTimeout(this.failTimer);
      clearInterval(this.rerouteTimer);
      this.failTimer = this.rerouteTimer = undefined;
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
    else if (ch.label === 'control') {
      this.control = ch;
      ch.onmessage = (e) => {
        const m = parseObject(e.data) as HostControl | null;
        if (m?.t === 'info') {
          this.info = m;
          this.emit('info', m);
        } else if (m?.t === 'stats') this.hostStats = m;
        else if (m?.t === 'clip' && typeof m.text === 'string' && m.text.length <= MAX_CLIPBOARD) this.emit('clipboard', m.text);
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
    if (this.moveTimer) return;
    // Lần đầu gửi ngay, các lần dồn dập sau đó gộp lại còn khoảng 125 lần mỗi giây.
    const wait = this.movedAt + 8 - performance.now();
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
    const keys = this.swapModifiers ? this.keys.map(code, down, this.opts.viewerIsMac, this.info?.platform === 'mac') : [{ code, down }];
    for (const k of keys) this.event(this.input, { t: 'k', n: ++this.n, c: k.code, d: k.down });
  }
  combo(...codes: string[]): void {
    for (const c of codes) this.key(c, true);
    for (const c of [...codes].reverse()) this.key(c, false);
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
    this.keys.reset();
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
    const h = this.hostStats;
    const out: LinkStats = {
      rttMs: null, fps: null, kbps: null, width: null, height: null, codec: null, route: null, network: null,
      receiveMs: null, encodeMs: h?.encodeMs ?? null, hardware: h?.hardware ?? null, limitedBy: h?.limitedBy ?? null, latencyMs: null, loss: null,
    };
    const report = await this.pc.getStats();
    const all = new Map<string, any>();
    report.forEach((s) => all.set(s.id, s));
    for (const s of all.values()) {
      if (s.type === 'inbound-rtp' && s.kind === 'video') {
        const l = this.last;
        out.fps = s.framesPerSecond ?? 0;
        out.width = s.frameWidth ?? null;
        out.height = s.frameHeight ?? null;
        out.codec = all.get(s.codecId)?.mimeType?.replace('video/', '') ?? null;
        if (l) {
          out.kbps = Math.round(((s.bytesReceived - l.bytesReceived) * 8) / (s.timestamp - l.timestamp));
          const frames = s.framesDecoded - l.framesDecoded;
          // Từ gói đầu tiên của hình tới khi giải mã xong, gồm cả lúc chờ trong bộ đệm.
          if (frames > 0) out.receiveMs = round(((s.totalProcessingDelay - l.totalProcessingDelay) / frames) * 1000);
          const lost = Math.max(0, s.packetsLost - l.packetsLost);
          const got = s.packetsReceived - l.packetsReceived;
          if (got + lost > 0) out.loss = lost / (got + lost);
        }
        this.last = s;
      }
      if (s.type === 'transport' && s.selectedCandidatePairId) {
        const pair = all.get(s.selectedCandidatePairId);
        if (!pair) continue;
        if (pair.currentRoundTripTime != null) out.rttMs = round(pair.currentRoundTripTime * 1000);
        const [mine, theirs] = [all.get(pair.localCandidateId), all.get(pair.remoteCandidateId)];
        const relay = mine?.candidateType === 'relay' || theirs?.candidateType === 'relay';
        out.route = relay ? 'relay' : 'direct';
        out.network = relay ? 'relay' : isPrivate(theirs?.address) || sameSubnet(mine?.address, theirs?.address) ? 'lan' : 'internet';
      }
    }
    if (out.rttMs != null && out.receiveMs != null && out.encodeMs != null) out.latencyMs = round(out.encodeMs + out.rttMs / 2 + out.receiveMs);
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
    this.offNet();
    this.client.keep(this.id, false);
    clearInterval(this.statsTimer);
    clearInterval(this.rerouteTimer);
    clearInterval(this.heartTimer);
    clearTimeout(this.failTimer);
    if (this.moveTimer) clearTimeout(this.moveTimer);
    this.set('ended', reason);
    // Cho kênh kịp gửi nốt lệnh nhả phím.
    const pc = this.pc;
    setTimeout(() => pc?.close(), 100);
  }
}

const clamp = (v: number) => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);
const round = (v: number) => Math.round(v * 10) / 10;

/** Địa chỉ trong mạng nội bộ, gồm cả IPv6 nội bộ và tên .local mà trình duyệt dùng để che IP. */
export function isPrivate(a: string | null | undefined): boolean {
  if (!a) return false;
  return /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)|^(::1$|f[cd]|fe[89ab])|\.local$/i.test(a);
}

/** Cùng một router có thể nối bằng IPv6 công khai; khi đó 64 bit đầu giống nhau. */
export function sameSubnet(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  if (a.includes(':') !== b.includes(':')) return false;
  if (!a.includes(':')) return a.split('.').slice(0, 3).join() === b.split('.').slice(0, 3).join();
  const head = (ip: string) => {
    const [l = '', r = ''] = ip.replace(/%.*/, '').split('::');
    const left = l ? l.split(':') : [];
    const right = r ? r.split(':') : [];
    const full = ip.includes('::') ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
    return full.slice(0, 4).map((x) => parseInt(x, 16)).join();
  };
  return head(a) === head(b);
}
