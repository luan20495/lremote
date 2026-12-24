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

export const MAX_CLIPBOARD = 200_000;

/** Controlled machine -> controlling machine, `control` channel. */
export type HostControl =
  | { t: 'info'; name: string; platform: string; displays: DisplayInfo[]; active: string; clipboard: boolean; canInput: boolean; /** The machine is at its lock screen. */ locked?: boolean; /** The window in use runs as administrator, and Windows drops input for it. */ refused?: boolean }
  | { t: 'clip'; text: string }
  /**
   * The pointer of the controlled machine changed shape. Only for viewers that asked with `view`. `png` is base64 and
   * comes once per id; x and y are the hot spot and `scale` the pixels per point, for sharp displays. No id: hidden.
   */
  | { t: 'cursor'; id?: string; png?: string; x?: number; y?: number; scale?: number }
  /** Sent every 2 seconds. `encodeMs` is the average time to encode one frame. */
  | { t: 'stats'; encodeMs: number | null; hardware: boolean | null; encoder: string | null; limitedBy: 'none' | 'cpu' | 'bandwidth' | null };

/** Controlling machine -> controlled machine, `control` channel. */
export type ViewerControl =
  | { t: 'display'; id: string }
  | { t: 'quality'; mode: QualityMode }
  /** What the viewer can use: pictures per second of its display, and whether it draws the pointer itself. */
  | { t: 'view'; hz?: number; cursor?: boolean }
  /** Shows the desktop, to get away from a window that takes no remote input. For hosts that report `refused`. */
  | { t: 'desktop' }
  | { t: 'clip'; text: string };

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
      return { t: 'view', ...(typeof hz === 'number' && hz >= 1 && hz <= 1000 ? { hz } : {}), ...(typeof m['cursor'] === 'boolean' ? { cursor: m['cursor'] } : {}) };
    }
    case 'desktop':
      return { t: 'desktop' };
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
