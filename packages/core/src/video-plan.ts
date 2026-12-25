import type { QualityMode } from '@lremote/protocol';

export interface VideoPlan {
  fps: number;
  bitrate: number;
  maxHeight: number;
  hint: string;
  prefer: RTCDegradationPreference;
  /** The picture may shrink on a weak network, see sharpness.ts. In sharp mode it gets slower instead. */
  adapts: boolean;
  /** Made for a route through TURN. */
  relayed: boolean;
}

/** What is known about the session so far. Leave out what is not known yet. */
export interface VideoFacts {
  /** Pictures per second of the controlled display and of the display it is watched on. */
  hostHz?: number | undefined;
  viewerHz?: number | undefined;
  hardware?: boolean | null | undefined;
  /** Average time to encode one picture, in ms, and the lines that picture had. */
  encodeMs?: number | null | undefined;
  encodedHeight?: number | null | undefined;
  /** Both machines are on one network. */
  lan?: boolean | undefined;
  /** The picture goes through TURN, where traffic is limited and may cost money. */
  relayed?: boolean | undefined;
}

const BASE: Record<QualityMode, Omit<VideoPlan, 'relayed'>> = {
  auto: { fps: 60, bitrate: 15_000_000, maxHeight: 1440, hint: 'motion', prefer: 'maintain-resolution', adapts: true },
  sharp: { fps: 60, bitrate: 30_000_000, maxHeight: 4320, hint: 'detail', prefer: 'maintain-resolution', adapts: false },
  smooth: { fps: 60, bitrate: 12_000_000, maxHeight: 1080, hint: 'motion', prefer: 'maintain-resolution', adapts: true },
};
export const MAX_FPS = 120;
/** At most 3.6 GB an hour, 5.4 GB in sharp mode; a screen at rest takes far less. */
const RELAY_BITRATE: Record<QualityMode, number> = { auto: 8_000_000, sharp: 12_000_000, smooth: 8_000_000 };

/**
 * Starts from a setting every machine can manage and asks for more only when it is known to fit: 60 pictures a second
 * become up to 120 when both displays show them, and "auto" stops shrinking 4K, if a hardware encoder has the time and
 * the network is local. `before` keeps a plan from going back and forth around a limit.
 */
export function videoPlan(mode: QualityMode, f: VideoFacts, before?: VideoPlan): VideoPlan {
  const plan: VideoPlan = { ...BASE[mode], relayed: !!f.relayed };
  if (f.relayed) plan.bitrate = RELAY_BITRATE[mode];
  if (!f.hardware || !f.lan || f.encodeMs == null) return plan;
  const fps = Math.min(Math.round(f.hostHz ?? 60), Math.round(f.viewerHz ?? 60), MAX_FPS);
  /** Encoding may use this share of the time between two pictures. Work grows with the number of pixels. */
  const fits = (rate: number, lines: number, share: number) => {
    const scale = f.encodedHeight ? Math.max(1, (lines / f.encodedHeight) ** 2) : 1;
    return f.encodeMs! * scale <= (1000 / rate) * share;
  };
  // Sharp mode is for text: it spends the time on detail instead.
  if (mode !== 'sharp' && fps > 60 && fits(fps, plan.maxHeight, before && before.fps > 60 ? 0.9 : 0.6)) plan.fps = fps;
  if (mode === 'auto' && fits(plan.fps, 2160, before && before.maxHeight > 1440 ? 0.9 : 0.6)) plan.maxHeight = 2160;
  if (plan.fps > 60 || plan.maxHeight > BASE[mode].maxHeight) plan.bitrate = 40_000_000;
  return plan;
}

/**
 * The relay's monthly limit has to last. With plenty left the plan decides; when it runs low the picture gets coarser
 * instead of the session ending. `left` in bytes; the limit counts the last 31 days.
 */
export function relayAllowance(left: number): number {
  if (left > 300e9) return Infinity;
  if (left > 150e9) return 5_000_000;
  return left > 50e9 ? 3_500_000 : 2_500_000;
}
