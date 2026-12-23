import type { Anchors } from '@noidesk/protocol';

export interface Identity {
  serverUrl: string;
  /** Địa chỉ khác của cùng máy chủ, ví dụ địa chỉ trong mạng nội bộ khi mất internet. */
  altServerUrl?: string;
  accountId: string;
  email: string;
  deviceId: string;
  /** CryptoKey không xuất ra được. IndexedDB lưu được nguyên đối tượng này. */
  privateKey: CryptoKey;
  publicKey: string;
  /** Các khoá đã ghim trên máy này. Máy chủ không đổi được. */
  anchors: Anchors;
  /** Thiết bị máy này từng thấy bị thu hồi. */
  revoked: string[];
}

export interface IdentityStore {
  load(): Promise<Identity | null>;
  save(id: Identity): Promise<void>;
  clear(): Promise<void>;
}

/** Dùng trong trình duyệt và Electron. */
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
