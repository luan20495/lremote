/** Kiểu dữ liệu dùng chung giữa máy chủ và các ứng dụng. */

export type Platform = 'mac' | 'windows' | 'linux' | 'ios' | 'android' | 'web';
export type DeviceStatus = 'pending' | 'approved' | 'revoked';

export interface DeviceView {
  id: string;
  name: string;
  platform: Platform;
  /** Máy này có thể cho điều khiển (app cài trên Mac hoặc Windows). */
  canHost: boolean;
  publicKey: string;
  status: DeviceStatus;
  approvedBy: string | null;
  approvalSig: string | null;
  createdAt: string;
  lastSeenAt: string | null;
  /** App đang mở và nối tới máy chủ. */
  online: boolean;
  /** Đang sẵn sàng nhận điều khiển. */
  hosting: boolean;
}

export interface Me {
  accountId: string;
  email: string;
  device: DeviceView;
}

export interface AuthResult {
  token: string;
  /** Mốc hết hạn, mili giây. */
  expiresAt: number;
  me: Me;
  /** Chỉ có ở lần đăng ký tài khoản. Máy chủ không lưu bản rõ. */
  recoveryCodes?: string[];
}

export interface DeviceRegistration {
  name: string;
  platform: Platform;
  canHost: boolean;
  publicKey: string;
}

export interface HistoryItem {
  at: string;
  kind: string;
  deviceName: string | null;
  detail: string | null;
}

export type ServerMessage =
  | { t: 'ready' }
  | { t: 'devices' }
  | { t: 'signed-out' }
  | { t: 'session.incoming'; sessionId: string; from: string }
  | { t: 'signal'; sessionId: string; from: string; body: string; sig: string }
  | { t: 'session.ended'; sessionId: string; reason: string }
  | { t: 'error'; code: string; sessionId?: string }
  | { t: 'pong' };

export type ClientMessage =
  | { t: 'auth'; token: string; role: 'ui' | 'host'; v: number }
  | { t: 'session.open'; sessionId: string; hostId: string }
  | { t: 'signal'; sessionId: string; body: string; sig: string }
  | { t: 'session.end'; sessionId: string; reason: string }
  /** Sau khi nối lại kênh tin: nhận lại phiên đang chạy. */
  | { t: 'session.resume'; sessionId: string }
  | { t: 'ping' };

/** Tăng khi đổi gì đó làm bản cũ không nói chuyện được với bản mới. Xem docs/HOP-DONG.md. */
export const PROTOCOL_VERSION = 1;
