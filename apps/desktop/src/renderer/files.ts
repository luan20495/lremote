import { FileRefusal, type FileProblem, type FileSink, type FileSource } from '@lremote/core';

/** What the preload scripts offer for files; see main/file-store.ts. */
export interface FileCalls {
  create(name: string, size: number): Promise<{ id: string } | { why: FileProblem }>;
  write(id: string, data: Uint8Array): Promise<void>;
  /** `from`: tells the person here who sent it. */
  finish(id: string, from?: string): Promise<string>;
  abort(id: string): Promise<void>;
  read(id: string, at: number, length: number): Promise<Uint8Array<ArrayBuffer>>;
  close(id: string): Promise<void>;
  show(id: string): Promise<void>;
}

/** Gather small messages, because every call goes to another process. */
const GATHER = 512 * 1024;

export async function saveFile(files: FileCalls, name: string, size: number, from?: string): Promise<FileSink> {
  const made = await files.create(name, size);
  if ('why' in made) throw new FileRefusal(made.why);
  const { id } = made;
  let parts: Uint8Array[] = [];
  let held = 0;
  let writing: Promise<void> = Promise.resolve();
  const flush = () => {
    if (!held) return;
    const all = new Uint8Array(held);
    let at = 0;
    for (const p of parts) {
      all.set(p, at);
      at += p.length;
    }
    [parts, held] = [[], 0];
    writing = writing.then(() => files.write(id, all));
    // The next write() or finish() hears about it.
    writing.catch(() => undefined);
  };
  return {
    async write(data) {
      parts.push(data);
      held += data.length;
      if (held < GATHER) return;
      // One block may be on its way to the disk while the next one fills.
      const before = writing;
      flush();
      await before;
    },
    async finish() {
      flush();
      await writing;
      await files.finish(id, from);
    },
    abort: () => void writing.catch(() => undefined).then(() => files.abort(id)),
    show: () => void files.show(id),
  };
}

export const chosenFile = (files: FileCalls, f: { id: string; name: string; size: number }): FileSource => ({
  name: f.name, size: f.size, read: (at, length) => files.read(f.id, at, length), close: () => void files.close(f.id),
});
