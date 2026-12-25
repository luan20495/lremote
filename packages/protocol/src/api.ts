/** Data types shared by the server and the apps. */
import type { Passkey } from './who.js';

export type Platform = 'mac' | 'windows' | 'linux' | 'ios' | 'android' | 'web';
export type DeviceStatus = 'pending' | 'approved' | 'revoked';

export interface DeviceView {
  /** For confirming who is there, see who.ts. */
  passkey?: Passkey | null;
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
  /** New devices also need a code from an authenticator app. Missing: this server does not know that step yet. */
  secondStep?: boolean;
  /** Set before 0.1.19, when the password itself still went to the server, through Cloudflare for example. Worth a new one. */
  oldPassword?: boolean;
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
  /** The address it came from, and the country when Cloudflare names one: "203.0.113.5 VN". */
  place?: string | null;
  /** The same thing this often on one day from one place; `at` is the last time. */
  count?: number;
}

/** What the owner should hear about at once, on every approved device but the one that did it. `kind` as in the history. */
export interface Alert {
  kind: string;
  detail: string | null;
  place: string | null;
}

export interface IceAnswer {
  iceServers: { urls: string | string[]; username?: string; credential?: string }[];
  /** Bytes that may still go through TURN; left out when nothing is metered. At 0 the list holds no TURN. */
  relayLeft?: number;
}

/** Traffic through metered TURN over the last `days` days, in bytes. */
export interface RelayUsage {
  used: number;
  limit: number;
  days: number;
}

export type ServerMessage =
  | { t: 'ready' }
  | { t: 'devices' }
  | { t: 'signed-out' }
  | ({ t: 'alert' } & Alert)
  | { t: 'session.incoming'; sessionId: string; from: string }
  | { t: 'signal'; sessionId: string; from: string; body: string; sig: string }
  | { t: 'session.ended'; sessionId: string; reason: string }
  /** To the host: the viewer of this session has just proved the account's password. */
  | { t: 'session.confirmed'; sessionId: string }
  /** The other side came back to a session the server had given up on. A device still in it answers with session.resume. */
  | { t: 'session.back'; sessionId: string }
  /** Answers `relay`: bytes that may still go through TURN before the server's limit. */
  | { t: 'relay.left'; bytes: number }
  | { t: 'error'; code: string; sessionId?: string }
  | { t: 'pong' };

export type ClientMessage =
  /** `meters`: this host counts what it sends through TURN. Without that the server hands out no metered TURN for its sessions. */
  | { t: 'auth'; token: string; role: 'ui' | 'host'; v: number; meters?: true }
  | { t: 'session.open'; sessionId: string; hostId: string }
  | { t: 'signal'; sessionId: string; body: string; sig: string }
  | { t: 'session.end'; sessionId: string; reason: string }
  /** After the message link reconnects: take back a running session. */
  | { t: 'session.resume'; sessionId: string }
  /** From the host: bytes that went through TURN since its last report. */
  | { t: 'relay'; sessionId: string; bytes: number }
  | { t: 'ping' };

/** Bump when a change stops an old version from talking to a new one. See docs/PROTOCOL.md. */
export const PROTOCOL_VERSION = 1;
