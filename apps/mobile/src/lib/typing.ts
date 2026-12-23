/**
 * Bàn phím ảo -> phím cho máy kia.
 *
 * Bộ gõ tiếng Việt (Telex, VNI) trên iPhone và Gboard sửa lại chữ vừa gõ: "tie" thành "tiê" rồi "tiế".
 * Không thể dựa vào sự kiện phím, nên ta so ô nhập trước và sau mỗi lần đổi, rồi gửi đúng phần khác:
 * xoá mấy chữ, thêm chữ gì. Máy kia nhận chữ đã có dấu nên không cần bật bộ gõ ở đó.
 */
export type Typed = { key: 'Backspace' | 'Enter'; times: number } | { text: string };

/** Khoảng trắng đệm: ô trống thì bàn phím Android không báo phím xoá. */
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

  /** Nội dung mới của ô nhập -> việc cần gửi. */
  input(raw: string): Typed[] {
    const value = raw.normalize('NFC');
    const out: Typed[] = [];
    let body: string;
    if (value.startsWith(PAD)) body = value.slice(PAD.length);
    else {
      // Xoá lấn vào phần đệm. Giữ phím xoá lâu có thể nuốt cả đệm trong một lần, nhưng chỉ tính là một phím.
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

  /** Nên đặt lại ô nhập chưa: chỉ khi hết một từ, để không cắt ngang bộ gõ. */
  shouldReset(raw: string): boolean {
    return !raw.startsWith(PAD) || this.sent.endsWith('\n') || (this.sent.length > 120 && this.sent.endsWith(' '));
  }
  reset(): string {
    this.sent = '';
    return PAD;
  }
}
