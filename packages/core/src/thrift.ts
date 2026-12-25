/** Finer than this, more bits show no difference on a screen. Coarser than the second, the picture deserves more. */
const [FINE, COARSE, BAD] = [20, 26, 32];
/** Enough for scrolling text at 1920×1080, so a movement that begins looks right from the first moment. */
const LEAST = 4_000_000;

/**
 * Holds the bitrate at what the picture needs. An encoder that may use 8 Mb/s does, also where 4 look the same, and
 * through TURN every byte counts against a monthly limit. Smaller pictures also arrive sooner.
 */
export class Thrift {
  ceiling = Infinity;

  /** Call every second with the average H.264 quantiser, what was sent and the plan's limit. True if `ceiling` changed. */
  second(quantiser: number | null, used: number, limit: number): boolean {
    const old = this.ceiling;
    if (quantiser === null || quantiser >= BAD) this.ceiling = Infinity;
    else if (quantiser >= COARSE) this.ceiling = this.ceiling * 1.3 >= limit ? Infinity : this.ceiling * 1.3;
    else if (quantiser <= FINE) this.ceiling = Math.max(LEAST, Math.min(this.ceiling, used) * 0.85);
    if (this.ceiling >= limit) this.ceiling = Infinity;
    return this.ceiling !== old;
  }
}

/**
 * The relay's monthly limit has to last. With plenty left the plan decides; when it runs low the picture gets coarser
 * instead of the session ending. `left` in bytes; the limit counts the last 31 days.
 */
export function relayAllowance(left: number): number {
  if (left > 300e9) return Infinity;
  if (left > 150e9) return 5_000_000;
  return left > 50e9 ? 3_500_000 : 2_500_000;
}
