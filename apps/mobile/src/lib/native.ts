import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { Clipboard } from '@capacitor/clipboard';
import { Haptics, ImpactStyle } from '@capacitor/haptics';
import { Keyboard } from '@capacitor/keyboard';
import { KeepAwake } from '@capacitor-community/keep-awake';
import type { Platform } from '@noidesk/core';

/** Every call into native iOS and Android code. In a browser, during development, these are no-ops. */
const native = Capacitor.isNativePlatform();
const quiet = (p: Promise<unknown>) => void p.catch(() => undefined);

export const platform = Capacitor.getPlatform() as Extract<Platform, 'ios' | 'android' | 'web'>;
export const isApple = platform === 'ios' || /Mac|iPhone|iPad/.test(navigator.userAgent);
export const isTablet = Math.min(screen.width, screen.height) >= 600;

export const defaultName =
  platform === 'ios' || /iPhone|iPad/.test(navigator.userAgent) ? (isTablet ? 'iPad' : 'iPhone')
  : platform === 'android' || /Android/.test(navigator.userAgent) ? (isTablet ? 'Máy tính bảng Android' : 'Điện thoại Android')
  : 'Trình duyệt';

export const buzz = () => void (native && quiet(Haptics.impact({ style: ImpactStyle.Medium })));
export const keepAwake = (on: boolean) => void (native && quiet(on ? KeepAwake.keepAwake() : KeepAwake.allowSleep()));

export async function readClipboard(): Promise<string> {
  if (!native) return navigator.clipboard.readText();
  const r = await Clipboard.read();
  return r.type === 'text/plain' ? r.value : '';
}
export const writeClipboard = (text: string): Promise<void> =>
  native ? Clipboard.write({ string: text }) : navigator.clipboard.writeText(text);

/** The user dismissed the on-screen keyboard with the OS's own button. */
export function onKeyboardHidden(fn: () => void): () => void {
  if (!native) return () => {};
  const h = Keyboard.addListener('keyboardDidHide', fn);
  return () => void h.then((x) => x.remove());
}

// --- Android back button: whatever opened last closes first. ---
const backStack: (() => void)[] = [];
export function onBack(fn: () => void): () => void {
  backStack.push(fn);
  return () => {
    const i = backStack.lastIndexOf(fn);
    if (i >= 0) backStack.splice(i, 1);
  };
}
export function goBack(): boolean {
  const fn = backStack.at(-1);
  fn?.();
  return !!fn;
}

export function setup(): void {
  if (!native) return;
  quiet(App.addListener('backButton', () => {
    if (!goBack()) quiet(App.minimizeApp());
  }));
  // The "Done" bar above the iOS keyboard takes the space of the key row.
  if (platform === 'ios') quiet(Keyboard.setAccessoryBarVisible({ isVisible: false }));
}
