import { ApiError } from '@noidesk/core';

const ua = navigator.userAgent;
export const viewerIsMac = /Mac|iPhone|iPad/.test(navigator.platform);

const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Trình duyệt';
const system = /Windows/.test(ua) ? 'Windows' : /iPad/.test(ua) ? 'iPad' : /iPhone/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : /CrOS/.test(ua) ? 'ChromeOS' : /Mac/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'máy này';
export const defaultDeviceName = `${browser} trên ${system}`;

/** Lý do trình duyệt này không dùng được, hoặc null. */
export const unsupported: string | null = !window.isSecureContext || !crypto.subtle
  ? 'Trang này cần mở qua https để tạo khoá bảo mật cho thiết bị.'
  : !('RTCPeerConnection' in window)
    ? 'Trình duyệt này không hỗ trợ WebRTC hoặc đã tắt nó, nên không nhận được hình từ máy kia.'
    : !('indexedDB' in window)
      ? 'Trình duyệt này không cho lưu khoá thiết bị.'
      : null;

export function errorText(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  console.error('NoiDesk web:', e);
  return 'Có lỗi ngoài dự kiến. Tải lại trang rồi thử lại.';
}

const PLATFORMS: Record<string, string> = { mac: 'Mac', windows: 'Windows', linux: 'Linux', ios: 'iPhone hoặc iPad', android: 'Android', web: 'Trình duyệt' };
export const platformText = (p: string) => PLATFORMS[p] ?? p;

const dateTime = new Intl.DateTimeFormat('vi', { dateStyle: 'short', timeStyle: 'short' });
export const timeText = (iso: string) => dateTime.format(new Date(iso));
