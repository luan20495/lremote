import type { DoorCalls } from './door.js';
import type { FileCalls } from './files.js';

export interface Status {
  settings: { hosting: boolean; access?: 'direct' | 'ask'; unattended: Record<string, string>; askWho: boolean; answers: string[]; clipboard: boolean; files: boolean; keepAwake: boolean; onboarded: boolean; lookForUpdates: boolean; tunnel: boolean; door: boolean };
  permissions: { needed: boolean; screen: boolean; input: boolean };
  controlledBy: string | null;
  agent: { signedIn: boolean; link: string };
  autostart: boolean;
  server: LocalServer | null;
  service: { supported: boolean; on: boolean; busy: boolean; outdated: boolean };
  /** Windows: control of administrator windows. `devices`: the keys allowed in. */
  admin: { supported: boolean; on: boolean; busy: boolean; outdated: boolean; host: string | null; devices: string[] };
  /** off: this app has no key to check updates with. by-hand: the whole app has to be installed again. */
  update:
    | { is: 'off' | 'none' | 'looking' | 'installing' }
    | { is: 'ready' | 'by-hand'; version: string; notes: string; error?: string }
    | { is: 'saved'; version: string; name: string }
    | { is: 'fetching'; version: string; part: number }
    | { is: 'unknown'; error: string };
  /** Cloudflare's program for the way in from the internet; see tunnel.ts in the main process. */
  tunnel: { is: 'off' | 'no-program' | 'no-config' | 'wrong-config' | 'asleep' | 'starting' | 'up' | 'retrying'; name: string | null; config: string; why?: 'port' | 'key' | 'unread' | 'more' };
  /** What this machine's router says about opening a port; see door/door.ts in the main process. */
  door: { is: 'off' | 'looking' | 'no-router' | 'silent' | 'shared' } | { is: 'ready'; by: string };
}
export interface LocalServer {
  port: number;
  tunnel: number | null;
  code: string;
  addresses: string[];
  /** Cloudflare's code before the web page, as the running server has it. */
  access?: { on: false } | { on: true; team: string; wrong?: 'ACCESS_TEAM' | 'ACCESS_AUD' };
  /** The version Windows runs as a service, if it does. */
  service?: string;
}
export interface DesktopApi extends DoorCalls {
  info(): Promise<{ platform: 'mac' | 'windows' | 'linux'; name: string; version: string; /** What this macOS calls the permissions. */ macNames?: { screen: { title: string; how?: string }; input: { title: string; how?: string } } }>;
  status(): Promise<Status>;
  onStatus(fn: (s: Status) => void): void;
  setSettings(p: Partial<Status['settings']>): Promise<Status>;
  setAutostart(on: boolean): Promise<Status>;
  requestPermission(kind: 'screen' | 'input'): Promise<void>;
  /** null turns it off. */
  setUnattended(id: string, publicKey: string | null): Promise<Status>;
  startServer(): Promise<LocalServer>;
  serverConfig(): Promise<string>;
  /** The settings file as it is now. `access`: it names a Cloudflare application. `unread`: lines that do not count. */
  serverSettings(): Promise<{ access: boolean; unread: { line: number; why: 'hash' | 'unknown' }[] }>;
  /** Windows only. Asks the person, then Windows asks for administrator rights. */
  service(what: 'on' | 'off' | 'update' | 'config'): Promise<void>;
  /**
   * Windows only: control of administrator windows, prompts and the lock screen, for these device keys. Windows asks for
   * administrator rights once, and the server's service is brought to this version along with it. The list replaces the last one; null turns it off.
   */
  adminInput(to: { host: string; devices: string[] } | null): Promise<void>;
  /** These two only work on the machine that runs the server. false: the person pressed Cancel. */
  serverEmails(): Promise<string[]>;
  resetPassword(email: string, next: string): Promise<boolean>;
  stopServer(): Promise<void>;
  identityChanged(): Promise<void>;
  lookForUpdate(): Promise<void>;
  /** Fetches and installs the version in `status.update`. The app closes and opens again. */
  update(): Promise<void>;
  /** Opens the page with all versions. */
  releases(): Promise<void>;
  tunnel(on: boolean): Promise<void>;
  /** Lets the person choose the settings file of the tunnel. */
  tunnelConfig(): Promise<void>;
  /** Lets sessions ask the router for a port, or no longer. */
  door(on: boolean): Promise<void>;
  /** Starts the receiving side again, unless a session is on. */
  reachAgain(): Promise<void>;
  stopSession(): Promise<void>;
  macFullscreen(on: boolean): Promise<number>;
  /** Pictures per second of the display that shows this window. */
  refreshRate(): Promise<number>;
  /** Keeps this machine and its display awake while a session is shown. */
  watching(on: boolean): Promise<void>;
  /** This machine just woke up. */
  onResume(fn: () => void): void;
  /** Touch ID, the Mac's password or Windows Hello. */
  who(name: string): Promise<'yes' | 'no' | 'unavailable'>;
  /** After an ApiError 'access_needed': Cloudflare's code by email, in a window of its own. null: closed. */
  pass(serverUrl: string): Promise<string | null>;
  /** Shortcuts that macOS would keep for itself, in full screen. Returns a function that stops listening. */
  onKey(fn: (code: string, down: boolean) => void): () => void;
  connect(id: string, name: string): Promise<void>;
  checkCert(origin: string): Promise<{ fingerprint: string; code: string } | null>;
  pinCert(origin: string, fingerprint: string): Promise<boolean>;
  readClipboard(): Promise<string>;
  writeClipboard(t: string): Promise<void>;
  files: FileCalls;
}
export const desktop = (window as unknown as { desktop: DesktopApi }).desktop;
