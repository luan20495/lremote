import { sign, signalMessage, verifyNamed } from './crypto.js';
import type { WhoAnswer } from './who.js';

export type SignalPayload =
  /** `who`: this app can answer when the host asks who is there. `fresh`: its person ended the last session, so this is not one that comes back, even if the host never heard of that end. */
  | { kind: 'request'; name: string; who?: true; fresh?: true }
  /** From the host: confirm that it is you, see who.ts. Nothing else happens until then. */
  | { kind: 'who'; nonce: string }
  | { kind: 'me'; nonce: string; answer: WhoAnswer }
  /** `n` increases with every renegotiation of the route; the answer should send the same number back. */
  | { kind: 'offer'; sdp: string; n?: number }
  | { kind: 'answer'; sdp: string; n?: number }
  /** The viewer asks the host to look for a new route, for example right after changing networks. */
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
 * Signs every handshake message with the device key. The SDP holds the DTLS fingerprint, so this signature
 * ties the encrypted session to exactly these two devices: a server or TURN in the middle cannot swap it to listen in.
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

  /** Returns the payload if signature, sender, recipient and session all match; otherwise throws. */
  async open(body: string, sig: string): Promise<SignalPayload> {
    if (body.length > 200_000) throw new Error('handshake message too large');
    if (!(await verifyNamed(this.peerPublicKey, (n) => signalMessage(body, n), sig))) throw new Error('bad handshake signature');
    const env = JSON.parse(body) as Envelope;
    if (env.sessionId !== this.sessionId || env.from !== this.peerId || env.to !== this.selfId) {
      throw new Error('handshake message does not belong to this session');
    }
    if (!Number.isSafeInteger(env.seq) || this.seen.has(env.seq)) throw new Error('replayed handshake message');
    this.seen.add(env.seq);
    return env.payload;
  }
}
