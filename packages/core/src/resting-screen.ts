export const RESTING_BITRATE = 2_000_000;
/** More than this for a screen at rest means that the encoder pads. */
const PADDING_BITRATE = 3_000_000;

/**
 * Some hardware encoders fill their whole bitrate with padding even when nothing on the screen changes. Through TURN
 * that would be gigabytes an hour for nothing. This notices it and says when to lower the bitrate and when to restore it.
 */
export class RestingScreen {
  capped = false;
  private pads = false;
  private pictures = 0;
  private recent: number[] = [];

  /** Call every few seconds with what was sent since the last call. True if `capped` changed. */
  sample(bytes: number, ms: number): boolean {
    const quiet = (this.pictures / ms) * 1000 <= 3;
    this.pictures = 0;
    if (!quiet || ms <= 0) return false;
    if ((bytes * 8000) / ms > PADDING_BITRATE) this.pads = true;
    if (!this.pads || this.capped) return false;
    return (this.capped = true);
  }

  /** Call for each new picture. Three in a third of a second mean that something moves again. True if `capped` changed. */
  picture(now: number): boolean {
    this.pictures++;
    this.recent = [...this.recent.slice(-2), now];
    if (!this.capped || this.recent.length < 3 || now - this.recent[0]! > 333) return false;
    this.capped = false;
    return true;
  }
}
