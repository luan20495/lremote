import { approvalMessage, verify } from './crypto.js';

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
export type Anchors = Record<string, string>;

const MAX_DEPTH = 32;

export async function isTrusted(
  accountId: string,
  targetId: string,
  certs: DeviceCert[],
  anchors: Anchors,
  revoked: ReadonlySet<string> = new Set(),
): Promise<boolean> {
  if (revoked.has(targetId)) return false;
  const byId = new Map(certs.map((c) => [c.id, c]));
  let cur = byId.get(targetId);
  const seen = new Set<string>();
  for (let i = 0; cur && i < MAX_DEPTH; i++) {
    if (Object.hasOwn(anchors, cur.id)) return anchors[cur.id] === cur.publicKey;
    if (seen.has(cur.id) || !cur.approvedBy || !cur.approvalSig) return false;
    seen.add(cur.id);
    const parent = byId.get(cur.approvedBy);
    if (!parent) return false;
    const ok = await verify(parent.publicKey, approvalMessage(accountId, cur.id, cur.publicKey), cur.approvalSig);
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
    if (!(await verify(parent.publicKey, approvalMessage(accountId, cur.id, cur.publicKey), cur.approvalSig))) return null;
    cur = parent;
  }
  return null;
}
