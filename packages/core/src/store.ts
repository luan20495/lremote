import { sign, verify, type Anchors } from '@lremote/protocol';

export interface Identity {
  serverUrl: string;
  /** Another address of the same server, for example the local one for when the internet is down. */
  altServerUrl?: string;
  accountId: string;
  email: string;
  deviceId: string;
  /** Non-extractable CryptoKey. IndexedDB can store the object as is. */
  privateKey: CryptoKey;
  publicKey: string;
  /** Keys pinned on this machine. The server cannot change them. */
  anchors: Anchors;
  /** Devices this machine has seen revoked. */
  revoked: string[];
  /** Approvals by revoked devices no longer count here; see LRemoteClient.learn(). */
  strict?: boolean;
  /** Signed in, and has not seen a list as an approved device yet. */
  fresh?: boolean;
  /** Devices that were approved in an earlier list, by id. Only those can be kept when the one that let them in goes. */
  seen?: string[];
  /** Kept by themselves when this machine moved to `strict`: the owner should look at them once. */
  review?: string[];
}

export interface IdentityStore {
  load(): Promise<Identity | null>;
  save(id: Identity): Promise<void>;
  clear(): Promise<void>;
}

/** For browsers and Electron. */
export class IndexedDbStore implements IdentityStore {
  /** previous: the store's name before a rename. Its identity moves over the first time it is needed. */
  constructor(private readonly name = 'lremote', private readonly previous: string | null = null) {}

  private async run<T>(name: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await new Promise<IDBDatabase>((ok, no) => {
      const r = indexedDB.open(name, 1);
      r.onupgradeneeded = () => r.result.createObjectStore('identity');
      r.onsuccess = () => ok(r.result);
      r.onerror = () => no(r.error);
    });
    try {
      return await new Promise<T>((ok, no) => {
        const tx = db.transaction('identity', mode);
        const r = fn(tx.objectStore('identity'));
        tx.oncomplete = () => ok(r.result);
        tx.onerror = () => no(tx.error);
        tx.onabort = () => no(tx.error);
      });
    } finally {
      db.close();
    }
  }
  private read = async (name: string) => (await this.run<Identity | undefined>(name, 'readonly', (s) => s.get('current'))) ?? null;
  private write = async (id: Identity) => void (await this.run(this.name, 'readwrite', (s) => s.put(id, 'current')));
  private forget = async (name: string) => void (await this.run(name, 'readwrite', (s) => s.delete('current')));

  async load(): Promise<Identity | null> {
    const id = await this.read(this.name);
    if (id || !this.previous) return id;
    const old = await this.read(this.previous);
    // Empty may also mean that another window moved it a moment ago, so look once more.
    if (!old) return this.read(this.name);
    await this.write(old);
    // Let go of the old copy only once the new one is proven to hold a working key.
    const copy = await this.read(this.name);
    const probe = 'moved';
    if (!copy || !(await verify(old.publicKey, probe, await sign(copy.privateKey, probe)))) return old;
    await this.forget(this.previous);
    return copy;
  }
  async save(id: Identity): Promise<void> {
    await this.write(id);
    if (this.previous) await this.forget(this.previous);
  }
  async clear(): Promise<void> {
    await this.forget(this.name);
    if (this.previous) await this.forget(this.previous);
  }
}

export class MemoryStore implements IdentityStore {
  private id: Identity | null = null;
  load = async () => this.id;
  save = async (id: Identity) => void (this.id = id);
  clear = async () => void (this.id = null);
}
