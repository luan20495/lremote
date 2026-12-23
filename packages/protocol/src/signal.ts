import { sign, signalMessage, verify } from './crypto.js';

export type SignalPayload =
  | { kind: 'request'; name: string }
  /** `n` tăng mỗi lần thương lượng lại đường truyền; answer nên gửi lại đúng số đó. */
  | { kind: 'offer'; sdp: string; n?: number }
  | { kind: 'answer'; sdp: string; n?: number }
  /** Bên điều khiển nhờ máy đích tìm lại đường truyền, ví dụ khi vừa đổi mạng. */
  | { kind: 'restart' }
  | { kind: 'ice'; candidate: unknown };

interface Envelope {
  sessionId: string;
  from: string;
  to: string;
  seq: number;
  payload: SignalPayload;
}

/**
 * Ký mọi tin bắt tay bằng khoá thiết bị. SDP chứa vân tay DTLS, nên chữ ký này khoá phiên mã hoá
 * vào đúng hai thiết bị: máy chủ hay TURN đứng giữa không thay được vân tay để nghe lén.
 */
export class SignalSigner {
  private seq = 0;
  constructor(
    private readonly key: CryptoKey,
    private readonly sessionId: string,
    private readonly from: string,
    private readonly to: string,
  ) {}

  async seal(payload: SignalPayload): Promise<{ body: string; sig: string }> {
    const env: Envelope = { sessionId: this.sessionId, from: this.from, to: this.to, seq: ++this.seq, payload };
    const body = JSON.stringify(env);
    return { body, sig: await sign(this.key, signalMessage(body)) };
  }
}

export class SignalVerifier {
  private readonly seen = new Set<number>();
  constructor(
    private readonly peerPublicKey: string,
    private readonly sessionId: string,
    private readonly peerId: string,
    private readonly selfId: string,
  ) {}

  /** Trả về nội dung nếu chữ ký, người gửi, người nhận và phiên đều khớp; ngược lại ném lỗi. */
  async open(body: string, sig: string): Promise<SignalPayload> {
    if (body.length > 200_000) throw new Error('Tin bắt tay quá lớn');
    if (!(await verify(this.peerPublicKey, signalMessage(body), sig))) throw new Error('Chữ ký bắt tay không đúng');
    const env = JSON.parse(body) as Envelope;
    if (env.sessionId !== this.sessionId || env.from !== this.peerId || env.to !== this.selfId) {
      throw new Error('Tin bắt tay không thuộc phiên này');
    }
    if (!Number.isSafeInteger(env.seq) || this.seen.has(env.seq)) throw new Error('Tin bắt tay bị phát lại');
    this.seen.add(env.seq);
    return env.payload;
  }
}
