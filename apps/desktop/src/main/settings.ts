import { app } from 'electron';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface Settings {
  /** Cho các thiết bị khác điều khiển máy này. */
  hosting: boolean;
  /**
   * 'direct': thiết bị đã duyệt và đúng chuỗi chữ ký vào thẳng. 'ask': hỏi từng phiên.
   * Chưa có giá trị là máy cài từ bản 0.1.2 trở về trước: vẫn hỏi cho tới khi người ở máy chọn.
   */
  access?: 'direct' | 'ask';
  /**
   * Chỉ dùng khi access là 'ask': thiết bị riêng được vào thẳng, id -> khoá công khai. Ghi cả khoá để
   * máy chủ không thể gán id đó cho một thiết bị khác.
   */
  unattended: Record<string, string>;
  clipboard: boolean;
  /** Đã qua màn hình thiết lập ban đầu. */
  onboarded: boolean;
  /** Chứng chỉ tự ký mà người dùng đã xác nhận: "host:port" -> vân tay SHA-256. */
  pins: Record<string, string>;
  /** Không cho máy ngủ khi đang cho phép điều khiển; màn hình vẫn được tắt. */
  keepAwake: boolean;
  /** Máy này đang làm máy chủ cho mạng nội bộ. */
  runServer: boolean;
}

const DEFAULTS: Settings = { hosting: false, unattended: {}, clipboard: true, onboarded: false, pins: {}, runServer: false, keepAwake: false };
const file = () => join(app.getPath('userData'), 'settings.json');
let cache: Settings | null = null;

export function settings(): Settings {
  if (cache) return cache;
  try {
    cache = { ...DEFAULTS, ...(JSON.parse(readFileSync(file(), 'utf8')) as Partial<Settings>) };
  } catch {
    cache = { ...DEFAULTS };
  }
  return cache;
}

export function saveSettings(patch: Partial<Settings>): Settings {
  cache = { ...settings(), ...patch };
  mkdirSync(dirname(file()), { recursive: true });
  writeFileSync(`${file()}.tmp`, JSON.stringify(cache, null, 2));
  renameSync(`${file()}.tmp`, file());
  return cache;
}

/** Nhận từ giao diện: chỉ lấy đúng những khoá được phép, đúng kiểu. */
export function cleanPatch(v: unknown): Partial<Settings> {
  const p = (v ?? {}) as Record<string, unknown>;
  return {
    ...(typeof p['hosting'] === 'boolean' ? { hosting: p['hosting'] } : {}),
    ...(p['access'] === 'direct' || p['access'] === 'ask' ? { access: p['access'] } : {}),
    ...(typeof p['clipboard'] === 'boolean' ? { clipboard: p['clipboard'] } : {}),
    ...(typeof p['keepAwake'] === 'boolean' ? { keepAwake: p['keepAwake'] } : {}),
    ...(typeof p['onboarded'] === 'boolean' ? { onboarded: p['onboarded'] } : {}),
  };
}

/** Máy đang cho điều khiển mà chưa được báo về cách vào thẳng, có từ bản 0.1.3. */
export const accessUndecided = () => settings().onboarded && settings().hosting && !settings().access;
