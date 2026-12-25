/**
 * What fingers on the on-screen keyboard mean for the remote keys. Free of DOM access, so it can be unit tested.
 *
 * Every key goes out as a real press and release, so the remote machine's own input method (Telex, VNI) composes accents.
 * A modifier can be used in three ways:
 * - tapped: applies to the next key only;
 * - tapped twice quickly: really held down over there until it is tapped again, as Alt+Tab, Tab, Tab needs;
 * - held with one finger while another one types: a chord, as on a physical keyboard.
 */
export type Mod = 'ctrl' | 'alt' | 'shift' | 'meta';
export type Latch = 'once' | 'locked';
export interface Stroke {
  code: string;
  /** The character needs Shift, such as "!" on the 1 key. */
  shift?: boolean;
}

export const MODS: Record<Mod, string> = { ctrl: 'ControlLeft', alt: 'AltLeft', shift: 'ShiftLeft', meta: 'MetaLeft' };
const REPEATS = new Set(['Backspace', 'Delete', 'Space', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown']);
const REPEAT_AFTER = 420;
const REPEAT_EVERY = 45;
const DOUBLE_TAP = 400;

type Finger = { mod: Mod; used: boolean } | { code: string; extra: string[] };

export class Presses {
  readonly latched = new Map<Mod, Latch>();
  /** Kept on this side: a Mac ignores Caps Lock from a program, and the remote state cannot be read back. */
  caps = false;
  private readonly fingers = new Map<number, Finger>();
  /** Keys this keyboard holds down on the remote machine. */
  private readonly down = new Set<string>();
  private latchedAt = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private readonly send: (code: string, down: boolean) => void;
  private readonly changed: () => void;

  /** `changed` runs after a modifier or Caps Lock changed, so the keyboard can be drawn again. */
  constructor(send: (code: string, down: boolean) => void, changed: () => void = () => {}) {
    this.send = send;
    this.changed = changed;
  }

  private set(code: string, down: boolean): void {
    if (down === this.down.has(code)) return;
    if (down) this.down.add(code);
    else this.down.delete(code);
    this.send(code, down);
  }

  holdMod(id: number, mod: Mod): void {
    this.lift(id);
    this.fingers.set(id, { mod, used: false });
  }

  press(id: number, { code, shift = false }: Stroke): void {
    this.lift(id);
    clearTimeout(this.timer);
    // Two thumbs overlap when typing fast. A key that brought its own modifiers must be let go first, or Shift+T, H types "TH".
    for (const [other, f] of [...this.fingers]) if ('code' in f && (f.extra.length || f.code === code)) this.lift(other);

    const extra: string[] = [];
    const hold = (c: string) => {
      if (this.down.has(c)) return;
      this.set(c, true);
      extra.push(c);
    };
    for (const f of this.fingers.values()) {
      if (!('mod' in f)) continue;
      f.used = true;
      if (this.latched.get(f.mod) === 'once') this.latched.delete(f.mod);
      this.set(MODS[f.mod], true);
    }
    const once = [...this.latched].filter(([, how]) => how === 'once').map(([m]) => m);
    const shortcut = once.some((m) => m !== 'shift') || (['ctrl', 'alt', 'meta'] as const).some((m) => this.down.has(MODS[m]));
    const capital = this.caps && !shortcut && /^Key/.test(code);
    const shifted = once.includes('shift') || this.down.has(MODS.shift);
    for (const m of once) {
      this.latched.delete(m);
      if (m !== 'shift' || !capital) hold(MODS[m]);
    }
    if (shift || (capital && !shifted)) hold(MODS.shift);
    this.set(code, true);
    this.fingers.set(id, { code, extra });
    if (REPEATS.has(code)) this.timer = setTimeout(() => this.repeat(code), REPEAT_AFTER);
    if (once.length) this.changed();
  }

  private repeat(code: string): void {
    this.send(code, true);
    this.timer = setTimeout(() => this.repeat(code), REPEAT_EVERY);
  }

  /** The finger left the glass. A modifier that was only tapped changes its latch. */
  release(id: number, now = performance.now()): void {
    const f = this.fingers.get(id);
    this.lift(id);
    if (!f || !('mod' in f) || f.used) return;
    const was = this.latched.get(f.mod);
    if (!was) {
      this.latched.set(f.mod, 'once');
      this.latchedAt = now;
    } else if (was === 'once' && now - this.latchedAt < DOUBLE_TAP) {
      this.latched.set(f.mod, 'locked');
      this.set(MODS[f.mod], true);
    } else {
      this.latched.delete(f.mod);
      this.set(MODS[f.mod], false);
    }
    this.changed();
  }

  /** Lets go of whatever this finger holds, without counting it as a tap. */
  lift(id: number): void {
    const f = this.fingers.get(id);
    if (!f) return;
    this.fingers.delete(id);
    if ('mod' in f) {
      if (f.used && this.latched.get(f.mod) !== 'locked') this.set(MODS[f.mod], false);
      return;
    }
    if (REPEATS.has(f.code)) clearTimeout(this.timer);
    this.set(f.code, false);
    for (const c of f.extra.reverse()) this.set(c, false);
  }

  tap(stroke: Stroke): void {
    this.press(-1, stroke);
    this.release(-1);
  }
  tapMod(mod: Mod): void {
    this.holdMod(-1, mod);
    this.release(-1);
  }
  /** A whole shortcut in one go. */
  combo(codes: string[]): void {
    for (const id of [...this.fingers.keys()]) this.lift(id);
    this.dropOnce();
    const mine = codes.filter((c) => !this.down.has(c));
    for (const c of mine) this.set(c, true);
    for (const c of mine.reverse()) this.set(c, false);
  }

  toggleCaps(): void {
    this.caps = !this.caps;
    this.changed();
  }

  /** Modifiers that go with a click on the picture: the ones waiting for the next key, and any held under a finger. */
  forClick(): string[] {
    const mods = new Set([...this.latched].filter(([, how]) => how === 'once').map(([m]) => m));
    for (const f of this.fingers.values()) {
      if (!('mod' in f)) continue;
      f.used = true;
      mods.add(f.mod);
    }
    return [...mods].map((m) => MODS[m]).filter((c) => !this.down.has(c));
  }
  dropOnce(): void {
    let any = false;
    for (const [m, how] of [...this.latched]) if (how === 'once') any = this.latched.delete(m);
    if (any) this.changed();
  }

  /** Nothing may stay down after the page loses focus, the phone turns or the session drops. */
  reset(): void {
    clearTimeout(this.timer);
    this.fingers.clear();
    for (const c of [...this.down].reverse()) this.set(c, false);
    if (!this.latched.size && !this.caps) return;
    this.latched.clear();
    this.caps = false;
    this.changed();
  }
}
