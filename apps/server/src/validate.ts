import type { DeviceRegistration, Platform } from '@noidesk/protocol';
import { fail } from './limits.js';

const PLATFORMS: readonly Platform[] = ['mac', 'windows', 'linux', 'ios', 'android', 'web'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const bad = (what: string) => fail(400, 'invalid', what);

export function str(v: unknown, name: string, max: number, min = 1): string {
  if (typeof v !== 'string' || v.length < min || v.length > max) throw bad(`${name} không hợp lệ`);
  return v;
}
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
export function uuid(v: unknown, name = 'id'): string {
  if (!isUuid(v)) throw bad(`${name} không hợp lệ`);
  return v;
}
export function email(v: unknown): string {
  const e = str(v, 'Email', 254).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw bad('Email không hợp lệ');
  return e;
}
export function newPassword(v: unknown): string {
  if (typeof v !== 'string' || v.length < 12) throw fail(400, 'weak_password', 'Mật khẩu cần ít nhất 12 ký tự.');
  if (v.length > 200) throw bad('Mật khẩu quá dài');
  if (new Set(v).size < 5) throw fail(400, 'weak_password', 'Mật khẩu lặp lại quá nhiều ký tự.');
  return v;
}
export const deviceName = (v: unknown) => {
  // Tên hiện trong hộp thoại xin phép, nên bỏ ký tự điều khiển và ký tự đảo chiều chữ.
  const s = str(v, 'Tên thiết bị', 80).replace(/[\p{C}]/gu, '').trim();
  if (!s) throw bad('Tên thiết bị không hợp lệ');
  return s;
};
export function registration(v: unknown): DeviceRegistration {
  if (!v || typeof v !== 'object') throw bad('Thiếu thông tin thiết bị');
  const d = v as Record<string, unknown>;
  if (!PLATFORMS.includes(d['platform'] as Platform)) throw bad('Nền tảng không hợp lệ');
  const publicKey = str(d['publicKey'], 'Khoá công khai', 87, 87);
  if (!/^[A-Za-z0-9_-]+$/.test(publicKey)) throw bad('Khoá công khai không hợp lệ');
  return {
    name: deviceName(d['name']),
    platform: d['platform'] as Platform,
    canHost: d['canHost'] === true && ['mac', 'windows', 'linux'].includes(d['platform'] as string),
    publicKey,
  };
}
