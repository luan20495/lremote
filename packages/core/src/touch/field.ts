import { KEYS } from '@lremote/protocol';
import type { ViewerSession } from '../viewer.js';
import { charToKey } from './keys.js';
import { PAD, TypeBuffer } from './typing.js';

export interface FieldParts {
  session(): ViewerSession;
  field(): HTMLTextAreaElement | null;
  /** Whether Ctrl, Alt... is waiting for the next key. */
  armed(): boolean;
  /** Sends one key or combination, together with what is waiting. */
  tapKeys(codes: string[]): void;
}

/** The hidden text field behind the phone's own keyboard: passes on what is typed there, accents included. */
export class FieldTyping {
  private readonly buffer = new TypeBuffer();
  private readonly down = new Set<string>();

  constructor(private readonly parts: FieldParts) {}

  refill(): void {
    const f = this.parts.field();
    if (!f) return;
    f.value = this.buffer.reset();
    f.setSelectionRange(PAD.length, PAD.length);
  }
  /** Call inside the person's tap: iOS opens the keyboard for focus() only then. */
  open(): void {
    this.refill();
    this.parts.field()?.focus({ preventScroll: true });
  }

  input(composing: boolean): void {
    const f = this.parts.field()!;
    const armed = this.parts.armed();
    for (const t of this.buffer.input(f.value)) {
      if ('text' in t) this.send(t.text);
      else for (let i = 0; i < t.times; i++) this.parts.tapKeys([t.key]);
    }
    if (armed || (!composing && this.buffer.shouldReset(f.value))) this.refill();
  }
  composed(): void {
    setTimeout(() => {
      const f = this.parts.field();
      if (f && this.buffer.shouldReset(f.value)) this.refill();
    });
  }
  private send(text: string): void {
    const [first, ...more] = Array.from(text);
    if (this.parts.armed() && first !== undefined && !more.length) {
      const k = charToKey(first);
      if (k) return this.parts.tapKeys(k.shift ? ['ShiftLeft', k.code] : [k.code]);
    }
    this.parts.session().text(text);
  }

  // Physical keys while the field is open: text goes through input() so that input methods keep working; function keys
  // and combinations go straight through.
  keyDown(e: KeyboardEvent): void {
    if (e.isComposing || !e.code || !Object.hasOwn(KEYS, e.code)) return;
    const special = /^(Arrow|F\d|Escape|Tab|Home|End|Page|Delete|Insert)/.test(e.code);
    const modifier = /^(Control|Alt|Meta)/.test(e.code);
    if (!special && !modifier && !e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    this.down.add(e.code);
    this.parts.session().key(e.code, true);
  }
  keyUp(e: KeyboardEvent): void {
    if (!this.down.delete(e.code)) return;
    this.parts.session().key(e.code, false);
    // macOS reports no release for keys let go while Cmd is down.
    if (/^Meta/.test(e.code)) {
      for (const c of this.down) this.parts.session().key(c, false);
      this.down.clear();
    }
  }
  /** The field lost focus. The caller releases every key on the other machine. */
  closed(): void {
    this.down.clear();
  }
}
