import type { Anchors } from '@noidesk/protocol';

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
}

export interface IdentityStore {
  load(): Promise<Identity | null>;
  save(id: Identity): Promise<void>;
  clear(): Promise<void>;
}

/** For browsers and Electron. */
export class IndexedDbStore implements IdentityStore {
  constructor(private readonly name = 'noidesk') {}

  private async run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await new Promise<IDBDatabase>((ok, no) => {
      const r = indexedDB.open(this.name, 1);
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
  load = async () => (await this.run<Identity | undefined>('readonly', (s) => s.get('current'))) ?? null;
  save = async (id: Identity) => void (await this.run('readwrite', (s) => s.put(id, 'current')));
  clear = async () => void (await this.run('readwrite', (s) => s.delete('current')));
}

export class MemoryStore implements IdentityStore {
  private id: Identity | null = null;
  load = async () => this.id;
  save = async (id: Identity) => void (this.id = id);
  clear = async () => void (this.id = null);
}
