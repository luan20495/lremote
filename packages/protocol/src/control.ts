export interface DisplayInfo {
  id: string;
  label: string;
  width: number;
  height: number;
  primary: boolean;
  /** Pictures per second of the display. */
  hz?: number;
}

export type QualityMode = 'auto' | 'sharp' | 'smooth';

/** In characters, for one message. Longer texts, and those with more bytes than one message may have, take the `files` channel. */
export const MAX_CLIPBOARD = 200_000;

/** Controlled machine -> controlling machine, `control` channel. */
export type HostControl =
  | { t: 'info'; name: string; platform: string; displays: DisplayInfo[]; active: string; clipboard: boolean; canInput: boolean; /** The machine is at its lock screen. */ locked?: boolean; /** The window in use runs as administrator, and Windows drops input for it. */ refused?: boolean }
  | { t: 'clip'; text: string }
  /** What was copied over there is too long to send, with its length in characters. */
  | { t: 'clip-long'; length: number }
  /**
   * The pointer of the controlled machine changed shape. Only for viewers that asked with `view`. `png` is base64 and
   * comes once per id; x and y are the hot spot and `scale` the pixels per point, for sharp displays. No id: hidden.
   */
  | { t: 'cursor'; id?: string; png?: string; x?: number; y?: number; scale?: number }
  /**
   * Windows, with control of administrator windows turned on: `key` invites the viewer to prove itself to the helper that
   * presses the keys, see guard.ts. `on` says whether the helper takes its events from now on; while it does, the viewer
   * sends them encrypted, as binary messages on the same two channels.
   */
  | { t: 'guard'; key: string }
  | { t: 'guard'; on: boolean }
  /**
   * Sent every 2 seconds. `encodeMs` is the average time to encode one frame. `shrunk`: the picture is that many times
   * smaller than the plan has it, because of the network. `quantiser` (0 to 51, high is coarse) and `roomKbps`, what the
   * network can take, tell why.
   */
  | { t: 'stats'; shrunk?: number; quantiser?: number | null; roomKbps?: number | null; encodeMs: number | null; hardware: boolean | null; encoder: string | null; limitedBy: 'none' | 'cpu' | 'bandwidth' | null };

/** Controlling machine -> controlled machine, `control` channel. */
export type Pace = 'full' | 'slow' | 'none';
export type ViewerControl =
  | { t: 'display'; id: string }
  | { t: 'quality'; mode: QualityMode }
  /**
   * What the viewer can use: pictures per second of its display, and whether it draws the pointer itself. `relay`: the
   * session goes through TURN, which the host cannot always tell. Sent whenever that changes. `pace`: nobody has used the
   * session for a while (slow) or nobody can see it (none). Any input ends that, without a message.
   */
  | { t: 'view'; hz?: number; cursor?: boolean; relay?: boolean; pace?: Pace }
  /** The answer to the `guard` invitation. */
  | { t: 'guard'; key: string; sig: string }
  | { t: 'clip'; text: string };

/** A P-256 public key as this project writes them: 65 bytes in base64url. */
export const isKey = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{87}$/.test(v);

export function parseViewerControl(raw: unknown): ViewerControl | null {
  const m = parseObject(raw);
  if (!m) return null;
  switch (m['t']) {
    case 'display':
      return typeof m['id'] === 'string' && m['id'].length < 100 ? { t: 'display', id: m['id'] } : null;
    case 'quality':
      return m['mode'] === 'auto' || m['mode'] === 'sharp' || m['mode'] === 'smooth' ? { t: 'quality', mode: m['mode'] } : null;
    case 'view': {
      const hz = m['hz'];
      return { t: 'view', ...(typeof hz === 'number' && hz >= 1 && hz <= 1000 ? { hz } : {}), ...(typeof m['cursor'] === 'boolean' ? { cursor: m['cursor'] } : {}), ...(typeof m['relay'] === 'boolean' ? { relay: m['relay'] } : {}), ...(m['pace'] === 'full' || m['pace'] === 'slow' || m['pace'] === 'none' ? { pace: m['pace'] } : {}) };
    }
    case 'guard':
      return isKey(m['key']) && typeof m['sig'] === 'string' && /^[A-Za-z0-9_-]{86}$/.test(m['sig']) ? { t: 'guard', key: m['key'], sig: m['sig'] } : null;
    case 'clip':
      return typeof m['text'] === 'string' && m['text'].length <= MAX_CLIPBOARD ? { t: 'clip', text: m['text'] } : null;
    default:
      return null;
  }
}

export function parseObject(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'string') return null;
  try {
    const v: unknown = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
