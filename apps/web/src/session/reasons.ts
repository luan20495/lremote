import { APP_NAME, reasonText } from '@lremote/core';

const REASONS: Record<string, string> = {
  'link-lost': 'Mất kết nối tới máy chủ trong lúc chờ. Kiểm tra mạng rồi kết nối lại.',
  device_pending: 'Trình duyệt này chưa được duyệt.',
  timeout: 'Máy kia không trả lời hoặc không ai bấm đồng ý.',
};
export const why = (r: string) => REASONS[r] ?? reasonText(r);
/** What the person can do about it. */
export const HINTS: Record<string, string> = {
  denied: 'Nếu bấm nhầm, bạn có thể gửi lại yêu cầu.',
  'no-permission': `Mở ${APP_NAME} trên máy đó và cấp quyền ghi màn hình.`,
};
/** Longest wait for someone at the host. The desktop app reports its own timeout sooner. */
export const WAIT_MS = 120_000;
/** Give up if the server is lost for longer than this while waiting. For shorter gaps the core reconnects and resumes the session. */
export const LINK_MS = 20_000;
/** Reconnect automatically on wake-up after sleep or a dropped network; any other reason is left to the user. */
export const RETRY = new Set(['link-failed', 'disconnected']);
