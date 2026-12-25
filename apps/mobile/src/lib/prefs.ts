/** Non-sensitive choices kept on the device. The device key lives in IndexedDB and cannot be exported. */
import { useState } from 'preact/hooks';
import type { Mode } from '@lremote/core/touch';
import type { QualityMode } from '@lremote/core';

interface Prefs { server: string; email: string; mode: Mode | ''; quality: QualityMode; hintSeen: boolean; swapKeys: boolean }
const DEFAULTS: Prefs = { server: '', email: '', mode: '', quality: 'auto', hintSeen: false, swapKeys: true };

function load(): Prefs {
  try {
    return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem('lremote') ?? '{}') as Partial<Prefs>) };
  } catch {
    return { ...DEFAULTS };
  }
}
export const prefs = load();
export function setPref<K extends keyof Prefs>(k: K, v: Prefs[K]): void {
  prefs[k] = v;
  localStorage.setItem('lremote', JSON.stringify(prefs));
}
export function usePref<K extends keyof Prefs>(k: K): [Prefs[K], (v: Prefs[K]) => void] {
  const [v, set] = useState(prefs[k]);
  return [v, (n) => { setPref(k, n); set(() => n); }];
}
