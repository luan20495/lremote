import type { Mode } from '@lremote/core/touch';

/** Preferences kept in this browser. Private mode may forbid writes, in which case only the preference is lost. */
const store = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* ignored */ } },
};
// Preferences were saved under the app's first name until 0.1.4.
for (const k of ['mode', 'guide', 'swap', 'home-hint']) {
  const old = store.get(`noidesk-${k}`);
  if (old !== null && store.get(`lremote-${k}`) === null) store.set(`lremote-${k}`, old);
}

export const savedMode = (tablet: boolean): Mode => (store.get('lremote-mode') as Mode | null) ?? (tablet ? 'touch' : 'pointer');
export const saveMode = (m: Mode) => store.set('lremote-mode', m);
export const guideSeen = () => store.get('lremote-guide') === '1';
export const setGuideSeen = () => store.set('lremote-guide', '1');

export const savedSwap = () => store.get('lremote-swap') !== '0';
export const saveSwap = (on: boolean) => store.set('lremote-swap', on ? '1' : '0');
export const homeHintSeen = () => store.get('lremote-home-hint') === '1';
export const setHomeHintSeen = () => store.set('lremote-home-hint', '1');

/** The computer controlled last, listed first. */
export const lastHost = () => store.get('lremote-last-host');
export const saveLastHost = (id: string) => store.set('lremote-last-host', id);
