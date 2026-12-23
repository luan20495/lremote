export interface DisplayInfo {
  id: string;
  label: string;
  width: number;
  height: number;
  primary: boolean;
}

export type QualityMode = 'auto' | 'sharp' | 'smooth';

export const MAX_CLIPBOARD = 200_000;

/** Máy bị điều khiển -> máy điều khiển, kênh `control`. */
export type HostControl =
  | { t: 'info'; name: string; platform: string; displays: DisplayInfo[]; active: string; clipboard: boolean; canInput: boolean; /** Máy đang ở màn hình khoá. */ locked?: boolean }
  | { t: 'clip'; text: string }
  /** Gửi mỗi 2 giây. `encodeMs` là thời gian nén trung bình một hình. */
  | { t: 'stats'; encodeMs: number | null; hardware: boolean | null; encoder: string | null; limitedBy: 'none' | 'cpu' | 'bandwidth' | null };

/** Máy điều khiển -> máy bị điều khiển, kênh `control`. */
export type ViewerControl =
  | { t: 'display'; id: string }
  | { t: 'quality'; mode: QualityMode }
  | { t: 'clip'; text: string };

export function parseViewerControl(raw: unknown): ViewerControl | null {
  const m = parseObject(raw);
  if (!m) return null;
  switch (m['t']) {
    case 'display':
      return typeof m['id'] === 'string' && m['id'].length < 100 ? { t: 'display', id: m['id'] } : null;
    case 'quality':
      return m['mode'] === 'auto' || m['mode'] === 'sharp' || m['mode'] === 'smooth' ? { t: 'quality', mode: m['mode'] } : null;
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
