/** Lựa chọn không nhạy cảm, giữ trên máy. Khoá thiết bị nằm riêng trong IndexedDB và không xuất ra được. */
import { useState } from 'preact/hooks';
import type { Mode } from './gestures.ts';
import type { QualityMode } from '@noidesk/core';

interface Prefs { server: string; email: string; mode: Mode | ''; quality: QualityMode; hintSeen: boolean; swapKeys: boolean }
const DEFAULTS: Prefs = { server: '', email: '', mode: '', quality: 'auto', hintSeen: false, swapKeys: true };

function load(): Prefs {
  try {
    return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem('noidesk') ?? '{}') as Partial<Prefs>) };
  } catch {
    return { ...DEFAULTS };
  }
}
export const prefs = load();
export function setPref<K extends keyof Prefs>(k: K, v: Prefs[K]): void {
  prefs[k] = v;
  localStorage.setItem('noidesk', JSON.stringify(prefs));
}
export function usePref<K extends keyof Prefs>(k: K): [Prefs[K], (v: Prefs[K]) => void] {
  const [v, set] = useState(prefs[k]);
  return [v, (n) => { setPref(k, n); set(() => n); }];
}
