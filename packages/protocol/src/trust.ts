import { approvalMessage, verifyNamed, type SignedName } from './crypto.js';

/**
 * Chain of trust. An existing device signs each new one, so the controlled machine checks the signatures
 * itself instead of believing the server. A compromised server cannot add a strange device on its own.
 */
export interface DeviceCert {
  id: string;
  publicKey: string;
  approvedBy: string | null;
  approvalSig: string | null;
}

/** Device id -> public key pinned on this very machine. */
/** The approved devices that `id` has let in, directly or through others. */
export function letInBy<T extends DeviceCert & { status: string }>(id: string, all: readonly T[]): T[] {
  const found = new Set([id]);
  for (let more = true; more;) {
    more = false;
    for (const c of all) if (c.approvedBy && found.has(c.approvedBy) && !found.has(c.id)) more = !!found.add(c.id);
  }
  return all.filter((c) => c.id !== id && found.has(c.id) && c.status === 'approved');
}

export type Anchors = Record<string, string>;

const MAX_DEPTH = 32;
const approvalText = (accountId: string, c: DeviceCert) => (name: SignedName) => approvalMessage(accountId, c.id, c.publicKey, name);

export async function isTrusted(
  accountId: string,
  targetId: string,
  certs: DeviceCert[],
  anchors: Anchors,
  revoked: ReadonlySet<string> = new Set(),
  /** Only to catch up with older versions: look at the device itself and not at those that approved it. */
  onlyItself = false,
): Promise<boolean> {
  if (revoked.has(targetId)) return false;
  const byId = new Map(certs.map((c) => [c.id, c]));
  let cur = byId.get(targetId);
  const seen = new Set<string>();
  for (let i = 0; cur && i < MAX_DEPTH; i++) {
    // What a removed device has signed counts for nothing, whenever it signed it.
    if (!onlyItself && revoked.has(cur.id)) return false;
    if (Object.hasOwn(anchors, cur.id)) return anchors[cur.id] === cur.publicKey;
    if (seen.has(cur.id) || !cur.approvedBy || !cur.approvalSig) return false;
    seen.add(cur.id);
    const parent = byId.get(cur.approvedBy);
    if (!parent) return false;
    const ok = await verifyNamed(parent.publicKey, approvalText(accountId, cur), cur.approvalSig);
    if (!ok) return false;
    cur = parent;
  }
  return false;
}

/** The root device of the chain, to be pinned right after this machine is approved. */
export async function findRoot(accountId: string, startId: string, certs: DeviceCert[]): Promise<DeviceCert | null> {
  const byId = new Map(certs.map((c) => [c.id, c]));
  let cur = byId.get(startId);
  for (let i = 0; cur && i < MAX_DEPTH; i++) {
    if (!cur.approvedBy) return cur;
    const parent = byId.get(cur.approvedBy);
    if (!parent || !cur.approvalSig) return null;
    if (!(await verifyNamed(parent.publicKey, approvalText(accountId, cur), cur.approvalSig))) return null;
    cur = parent;
  }
  return null;
}
