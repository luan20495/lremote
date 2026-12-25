import { isTrickyFile, MAX_LONG_TEXT, parseFileMessage, type FileMessage, type FileProblem } from '@lremote/protocol';
import { Emitter } from './emitter.js';

export interface FileSource {
  name: string;
  size: number;
  /** Fewer bytes than asked for only at the end. */
  read(at: number, length: number): Promise<Uint8Array<ArrayBuffer>>;
  close?(): void;
}
export interface FileSink {
  write(data: Uint8Array<ArrayBuffer>): Promise<void>;
  /** All bytes are there. Resolves once the file has its final name. */
  finish(): Promise<void>;
  /** Leaves nothing behind. */
  abort(): void;
  /** Opens the folder that holds it. */
  show?(): void;
}
/** Thrown by accept() to refuse with a reason. */
export class FileRefusal extends Error {
  constructor(readonly why: FileProblem) { super(why); }
}

/** One file on its way, or done, as an app shows it. */
export interface Transfer {
  key: string;
  out: boolean;
  name: string;
  size: number;
  /** Bytes that the receiver has written. */
  moved: number;
  state: 'waiting' | 'moving' | 'done' | 'failed';
  why?: FileProblem;
  /** Bytes a second, over the last few seconds. */
  speed: number | null;
}

/** What each side allows. */
export interface FileRules {
  files(): Promise<boolean> | boolean;
  /** Before a file is offered or taken: null, or the reason against it. */
  refuse?(size: number, out: boolean): FileProblem | null;
  accept(name: string, size: number): Promise<FileSink>;
  /** Long texts are part of the shared clipboard. */
  texts(): Promise<boolean> | boolean;
}

interface Events {
  /** A transfer began, moved or ended. */
  change: Transfer[];
  text: string;
  /** How a long text from here is doing; done: it is in the clipboard over there. */
  sending: 'moving' | 'done' | 'failed';
  /** What the other side says about files; null before it has. */
  ready: boolean | null;
  /** The other side answered ask(). */
  answer: { count: number; why?: FileProblem };
  /** For the controlled side. */
  ask: undefined;
  /** Whether anything is on its way, for sharing the relay. */
  busy: boolean;
}

const BLOCK = 1 << 20;
/** A long message holds up mouse and keyboard, which share the connection: 16 KB take 16 ms at 8 Mb/s. */
const [SMALL, LARGE] = [2048, 60_000];
const MAX_TEXT_BYTES = MAX_LONG_TEXT * 3;
const FINISHED_KEPT = 50;

/**
 * More than this at once overflows the buffers of the machines themselves. Then the last messages get lost, and it takes up
 * to a second until they are sent again, for mouse and keyboard too. A quarter of a megabyte is as fast on one network.
 */
const BURST = 256_000;
/** Bytes a millisecond, 100 Mb/s, which decides how much may be on a longer way. */
const FASTEST = 12_500;

/**
 * How many bytes may be on the way at one time. It follows the delay, in the manner of LEDBAT: while the way gets longer
 * than it was at its best, somebody is waiting in a queue, and that somebody is the picture. So files take what the
 * picture leaves. No timers, because a window in the background has slow ones.
 */
export class FileWindow {
  bytes = 32_768;
  private most: number | null = null;
  /** Bytes a second, or null. */
  get limit(): number | null {
    return this.most;
  }
  set limit(v: number | null) {
    // Another route: what was the shortest way before says nothing about this one.
    if ((v === null) !== (this.most === null)) this.best = [Infinity, Infinity];
    this.most = v;
  }
  private starting = true;
  private smooth = 0;
  /** The shortest way seen in this minute and in the one before. */
  private best = [Infinity, Infinity];
  private minute = -Infinity;
  private cutAt = -Infinity;
  private recent: number[] = [];

  acked(bytes: number, ms: number, now: number): void {
    if (now - this.minute > 60_000) [this.minute, this.best] = [now, [Infinity, this.best[0]!]];
    this.best[0] = Math.min(this.best[0]!, ms);
    this.smooth = this.smooth ? this.smooth * 0.875 + ms * 0.125 : ms;
    const best = Math.min(...this.best);
    // Each picture is a burst that delays whatever is behind it for a moment. A queue is what delays all of them.
    this.recent = [...this.recent.slice(-7), ms];
    const waiting = Math.min(...this.recent) - best;
    const target = 25;
    if (waiting > target) {
      this.starting = false;
      if (now - this.cutAt > this.smooth) {
        this.cutAt = now;
        this.bytes *= Math.max(0.5, 1 - 0.4 * (waiting - target) / target);
      }
    } else this.bytes += this.starting ? bytes : Math.max(bytes * 0.02, (SMALL * 4 * bytes) / this.bytes) * (1 - waiting / target);
    const most = this.limit === null ? Math.max(BURST, best * FASTEST) : Math.max(SMALL * 2, (this.limit * this.smooth) / 1000);
    this.bytes = Math.max(SMALL * 2, Math.min(most, this.bytes));
  }
  /** Bytes in one message. */
  get message(): number {
    return Math.max(SMALL, Math.min(LARGE, this.smooth > 15 ? Math.min(16_384, this.bytes >> 2) : this.bytes >> 2));
  }
}

interface Outgoing extends Transfer {
  id: number;
  source: FileSource;
  text: boolean;
  /** Handed to the channel so far. */
  sent: number;
  ended: boolean;
  /** Messages on their way: up to which byte, and since when. */
  way: { to: number; at: number }[];
  block: { at: number; data: Uint8Array<ArrayBuffer> } | null;
}
interface Incoming extends Transfer {
  id: number;
  sink: FileSink | null;
  got: number;
  chain: Promise<void>;
}

/** Sends and receives files and long texts over the `files` channel of a session. Both sides use the same class. */
export class FileLink extends Emitter<Events> {
  readonly transfers: Transfer[] = [];
  /** Whether the other side takes files; null while unknown, which includes versions before 0.1.17. */
  ready: boolean | null = null;
  private readonly window = new FileWindow();
  private readonly outgoing: Outgoing[] = [];
  private readonly incoming = new Map<number, Incoming>();
  /** Files here that the other side sent, so that it can ask to see them. */
  private readonly shown = new Map<number, FileSink>();
  private readonly speeds = new Map<string, [at: number, moved: number][]>();
  private lastId = 0;
  private pumping = false;
  private closed = false;
  private wasBusy = false;
  private saidAt = 0;
  private later: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly ch: RTCDataChannel, private readonly rules: FileRules) {
    super();
    ch.binaryType = 'arraybuffer';
    const hello = () => void this.hello();
    if (ch.readyState === 'open') hello();
    else ch.onopen = hello;
    ch.onmessage = (e) => void this.onMessage(e.data).catch((x: unknown) => console.warn('files:', x));
    ch.onclose = () => this.close();
  }

  /** Says again what this side allows. */
  async hello(): Promise<void> {
    this.say({ t: 'hello', files: await this.rules.files() });
  }
  private say(m: FileMessage): void {
    if (this.ch.readyState === 'open') this.ch.send(JSON.stringify(m));
  }

  send(...sources: FileSource[]): void {
    for (const s of sources) this.offer(s, false);
  }
  /** False: too long, or the other side cannot take it. A newer text replaces one that is still on its way. */
  sendText(text: string): boolean {
    if (this.ready === null || text.length > MAX_LONG_TEXT || this.closed) return false;
    for (const o of this.outgoing.filter((x) => x.text)) this.fail(o, 'cancelled', true);
    const all = new TextEncoder().encode(text);
    this.emit('sending', 'moving');
    this.offer({ name: 'clipboard', size: all.length, read: (at, length) => Promise.resolve(all.slice(at, at + length)) }, true);
    return true;
  }
  /** Asks the other side to let the person choose files over there. */
  ask(): void {
    this.say({ t: 'ask' });
  }
  answer(count: number, why?: FileProblem): void {
    this.say({ t: 'answer', count, ...(why ? { why } : {}) });
  }
  /** Opens the folder over there that holds a file sent from here. */
  show(key: string): void {
    const id = /^out-(\d+)$/.exec(key)?.[1];
    if (id) this.say({ t: 'show', id: Number(id) });
    else this.shown.get(Number(key.slice(3)))?.show?.();
  }
  cancel(key: string): void {
    const out = this.outgoing.find((x) => x.key === key);
    if (out) this.fail(out, 'cancelled', true);
    const back = [...this.incoming.values()].find((x) => x.key === key);
    if (back) this.drop(back, 'cancelled', true);
  }
  /** Takes finished ones off the list. */
  clear(): void {
    for (let i = this.transfers.length; i--;) {
      const { state, key, out } = this.transfers[i]!;
      if (state !== 'done' && state !== 'failed') continue;
      this.transfers.splice(i, 1);
      if (!out && this.forgets) this.shown.delete(Number(key.slice(3)));
    }
    this.changed(true);
  }
  /** Set by an app that keeps finished files in memory: clearing the list lets go of them. */
  forgets = false;
  setLimit(bytesPerSecond: number | null, tell = false): void {
    if (this.window.limit === bytesPerSecond) return;
    this.window.limit = bytesPerSecond;
    if (tell) this.say({ t: 'pace', limit: bytesPerSecond });
  }
  get busy(): boolean {
    return this.incoming.size > 0 || this.outgoing.length > 0;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const o of [...this.outgoing]) this.fail(o, 'failed', false);
    for (const i of [...this.incoming.values()]) this.drop(i, 'failed', false);
    this.shown.clear();
    this.ready = null;
    this.emit('ready', null);
  }

  // --- Sending ---

  private offer(source: FileSource, text: boolean): void {
    const id = ++this.lastId;
    const o: Outgoing = { key: `out-${id}`, id, out: true, name: source.name, size: source.size, moved: 0, state: 'waiting', speed: null, source, text, sent: 0, ended: false, way: [], block: null };
    this.outgoing.push(o);
    if (!text) this.list(o);
    const why = this.closed || (!text && this.ready !== true) ? 'off' : text ? null : isTrickyFile(source.name) ? 'kind' : (this.rules.refuse?.(source.size, true) ?? null);
    if (why) return this.fail(o, why, false);
    this.next();
  }
  /** Files go one after the other; a text does not wait for them. */
  private next(): void {
    for (const o of [this.outgoing.find((x) => !x.text), this.outgoing.find((x) => x.text)]) {
      if (!o || o.state !== 'waiting' || o.way.length) continue;
      o.way.push({ to: 0, at: performance.now() });
      this.say({ t: 'offer', id: o.id, name: o.name, size: o.size, ...(o.text ? { text: true } : {}) });
    }
    this.changed();
  }
  private get onTheWay(): number {
    return this.outgoing.reduce((n, o) => n + (o.state === 'moving' ? o.sent - o.moved : 0), 0);
  }
  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      for (;;) {
        const o = this.outgoing.find((x) => x.text && x.state === 'moving' && !x.ended) ?? this.outgoing.find((x) => x.state === 'moving' && !x.ended);
        if (!o || this.closed) return;
        if (o.sent < o.size) {
          const length = Math.min(this.window.message, o.size - o.sent);
          if (this.onTheWay && this.onTheWay + length > this.window.bytes) return;
          const data = await this.take(o, length);
          if (!this.outgoing.includes(o) || this.closed) continue;
          const all = new Uint8Array(4 + data.length);
          new DataView(all.buffer).setUint32(0, o.id, true);
          all.set(data, 4);
          this.ch.send(all);
          o.sent += data.length;
          o.way.push({ to: o.sent, at: performance.now() });
          continue;
        }
        o.ended = true;
        this.say({ t: 'end', id: o.id });
      }
    } finally {
      this.pumping = false;
    }
  }
  /** Reads ahead in large blocks. A file that shrank or cannot be read any more ends its transfer. */
  private async take(o: Outgoing, length: number): Promise<Uint8Array<ArrayBuffer>> {
    try {
      const at = o.block ? o.sent - o.block.at : 0;
      if (o.block && at + length <= o.block.data.length) return o.block.data.subarray(at, at + length);
      const data = await o.source.read(o.sent, Math.min(BLOCK, o.size - o.sent));
      if (!data.length) throw new Error('the file became shorter');
      o.block = { at: o.sent, data };
      return data.subarray(0, length);
    } catch (e) {
      console.warn('reading a file:', e);
      this.fail(o, 'failed', true);
      return new Uint8Array();
    }
  }
  private fail(o: Outgoing, why: FileProblem, tell: boolean): void {
    if (tell && (o.way.length || o.sent)) this.say({ t: 'stop', id: o.id });
    [o.state, o.why] = ['failed', why];
    this.gone(o);
  }
  private gone(o: Outgoing): void {
    if (o.text && o.why !== 'cancelled') this.emit('sending', o.state === 'done' ? 'done' : 'failed');
    const at = this.outgoing.indexOf(o);
    if (at >= 0) this.outgoing.splice(at, 1);
    o.source.close?.();
    o.block = null;
    this.changed(true);
    if (!this.closed) {
      this.next();
      void this.pump();
    }
  }

  // --- Receiving ---

  private async onOffer(m: Extract<FileMessage, { t: 'offer' }>): Promise<void> {
    if (this.incoming.has(m.id)) return;
    const i: Incoming = { key: `in-${m.id}`, id: m.id, out: false, name: m.name, size: m.size, moved: 0, state: 'moving', speed: null, sink: null, got: 0, chain: Promise.resolve() };
    this.incoming.set(m.id, i);
    try {
      if (m.text) {
        if (!(await this.rules.texts())) throw new FileRefusal('off');
        if (m.size > MAX_TEXT_BYTES) throw new FileRefusal('too-long');
        i.sink = this.textSink();
      } else {
        const why = !(await this.rules.files()) ? 'off' : isTrickyFile(m.name) ? 'kind' : (this.rules.refuse?.(m.size, false) ?? null);
        if (why) throw new FileRefusal(why);
        i.sink = await this.rules.accept(m.name, m.size);
        this.list(i);
      }
      // Stopped in the meantime.
      if (this.incoming.get(m.id) !== i) return i.sink.abort();
      this.say({ t: 'go', id: m.id });
      this.changed();
    } catch (e) {
      if (!(e instanceof FileRefusal)) console.warn('taking a file:', e);
      if (this.incoming.get(m.id) === i) this.drop(i, e instanceof FileRefusal ? e.why : 'failed', true);
    }
  }
  private textSink(): FileSink {
    const parts: Uint8Array<ArrayBuffer>[] = [];
    return {
      write: (d) => Promise.resolve(void parts.push(d)),
      finish: async () => this.emit('text', await new Blob(parts).text()),
      abort: () => (parts.length = 0),
    };
  }
  private onData(raw: ArrayBuffer): void {
    if (raw.byteLength < 5) return;
    const i = this.incoming.get(new DataView(raw).getUint32(0, true));
    if (!i?.sink) return;
    const data = new Uint8Array(raw, 4);
    i.got += data.length;
    if (i.got > i.size) return this.drop(i, 'failed', true);
    this.inOrder(i, async () => {
      await i.sink!.write(data);
      i.moved += data.length;
      this.say({ t: 'got', id: i.id, n: i.moved });
      this.changed();
    });
  }
  private inOrder(i: Incoming, work: () => Promise<void>): void {
    i.chain = i.chain.then(async () => {
      if (this.incoming.get(i.id) === i) await work();
    }).catch((e: unknown) => {
      console.warn('writing a file:', e);
      this.drop(i, /ENOSPC|EDQUOT/.test(String(e)) ? 'space' : 'failed', true);
    });
  }
  private drop(i: Incoming, why: FileProblem, tell: boolean): void {
    if (this.incoming.get(i.id) !== i) return;
    this.incoming.delete(i.id);
    if (tell) this.say({ t: 'no', id: i.id, why });
    [i.state, i.why] = ['failed', why];
    // After the write that is under way.
    void i.chain.then(() => i.sink?.abort());
    this.changed(true);
  }

  private async onMessage(raw: unknown): Promise<void> {
    if (raw instanceof ArrayBuffer) return this.onData(raw);
    const m = parseFileMessage(raw);
    if (!m || this.closed) return;
    if (m.t === 'hello') {
      this.ready = m.files;
      this.emit('ready', m.files);
    } else if (m.t === 'offer') await this.onOffer(m);
    else if (m.t === 'ask') this.emit('ask', undefined);
    else if (m.t === 'answer') this.emit('answer', { count: m.count, ...(m.why ? { why: m.why } : {}) });
    else if (m.t === 'pace') this.window.limit = m.limit;
    else if (m.t === 'show') this.shown.get(m.id)?.show?.();
    else if (m.t === 'end' || m.t === 'stop') {
      const i = this.incoming.get(m.id);
      if (!i) return;
      if (m.t === 'stop') return this.drop(i, 'cancelled', false);
      this.inOrder(i, async () => {
        if (i.moved !== i.size) throw new Error('some of the file is missing');
        await i.sink!.finish();
        this.incoming.delete(i.id);
        i.state = 'done';
        if (i.sink!.show) this.shown.set(i.id, i.sink!);
        this.say({ t: 'done', id: i.id });
        this.changed(true);
      });
    } else {
      const o = this.outgoing.find((x) => x.id === m.id);
      if (!o) return;
      if (m.t === 'no') this.fail(o, m.why, false);
      else if (m.t === 'go' && o.state === 'waiting') {
        [o.state, o.way] = ['moving', []];
        this.changed();
        await this.pump();
      } else if (m.t === 'got' && m.n > o.moved && m.n <= o.sent) {
        const now = performance.now();
        let at = now;
        while (o.way[0] && o.way[0].to <= m.n) at = o.way.shift()!.at;
        this.window.acked(m.n - o.moved, now - at, now);
        o.moved = m.n;
        this.changed();
        await this.pump();
      } else if (m.t === 'done' && o.ended) {
        [o.state, o.moved] = ['done', o.size];
        this.gone(o);
      }
    }
  }

  // --- For whoever shows it ---

  private list(t: Transfer): void {
    this.transfers.push(t);
    while (this.transfers.length > FINISHED_KEPT) {
      const at = this.transfers.findIndex((x) => x.state === 'done' || x.state === 'failed');
      if (at < 0) break;
      this.transfers.splice(at, 1);
    }
  }
  private changed(now = false): void {
    if (this.busy !== this.wasBusy) this.emit('busy', (this.wasBusy = this.busy));
    const at = performance.now();
    // Each message would be hundreds of times a second. What is left out is said a little later.
    if (!now && at - this.saidAt < 200) return void (this.later ??= setTimeout(() => this.changed(true), 200));
    clearTimeout(this.later);
    this.later = undefined;
    this.saidAt = at;
    for (const t of this.transfers) {
      if (t.state !== 'moving') {
        t.speed = null;
        this.speeds.delete(t.key);
        continue;
      }
      const seen = [...(this.speeds.get(t.key) ?? []), [at, t.moved] as [number, number]].filter(([x]) => at - x < 4000);
      this.speeds.set(t.key, seen);
      const [t0, n0] = seen[0]!;
      if (at - t0 > 500) t.speed = ((t.moved - n0) / (at - t0)) * 1000;
    }
    this.emit('change', this.transfers.map(({ key, out, name, size, moved, state, why, speed }) => ({ key, out, name, size, moved, state, speed, ...(why ? { why } : {}) })));
  }
}

/** From one window for choosing over there. */
const MOST_FILES = 200;
/** How long the other machine may take between two of them. After that, only a new question lets more in. */
const BETWEEN_FILES_MS = 60_000;
/** What the controlling side has asked for, so that a machine that was taken over cannot leave files there. One answer to each question. */
export class WantedFiles {
  private open = false;
  private left = 0;
  private until = 0;
  /** Until the one on its way has ended. */
  private coming: Promise<void> | null = null;

  asked(): void {
    this.open = true;
  }
  answered(count: number): void {
    this.left = this.open ? Math.min(count, MOST_FILES) : 0;
    this.open = false;
    this.until = Date.now() + BETWEEN_FILES_MS;
  }
  /**
   * Null when no file may come. Machines send one after the other, so the next one has a minute from the end of the last, and
   * nothing else, a long text for example, keeps the way open.
   */
  async take(sink: () => Promise<FileSink>): Promise<FileSink | null> {
    if (this.left <= 0 || (!this.coming && Date.now() >= this.until)) return null;
    this.left--;
    // One that was just stopped may still be writing its last piece.
    if (this.coming) await Promise.race([this.coming, new Promise((r) => setTimeout(r, 1000))]);
    if (this.coming) return null;
    let done = () => {};
    this.coming = new Promise((r) => (done = r));
    const over = () => {
      this.coming = null;
      this.until = Date.now() + BETWEEN_FILES_MS;
      done();
    };
    try {
      const s = await sink();
      return {
        write: (d) => s.write(d),
        finish: () => s.finish().then(over),
        abort: () => (over(), s.abort()),
        ...(s.show ? { show: () => s.show!() } : {}),
      };
    } catch (e) {
      over();
      throw e;
    }
  }
}
