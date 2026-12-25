/** One second of sending. Bitrates in bits a second. */
export interface Second {
  /** Average H.264 quantiser, 0 to 51: high means that the picture is coarse. */
  quantiser: number | null;
  /** Pictures handed to the encoder and pictures it made. */
  offered: number;
  encoded: number;
  /** What was sent, and what WebRTC believes the network can take. */
  used: number;
  room: number | null;
}

/** Coarser than this, text is hard to read whatever its size, so a smaller picture is the better one. */
const COARSE = 40;
/** Finer than this, the encoder has bits to spare. In between, only a network with room to spare allows more. */
const [MIDDLING, FINE, SPARE] = [34, 30, 22];
/** Room for a moving screen, in bits a second. */
const ENOUGH = 6_000_000;
/** A drop makes the picture coarse for a moment, so that alone has to last this many seconds. Too few pictures count double. */
const PATIENCE = 4;
const MAX_FACTOR = 4;
/** Seconds to wait before trying a larger picture again, longer each time it did not work out. */
const [FIRST_WAIT, LAST_WAIT] = [3, 60];

/**
 * Decides when the picture has to shrink for a weak network and when it may grow back.
 *
 * WebRTC can do this by itself, but not well for a screen. It starts with two thirds of the size, and text that scrolls
 * by whole pixels then moves by fractions, which costs nearly twice the bitrate of the full picture. So it stayed blurred
 * after the network had recovered. The full size holds out longest, and halves keep whole pixels whole.
 */
export class Sharpness {
  /** The picture is this many times smaller than it could be. */
  factor = 1;
  private bad = 0;
  private good = 0;
  private wait = FIRST_WAIT;
  private grewFor = Infinity;

  /** True if `factor` changed. */
  second(s: Second): boolean {
    this.grewFor++;
    const starved = s.offered >= 15 && s.encoded < s.offered / 2;
    if (starved || (s.quantiser !== null && s.quantiser >= COARSE)) {
      this.good = 0;
      this.bad += starved ? 2 : 1;
      if (this.bad < PATIENCE || this.factor === MAX_FACTOR) return false;
      if (this.grewFor < 10) this.wait = Math.min(LAST_WAIT, this.wait * 2);
      this.factor *= 2;
      this.bad = 0;
      return true;
    }
    this.bad = 0;
    if (this.factor === 1) {
      if (this.grewFor > 60) this.wait = FIRST_WAIT;
      return false;
    }
    const q = s.quantiser ?? 0;
    const fits = q <= SPARE || (q <= FINE && (s.room === null || s.room >= Math.min(ENOUGH, s.used * 1.8)));
    // Text at full size may well cost less than at half size, so a middling picture deserves a try too, only later.
    if (fits || q <= MIDDLING) this.good += fits ? 1 : 0.25;
    else this.good = 0;
    if (this.good < this.wait) return false;
    this.factor /= 2;
    this.good = 0;
    this.grewFor = 0;
    return true;
  }
}

/** Seconds between two tests, twice as long each time a test found nothing. */
const [FIRST_TEST, LAST_TEST] = [2, 8];

/**
 * Says when to test if the network takes more by now: while there is not enough for a moving screen, or little more than
 * is in use. After a drop WebRTC adds a few per cent a second, which takes
 * minutes. A test is a burst of 15 ms and finds the new limit within seconds, but it can cost a few packets.
 */
export class RoomTest {
  private wait = FIRST_TEST;
  private since = 0;
  private room = 0;

  second(s: Second, limit: number): boolean {
    this.since++;
    if (s.room === null || s.room >= Math.min(limit, Math.max(ENOUGH, s.used * 2.5))) return false;
    // A test that worked, or a new drop that may be over just as soon.
    if (s.room > this.room * 1.25 || s.room < this.room * 0.7) [this.wait, this.room] = [FIRST_TEST, s.room];
    if (this.since < this.wait) return false;
    this.wait = Math.min(LAST_TEST, this.wait * 2);
    this.since = 0;
    return true;
  }
}
