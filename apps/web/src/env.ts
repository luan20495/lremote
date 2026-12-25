import { ApiError } from '@lremote/core';
import { deviceName } from './device-name.js';

const ua = navigator.userAgent;
export const viewerIsMac = /Mac|iPhone|iPad/.test(navigator.platform);

/** A finger is the primary input: phones and tablets. */
export const touchFirst = matchMedia('(pointer: coarse)').matches;
export const isTablet = Math.min(screen.width, screen.height) >= 600;
/** Browsers on iPhone and iPad. A page cannot hide the browser's bars unless it is opened from the Home Screen. */
const ios = /iPhone|iPad|iPod/.test(ua) || (/Mac/.test(ua) && navigator.maxTouchPoints > 1);
const standalone = matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches || (navigator as { standalone?: boolean }).standalone === true;
export const needsHomeScreen = ios && !standalone && !document.fullscreenEnabled;
export const defaultDeviceName = deviceName(ua, navigator.maxTouchPoints, Math.min(screen.width, screen.height));

/** Why this browser cannot be used, or null. */
export const unsupported: string | null = !window.isSecureContext || !crypto.subtle
  ? 'Trang này cần mở qua https để tạo khoá bảo mật cho thiết bị.'
  : !('RTCPeerConnection' in window)
    ? 'Trình duyệt này không hỗ trợ WebRTC hoặc đã tắt nó, nên không nhận được hình từ máy kia.'
    : !('indexedDB' in window)
      ? 'Trình duyệt này không cho lưu khoá thiết bị.'
      : null;

export function errorText(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  console.error('LRemote web:', e);
  return 'Có lỗi ngoài dự kiến. Tải lại trang rồi thử lại.';
}

const PLATFORMS: Record<string, string> = { mac: 'Mac', windows: 'Windows', linux: 'Linux', ios: 'iPhone hoặc iPad', android: 'Android', web: 'Trình duyệt' };
export const platformText = (p: string) => PLATFORMS[p] ?? p;

const day = (d: Date) => Math.floor((d.getTime() - d.getTimezoneOffset() * 60_000) / 86_400_000);
const clock = new Intl.DateTimeFormat('vi', { timeStyle: 'short' });
export const clockText = (d: Date) => clock.format(d);
/** The day alone: today and yesterday by name, and the year only when it is another one. */
export function dayText(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const ago = day(now) - day(d);
  if (ago === 0) return 'Hôm nay';
  if (ago === 1) return 'Hôm qua';
  return d.getFullYear() === now.getFullYear() ? `${d.getDate()}/${d.getMonth() + 1}` : `${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`;
}
export function timeText(iso: string): string {
  const on = dayText(iso);
  return on === 'Hôm nay' ? clockText(new Date(iso)) : `${clockText(new Date(iso))} ${on.startsWith('Hôm') ? 'hôm qua' : on}`;
}
