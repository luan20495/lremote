/** Data types shared by the server and the apps. */

export type Platform = 'mac' | 'windows' | 'linux' | 'ios' | 'android' | 'web';
export type DeviceStatus = 'pending' | 'approved' | 'revoked';

export interface DeviceView {
  id: string;
  name: string;
  platform: Platform;
  /** This machine can be controlled (the app installed on Mac or Windows). */
  canHost: boolean;
  publicKey: string;
  status: DeviceStatus;
  approvedBy: string | null;
  approvalSig: string | null;
  createdAt: string;
  lastSeenAt: string | null;
  /** The app is open and connected to the server. */
  online: boolean;
  /** Ready to be controlled right now. */
  hosting: boolean;
}

export interface Me {
  accountId: string;
  email: string;
  device: DeviceView;
}

export interface AuthResult {
  token: string;
  /** Expiry time in milliseconds. */
  expiresAt: number;
  me: Me;
  /** Present only when the account is created. The server never stores the plain codes. */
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
  /** After the message link reconnects: take back a running session. */
  | { t: 'session.resume'; sessionId: string }
  | { t: 'ping' };

/** Bump when a change stops an old version from talking to a new one. See docs/PROTOCOL.md. */
export const PROTOCOL_VERSION = 1;
