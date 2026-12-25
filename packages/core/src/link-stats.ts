import type { HostControl, Pace } from '@lremote/protocol';
import { isPrivate, sameSubnet } from './network.js';
import type { Reach } from './route.js';
import type { StatsEntry } from './rtc-stats.js';

export interface LinkStats {
  rttMs: number | null;
  /** Smallest, middle and largest round trip of the last minute. The distance between them is waiting, not distance. */
  rttMinute: [number, number, number] | null;
  fps: number | null;
  kbps: number | null;
  width: number | null;
  height: number | null;
  codec: string | null;
  /** direct: the two machines talk directly. relay: through TURN. */
  route: 'direct' | 'relay' | null;
  /** lan: same network. internet: direct over the internet. relay: through TURN. */
  network: 'lan' | 'internet' | 'relay' | null;
  /** How this machine reaches its own relay, if it uses one. Anything but UDP adds delay when packets get lost. */
  relayProtocol: 'udp' | 'tcp' | 'tls' | null;
  /** Time a frame spends being assembled and decoded on this machine. */
  receiveMs: number | null;
  /** Time to encode a frame on the other machine, and whether hardware does it. */
  encodeMs: number | null;
  hardware: boolean | null;
  /** What is holding quality back on the other machine. */
  limitedBy: 'none' | 'cpu' | 'bandwidth' | null;
  /** The other machine makes the picture this many times smaller to keep up with the network; 1: it does not, or does not say. */
  shrunk: number;
  /** How coarse the picture is, 0 to 51, and what the other machine believes its network can take. */
  quantiser: number | null;
  roomKbps: number | null;
  /** Estimate from a change on the remote screen to the frame being ready here: encoding + half a round trip + receiving. Excludes capture and display. */
  latencyMs: number | null;
  /** Share of packets lost in the last second, 0..1. */
  loss: number | null;
  /** For finding out where the bandwidth goes: size of an average picture, whole pictures (key frames) and share of data sent again, all in the last second. */
  kbPerPicture: number | null;
  keyFrames: number | null;
  resent: number | null;
  /** The other machine's encoder, by the name the browser engine gives it. */
  encoder: string | null;
  /** What this session asked for: fewer pictures, or none, while nobody uses it. */
  pace: Pace;
  /** Everything this session has received and sent, and how much that would be in an hour. In bytes. */
  total: { bytes: number; perHour: number } | null;
  /** How each machine can be reached from outside. */
  reach: { mine: Reach; theirs: Reach } | null;
}

const round = (v: number) => Math.round(v * 10) / 10;

/** Turns WebRTC's running totals into figures for the time since the last reading. */
export class LinkStatsReader {
  private last: StatsEntry | null = null;
  private readonly rtts: number[] = [];
  private first: { at: number; bytes: number } | null = null;

  read(report: RTCStatsReport, host: Extract<HostControl, { t: 'stats' }> | null): LinkStats {
    const out: LinkStats = {
      rttMs: null, rttMinute: null, reach: null, pace: 'full', total: null, fps: null, kbps: null, width: null, height: null, codec: null, route: null, network: null, relayProtocol: null,
      receiveMs: null, encodeMs: host?.encodeMs ?? null, hardware: host?.hardware ?? null, limitedBy: host?.limitedBy ?? null, shrunk: host?.shrunk ?? 1, quantiser: host?.quantiser ?? null, roomKbps: host?.roomKbps ?? null, latencyMs: null, loss: null, kbPerPicture: null, keyFrames: null, resent: null, encoder: host?.encoder ?? null,
    };
    const all = new Map<string, StatsEntry>();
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
          // From the frame's first packet to the end of decoding, including time in the buffer.
          if (frames > 0) out.receiveMs = round(((s.totalProcessingDelay - l.totalProcessingDelay) / frames) * 1000);
          const bytes = s.bytesReceived - l.bytesReceived;
          if (frames > 0) out.kbPerPicture = round(bytes / 1000 / frames);
          out.keyFrames = (s.keyFramesDecoded ?? 0) - (l.keyFramesDecoded ?? 0);
          if (bytes > 0) out.resent = ((s.retransmittedBytesReceived ?? 0) - (l.retransmittedBytesReceived ?? 0)) / bytes;
          const lost = Math.max(0, s.packetsLost - l.packetsLost);
          const got = s.packetsReceived - l.packetsReceived;
          if (got + lost > 0) out.loss = lost / (got + lost);
        }
        this.last = s;
      }
      if (s.type === 'transport' && s.bytesReceived != null) {
        const bytes = s.bytesReceived + (s.bytesSent ?? 0);
        this.first ??= { at: s.timestamp, bytes };
        // The first minute says little about an hour.
        const ms = Math.max(60_000, s.timestamp - this.first.at);
        out.total = { bytes, perHour: ((bytes - this.first.bytes) / ms) * 3_600_000 };
      }
      if (s.type === 'transport' && s.selectedCandidatePairId) {
        const pair = all.get(s.selectedCandidatePairId);
        if (!pair) continue;
        if (pair.currentRoundTripTime != null) {
          out.rttMs = round(pair.currentRoundTripTime * 1000);
          this.rtts.push(out.rttMs);
          if (this.rtts.length > 60) this.rtts.shift();
          const s = [...this.rtts].sort((a, b) => a - b);
          out.rttMinute = [s[0]!, s[s.length >> 1]!, s.at(-1)!];
        }
        const [mine, theirs] = [all.get(pair.localCandidateId), all.get(pair.remoteCandidateId)];
        const relay = mine?.candidateType === 'relay' || theirs?.candidateType === 'relay';
        out.relayProtocol = mine?.candidateType === 'relay' ? (mine.relayProtocol ?? null) : null;
        out.route = relay ? 'relay' : 'direct';
        // An address that only its packets have shown so far is kept secret, so this is not known yet.
        out.network = relay ? 'relay' : theirs?.candidateType === 'prflx' && !theirs.address ? null : isPrivate(theirs?.address) || sameSubnet(mine?.address, theirs?.address) ? 'lan' : 'internet';
      }
    }
    if (out.rttMs != null && out.receiveMs != null && out.encodeMs != null) out.latencyMs = round(out.encodeMs + out.rttMs / 2 + out.receiveMs);
    return out;
  }
}
