import { isRelayed } from './route.js';
import type { StatsReport } from './rtc-stats.js';

/** TURN, UDP and IPv6 headers around each packet. Cloudflare bills them too, so count the largest they can be. */
const PER_PACKET = 60;
const EVERY_MS = 10_000;
/** After a report the server's answer is on its way; do not let the count run far ahead of it. */
const EVERY_BYTES = 50_000_000;

/** What all sessions of this machine may still send through TURN. The server counts per account, not per session. */
export class RelayBudget {
  /** In bytes; no limit until the server gives one. */
  left = Infinity;
  /** Went through already, but the server has not been told. */
  unreported = 0;
}

/** Counts what a session sends through TURN, so that the server can stop before it costs money. */
export class RelayCount {
  constructor(private readonly budget = new RelayBudget()) {}
  private readonly seen = new Map<string, number>();
  private pending = 0;
  private at = -Infinity;

  /**
   * Takes a full report of RTCPeerConnection.getStats(). Counts every relayed route, both ways, also the ones not in use
   * now, and the ones that may be relayed: rather too much than too little. `told`: see isRelayed().
   */
  read(all: StatsReport, told: boolean | null): void {
    all.forEach((s, id) => {
      if (s.type !== 'candidate-pair' || isRelayed(all, s, told) === false) return;
      const n = (v: unknown) => (typeof v === 'number' ? v : 0);
      const total = n(s.bytesSent) + n(s.bytesReceived) + PER_PACKET * (n(s.packetsSent) + n(s.packetsReceived));
      const more = Math.max(0, total - (this.seen.get(id) ?? 0));
      this.pending += more;
      this.budget.unreported += more;
      this.seen.set(id, total);
    });
  }

  /** The bytes to report now, or 0 when it is not time yet. */
  take(now = false): number {
    if (!this.pending || (!now && this.pending < EVERY_BYTES && performance.now() - this.at < EVERY_MS)) return 0;
    const bytes = Math.ceil(this.pending);
    this.at = performance.now();
    this.budget.unreported -= this.pending;
    this.pending = 0;
    this.budget.left -= bytes;
    return bytes;
  }

  get spent(): boolean {
    return this.pending > 0 && this.budget.unreported >= this.budget.left;
  }
}
