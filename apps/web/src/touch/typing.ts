// Copied verbatim from apps/mobile/src/lib/typing.ts so both apps behave the same. Should move into @lremote/core.
/**
 * On-screen keyboard -> keys for the remote computer.
 *
 * Vietnamese input methods (Telex, VNI) on iPhone and Gboard rewrite what was just typed: "tie" becomes "tiê", then "tiế".
 * Key events cannot be relied on, so the field is compared before and after each change and only the difference is sent:
 * how many characters to delete and what to add. The remote gets accented text, so it needs no input method of its own.
 */
export type Typed = { key: 'Backspace' | 'Enter'; times: number } | { text: string };

/** Padding: with an empty field, Android keyboards do not report the delete key. */
export const PAD = ' '.repeat(24);

const seg = new Intl.Segmenter('vi', { granularity: 'grapheme' });
const graphemes = (s: string) => Array.from(seg.segment(s), (x) => x.segment);

export function difference(before: string, after: string): { back: number; add: string } {
  const a = graphemes(before);
  const b = graphemes(after);
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return { back: a.length - i, add: b.slice(i).join('') };
}

export class TypeBuffer {
  private sent = '';

  /** New field content -> what to send. */
  input(raw: string): Typed[] {
    const value = raw.normalize('NFC');
    const out: Typed[] = [];
    let body: string;
    if (value.startsWith(PAD)) body = value.slice(PAD.length);
    else {
      // Deletion reached the padding. Holding delete can swallow all of it at once, but it counts as one key press.
      let n = 0;
      while (n < value.length && value[n] === ' ') n++;
      body = value.slice(Math.min(n, PAD.length));
      if (!this.sent) out.push({ key: 'Backspace', times: 1 });
    }
    const d = difference(this.sent, body);
    if (d.back) out.push({ key: 'Backspace', times: d.back });
    for (const [i, line] of d.add.split('\n').entries()) {
      if (i) out.push({ key: 'Enter', times: 1 });
      if (line) out.push({ text: line });
    }
    this.sent = body;
    return out;
  }

  /** Whether the field should be reset: only at the end of a word, so an input method is never cut off mid-way. */
  shouldReset(raw: string): boolean {
    return !raw.startsWith(PAD) || this.sent.endsWith('\n') || (this.sent.length > 120 && this.sent.endsWith(' '));
  }
  reset(): string {
    this.sent = '';
    return PAD;
  }
}
