export interface Status {
  settings: { hosting: boolean; access?: 'direct' | 'ask'; unattended: Record<string, string>; clipboard: boolean; keepAwake: boolean; onboarded: boolean };
  permissions: { needed: boolean; screen: boolean; input: boolean };
  controlledBy: string | null;
  agent: { signedIn: boolean; link: string };
  autostart: boolean;
  server: LocalServer | null;
  service: { supported: boolean; on: boolean; busy: boolean; outdated: boolean };
}
export interface LocalServer {
  port: number;
  tunnel: number | null;
  code: string;
  addresses: string[];
  /** The version Windows runs as a service, if it does. */
  service?: string;
}
export interface DesktopApi {
  info(): Promise<{ platform: 'mac' | 'windows' | 'linux'; name: string; version: string }>;
  status(): Promise<Status>;
  onStatus(fn: (s: Status) => void): void;
  setSettings(p: Partial<Status['settings']>): Promise<Status>;
  setAutostart(on: boolean): Promise<Status>;
  requestPermission(kind: 'screen' | 'input'): Promise<void>;
  /** null turns it off. */
  setUnattended(id: string, publicKey: string | null): Promise<Status>;
  startServer(): Promise<LocalServer>;
  serverConfig(): Promise<string>;
  /** Windows only. Asks the person, then Windows asks for administrator rights. */
  service(what: 'on' | 'off' | 'update' | 'config'): Promise<void>;
  /** These two only work on the machine that runs the server. false: the person pressed Cancel. */
  serverEmails(): Promise<string[]>;
  resetPassword(email: string, next: string): Promise<boolean>;
  stopServer(): Promise<void>;
  identityChanged(): Promise<void>;
  stopSession(): Promise<void>;
  macFullscreen(on: boolean): Promise<number>;
  connect(id: string, name: string): Promise<void>;
  checkCert(origin: string): Promise<{ fingerprint: string; code: string } | null>;
  pinCert(origin: string, fingerprint: string): Promise<boolean>;
  readClipboard(): Promise<string>;
  writeClipboard(t: string): Promise<void>;
}
export const desktop = (window as unknown as { desktop: DesktopApi }).desktop;
