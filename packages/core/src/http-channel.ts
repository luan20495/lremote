/**
 * Kênh tin qua HTTPS, có cùng dáng với WebSocket. Dùng khi trình duyệt không mở được wss:
 * Safari từ chối wss với chứng chỉ tự ký dù trang đã được chấp nhận, và vài proxy chặn WebSocket.
 */
export class HttpChannel {
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  private readonly abort = new AbortController();
  private key = '';
  private out: string[] = [];
  private sending = false;

  constructor(private readonly url: string, token: string, private readonly f: typeof fetch) {
    void this.read(token);
  }

  private async read(token: string): Promise<void> {
    let code = 1006;
    try {
      const r = await this.f(this.url, { headers: { authorization: `Bearer ${token}` }, signal: this.abort.signal, cache: 'no-store' });
      if (r.status === 401) code = 4001;
      if (r.ok && r.body) {
        const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
        for (let rest = ''; ; ) {
          const { value, done } = await reader.read();
          if (done) break;
          const lines = (rest + value).split('\n\n');
          rest = lines.pop()!;
          for (const l of lines) this.line(l.slice(6));
        }
      }
    } catch {
      // Mất mạng hoặc tự đóng: bên dưới báo đóng như WebSocket.
    }
    this.finish(code);
  }

  private line(data: string): void {
    const m = JSON.parse(data) as { t: string; key?: string };
    if (m.t !== 'channel') return this.onmessage?.({ data });
    this.key = m.key!;
    this.readyState = 1;
    this.onopen?.();
  }

  private finish(code: number): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({ code });
  }

  send(data: string): void {
    this.out.push(data);
    void this.flush();
  }

  /** Mỗi lúc chỉ một lần gửi, để tin tới máy chủ đúng thứ tự. */
  private async flush(): Promise<void> {
    if (this.sending) return;
    this.sending = true;
    try {
      while (this.out.length && this.readyState === 1) {
        const body = `{"key":"${this.key}","messages":[${this.out.splice(0, 50).join(',')}]}`;
        const r = await this.f(this.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(15_000) });
        if (!r.ok) throw new Error();
      }
    } catch {
      this.close();
    } finally {
      this.sending = false;
    }
  }

  close(): void {
    this.abort.abort();
    this.finish(1000);
  }
}
