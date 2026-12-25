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
    const fit = () => {
      const el = root.current;
      if (!el) return;
      el.style.height = `${vv.height}px`;
      el.style.top = `${vv.offsetTop}px`;
    };
    fit();
    vv.addEventListener('resize', fit);
    vv.addEventListener('scroll', fit);
    return () => {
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
