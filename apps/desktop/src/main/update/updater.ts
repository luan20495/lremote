/** Looks for a newer version, fetches it when the person asks, and installs it. docs/UPDATES.md has the whole picture. */
import { app, net, shell } from 'electron';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, createReadStream, createWriteStream, mkdirSync, rmSync } from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { join, parse } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { MAX_MANIFEST, offerFor, readManifest, type UpdateFile } from './manifest.js';
import { downloads, installs, RELEASES, updateKeys, VERSION } from './place.js';

export type UpdateState =
  | { is: 'off' | 'none' | 'looking' | 'installing' }
  | { is: 'ready' | 'by-hand'; version: string; notes: string; error?: string }
  /** Fetched and checked; the person puts it in place. `name`: the file among the downloads. */
  | { is: 'saved'; version: string; name: string }
  | { is: 'fetching'; version: string; part: number }
  | { is: 'unknown'; error: string };

const FIRST_LOOK_MS = 20_000;
const LOOK_EVERY_MS = 6 * 3600_000;

async function get(url: string, most: number): Promise<{ body: ReadableStream<Uint8Array>; size: number }> {
  const r = await net.fetch(url, { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(30 * 60_000) });
  const size = Number(r.headers.get('content-length') ?? 0);
  if (!r.ok || !r.body) throw new Error(`the server answered ${r.status}`);
  if (size > most) throw new Error('the answer is too large');
  return { body: r.body as ReadableStream<Uint8Array>, size };
}

const hashOf = async (file: string) => {
  const h = createHash('sha256');
  for await (const part of createReadStream(file)) h.update(part as Buffer);
  return h.digest('hex');
};

export class Updater {
  state: UpdateState = { is: 'none' };
  private readonly keys = updateKeys();
  private readonly folder: string;
  private offer: { file: UpdateFile; version: string; notes: string } | null = null;
  private timer?: NodeJS.Timeout;

  constructor(private readonly on: { changed(): void; /** Before the app closes for the new version. */ closing(): void }, private readonly wanted: () => boolean) {
    this.folder = join(app.getPath('userData'), 'update');
    if (!this.keys.length) this.state = { is: 'off' };
  }

  start(): void {
    if (this.state.is === 'off') return;
    // What the last update left behind. Its installer may still be closing.
    setTimeout(() => this.tidy(), FIRST_LOOK_MS).unref();
    const look = () => {
      if (this.wanted()) void this.look(false);
      this.timer = setTimeout(look, LOOK_EVERY_MS);
      this.timer.unref();
    };
    this.timer = setTimeout(look, FIRST_LOOK_MS);
    this.timer.unref();
  }
  quit(): void {
    clearTimeout(this.timer);
  }
  /** Windows holds on to files that an installer or a virus scanner still reads. What stays now goes next time. */
  private clear(): void {
    try {
      rmSync(this.folder, { recursive: true, force: true, maxRetries: 2 });
    } catch (e) {
      console.warn('update:', (e as Error).message);
    }
  }
  private tidy(): void {
    if (this.state.is !== 'fetching' && this.state.is !== 'installing') this.clear();
  }
  private set(s: UpdateState): void {
    this.state = s;
    this.on.changed();
  }

  /** `asked`: a person waits for the answer, so a failure is worth a word. */
  async look(asked: boolean): Promise<void> {
    if (['off', 'looking', 'fetching', 'installing'].includes(this.state.is)) return;
    const before = this.state;
    if (asked) this.set({ is: 'looking' });
    try {
      const { body } = await get(`${RELEASES}/latest/download/update.json`, MAX_MANIFEST);
      const parts: Uint8Array[] = [];
      let size = 0;
      for await (const p of body as unknown as AsyncIterable<Uint8Array>) {
        if ((size += p.length) > MAX_MANIFEST) throw new Error('the manifest is too large');
        parts.push(p);
      }
      const text = Buffer.concat(parts).toString('utf8');
      const { manifest: m } = readManifest(text, this.keys);
      const offer = offerFor(m, { version: VERSION, platform: `${process.platform}-${process.arch}` });
      this.offer = offer && 'file' in offer ? { file: offer.file, version: m.version, notes: m.notes } : null;
      if (before.is === 'saved' && before.version === m.version) return this.set(before);
      this.set(!offer ? { is: 'none' } : { is: this.offer ? 'ready' : 'by-hand', version: m.version, notes: m.notes });
    } catch (e) {
      console.warn('update:', (e as Error).message);
      if (asked) this.set({ is: 'unknown', error: 'Chưa xem được có bản mới hay không. Kiểm tra mạng rồi thử lại.' });
      else this.set(before);
    }
  }

  /** Fetches and checks, then installs. The app closes and opens again by itself where it can install. */
  async install(): Promise<void> {
    const { offer } = this;
    if (!offer || (this.state.is !== 'ready' && this.state.is !== 'saved')) return;
    const { version, notes } = offer;
    this.set({ is: 'fetching', version, part: 0 });
    try {
      const file = await this.fetch(offer);
      // Checked again right before it is used, because the folder belongs to the person and not to this app alone.
      if ((await hashOf(file)) !== offer.file.sha256) throw new Error('the file changed after it was fetched');
      if (!installs) {
        const saved = await this.save(file);
        this.clear();
        this.set({ is: 'saved', version, name: parse(saved).base });
        return shell.showItemInFolder(saved);
      }
      this.set({ is: 'installing' });
      // The installer waits until this app has closed, replaces it and opens it again.
      const p = spawn(file, ['/S', '--updated', '--force-run'], { detached: true, stdio: 'ignore' });
      await new Promise<void>((ok, no) => { p.once('spawn', ok); p.once('error', no); });
      p.unref();
      this.on.closing();
      app.quit();
    } catch (e) {
      console.error('update:', (e as Error).message);
      this.clear();
      const refused = ['EPERM', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '');
      this.set({ is: 'ready', version, notes, error: refused ? 'Máy này không cho lưu hoặc chạy tệp vừa tải, app vẫn ở bản cũ. Cho phép LRemote dùng thư mục Tải về rồi thử lại.' : 'Chưa cập nhật được, app vẫn ở bản cũ. Kiểm tra mạng và chỗ trống trên ổ đĩa rồi thử lại.' });
    }
  }

  /** Never over a file that is there. */
  private async save(file: string): Promise<string> {
    const { name, ext } = parse(file);
    for (let i = 1; ; i++) {
      const to = join(downloads(), i === 1 ? `${name}${ext}` : `${name} (${i})${ext}`);
      try {
        // Not the kind that waits: macOS may ask the person about the folder first, and the app has to go on meanwhile.
        await copyFile(file, to, constants.COPYFILE_EXCL);
        return to;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || i > 99) throw e;
      }
    }
  }
  private async fetch(offer: NonNullable<Updater['offer']>): Promise<string> {
    const { name, size, sha256 } = offer.file;
    rmSync(this.folder, { recursive: true, force: true });
    mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    const file = join(this.folder, name);
    const { body } = await get(`${RELEASES}/download/v${offer.version}/${name}`, size);
    const hash = createHash('sha256');
    let got = 0;
    let shown = 0;
    const count = new Transform({
      transform: (p: Buffer, _enc, next) => {
        if ((got += p.length) > size) return next(new Error('the file is larger than it should be'));
        hash.update(p);
        const part = Math.floor((got / size) * 100);
        if (part !== shown) this.set({ is: 'fetching', version: offer.version, part: (shown = part) });
        next(null, p);
      },
    });
    await pipeline(body as unknown as AsyncIterable<Uint8Array>, count, createWriteStream(file, { flags: 'wx', mode: 0o700 }));
    if (got !== size || hash.digest('hex') !== sha256) throw new Error('the file is not the one that was signed');
    return file;
  }
}
