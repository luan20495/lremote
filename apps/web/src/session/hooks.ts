import type { ViewerSession } from '@lremote/core';
import { useCallback, useEffect, useState, type RefObject } from 'react';

/** A short message that goes away by itself. */
export function useToast(): [string, (text: string) => void] {
  const [toast, setToast] = useState('');
  const say = useCallback((t: string) => setToast(t), []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 3500);
    return () => clearTimeout(t);
  }, [toast]);
  return [toast, say];
}

/** Most hosts let the session in without asking; mention a prompt only when the host does not answer right away. */
export function useSlow(waiting: boolean): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const t = setTimeout(() => setSlow(true), 2500);
    return () => clearTimeout(t);
  }, [waiting]);
  return slow;
}

/** The iPhone keyboard covers the page without resizing it, so fit the frame to the part still visible. */
export function useVisibleHeight(root: RefObject<HTMLElement | null>, on: boolean): void {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!on || !vv) return;
    let frame = 0;
    // While the keyboard slides in, the browser reports many sizes a frame, and each one written lays the page out again.
    const now = () => {
      frame = 0;
      const el = root.current;
      if (!el) return;
      const [height, top] = [`${vv.height}px`, `${vv.offsetTop}px`];
      if (el.style.height !== height) el.style.height = height;
      if (el.style.top !== top) el.style.top = top;
    };
    const fit = () => void (frame ||= requestAnimationFrame(now));
    now();
    vv.addEventListener('resize', fit);
    vv.addEventListener('scroll', fit);
    return () => {
      cancelAnimationFrame(frame);
      vv.removeEventListener('resize', fit);
      vv.removeEventListener('scroll', fit);
    };
  }, [root, on]);
}

/** Rotating a phone to landscape means the user wants a large picture, so enter full screen; portrait brings the toolbar back. */
export function useSideways(on: boolean, turned: (flat: boolean) => void): void {
  useEffect(() => {
    if (!on) return;
    const flat = matchMedia('(orientation: landscape) and (max-height: 500px)');
    const turn = () => turned(flat.matches);
    turn();
    flat.addEventListener('change', turn);
    return () => flat.removeEventListener('change', turn);
  }, [on, turned]);
}

/** Keep the screen on during a session. The browser drops the lock when the page is hidden, so request it again when visible. */
export function useWakeLock(on: boolean): void {
  useEffect(() => {
    if (!on) return;
    let lock: WakeLockSentinel | null = null;
    let over = false;
    const ask = () => {
      if (document.hidden) return;
      navigator.wakeLock?.request('screen').then((l) => { if (over) void l.release(); else lock = l; }, () => undefined);
    };
    ask();
    document.addEventListener('visibilitychange', ask);
    return () => {
      over = true;
      document.removeEventListener('visibilitychange', ask);
      void lock?.release();
    };
  }, [on]);
}

/** Tells the other machine how many pictures a second this display shows, where that is more than the usual 60. */
export function useRefreshRate(session: ViewerSession, on: boolean): void {
  useEffect(() => {
    if (!on) return;
    let frame = 0;
    const at: number[] = [];
    const tick = (now: number) => {
      at.push(now);
      if (at.length < 40) return void (frame = requestAnimationFrame(tick));
      // The middle one: the first frames after something heavy come late.
      const gap = at.slice(1).map((t, i) => t - at[i]!).sort((a, b) => a - b)[19]!;
      const hz = [72, 75, 90, 100, 120, 144, 165, 240].find((x) => Math.abs(1000 / gap - x) < x * 0.02);
      if (hz) session.setRefreshRate(hz);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [session, on]);
}
