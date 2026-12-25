/**
 * The files that other devices send and get. A device never names a path: what it sends becomes a new file in one folder,
 * and what it gets is what a person chose in a window on this screen.
 */
import { safeFileName, type FileProblem } from '@lremote/protocol';
import { randomUUID } from 'node:crypto';
import { open, rename, stat, statfs, unlink, writeFile, type FileHandle } from 'node:fs/promises';
import { basename, join, parse } from 'node:path';
import { execFile } from 'node:child_process';

/** Left free on the disk, because a full one stops much more than this. */
const SPARE = 300_000_000;
const MAX_OPEN = 64;

interface Incoming { owner: number; file: FileHandle; temp: string; name: string; at: number; size: number }
interface Chosen { owner: number; file: FileHandle }

/**
 * Says that this file came from another machine, as browsers do, so that Windows and macOS check it and ask before it
 * runs. Some disks cannot keep such a mark; the file is still good then.
 */
async function markForeign(path: string): Promise<void> {
  if (process.platform === 'win32') await writeFile(`${path}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n').catch(() => undefined);
  if (process.platform === 'darwin') {
    const value = `0081;${Math.floor(Date.now() / 1000).toString(16)};LRemote;`;
    await new Promise<void>((done) => execFile('/usr/bin/xattr', ['-w', 'com.apple.quarantine', value, path], { timeout: 5000 }, () => done()));
  }
}

export class FileStore {
  private readonly incoming = new Map<string, Incoming>();
  private readonly chosen = new Map<string, Chosen>();
  /** Finished ones, so that a device can ask to see them in their folder. */
  private readonly finished = new Map<string, string>();

  constructor(private readonly folder: () => string) {}

  /** `owner`: the window it belongs to; see release(). */
  async create(owner: number, name: string, size: number): Promise<{ id: string } | { why: FileProblem }> {
    if (!Number.isSafeInteger(size) || size < 0 || this.incoming.size >= MAX_OPEN) return { why: 'failed' };
    const disk = await statfs(this.folder());
    if (size > 0 && disk.bavail * disk.bsize < size + SPARE) return { why: 'space' };
    const safe = safeFileName(name);
    const id = randomUUID();
    const temp = join(this.folder(), `${parse(safe).name}.${id.slice(0, 8)}.lremote-part`);
    this.incoming.set(id, { owner, file: await open(temp, 'wx'), temp, name: safe, at: 0, size });
    return { id };
  }

  async write(owner: number, id: string, data: Uint8Array): Promise<void> {
    const i = this.mine(this.incoming, owner, id);
    if (i.at + data.length > i.size) throw new Error('more than announced');
    const at = i.at;
    i.at += data.length;
    for (let n = 0; n < data.length;) n += (await i.file.write(data, n, data.length - n, at + n)).bytesWritten;
  }

  /** Gives it its name, with a number when that is taken. Nothing is ever replaced. */
  async finish(owner: number, id: string): Promise<string> {
    const i = this.mine(this.incoming, owner, id);
    if (i.at !== i.size) throw new Error('some of it is missing');
    await i.file.close();
    this.incoming.delete(id);
    await markForeign(i.temp);
    const { name, ext } = parse(i.name);
    for (let n = 1; ; n++) {
      const path = join(this.folder(), n === 1 ? i.name : `${name} (${n})${ext}`);
      try {
        // Claims the name first, because a rename would replace what is there.
        await (await open(path, 'wx')).close();
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST' && n < 10_000) continue;
        await unlink(i.temp).catch(() => undefined);
        throw e;
      }
      await rename(i.temp, path);
      if (this.finished.size > 500) this.finished.clear();
      this.finished.set(id, path);
      return basename(path);
    }
  }

  async abort(owner: number, id: string): Promise<void> {
    const i = this.incoming.get(id);
    if (i?.owner !== owner) return;
    this.incoming.delete(id);
    await i.file.close().catch(() => undefined);
    await unlink(i.temp).catch(() => undefined);
  }

  path(id: string): string | undefined {
    return this.finished.get(id);
  }

  /** Opens what a person chose. Folders and the like are left out. */
  async choose(owner: number, paths: string[]): Promise<{ id: string; name: string; size: number }[]> {
    const out: { id: string; name: string; size: number }[] = [];
    for (const path of paths) {
      const s = await stat(path).catch(() => null);
      if (!s?.isFile()) continue;
      const file = await open(path, 'r').catch(() => null);
      if (!file) continue;
      const id = randomUUID();
      this.chosen.set(id, { owner, file });
      out.push({ id, name: basename(path), size: s.size });
    }
    return out;
  }
  async read(owner: number, id: string, at: number, length: number): Promise<Uint8Array> {
    const c = this.mine(this.chosen, owner, id);
    const data = new Uint8Array(Math.min(length, 4_000_000));
    const { bytesRead } = await c.file.read(data, 0, data.length, at);
    return data.subarray(0, bytesRead);
  }
  async close(owner: number, id: string): Promise<void> {
    const c = this.chosen.get(id);
    if (c?.owner !== owner) return;
    this.chosen.delete(id);
    await c.file.close().catch(() => undefined);
  }

  /** That window is gone, and with it whoever would finish these. */
  async release(owner: number): Promise<void> {
    await Promise.all([
      ...[...this.incoming].filter(([, i]) => i.owner === owner).map(([id]) => this.abort(owner, id)),
      ...[...this.chosen].filter(([, c]) => c.owner === owner).map(([id]) => this.close(owner, id)),
    ]);
  }

  private mine<T extends { owner: number }>(from: Map<string, T>, owner: number, id: string): T {
    const x = from.get(id);
    if (x?.owner !== owner) throw new Error('no such file');
    return x;
  }
}
