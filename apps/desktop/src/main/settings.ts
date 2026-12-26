import { app } from 'electron';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface Settings {
  /** Let other devices control this machine. */
  hosting: boolean;
  /**
   * 'direct': approved devices with a valid signature chain connect without asking. 'ask': ask every session.
   * Unset on machines installed with 0.1.2 or earlier: they keep asking until someone at the machine chooses.
   */
  access?: 'direct' | 'ask';
  /**
   * Used only when access is 'ask': single devices that connect without asking, id -> public key. The key is
   * recorded so the server cannot give that id to another device.
   */
  unattended: Record<string, string>;
  /** Whoever controls this machine shows at the start of each session that it is them: Face ID, a fingerprint or a password. */
  askWho: boolean;
  /** Keys of the devices that have come with an app that can answer. The others are let in without a question until they do, so that updating one machine first locks nobody out. */
  answers: string[];
  clipboard: boolean;
  /** Controlling devices may send files here, and get the ones that a person chooses on this screen. */
  files: boolean;
  /** The first-run screens are done. */
  onboarded: boolean;
  /** Self-signed certificates the person has confirmed: "host:port" -> SHA-256 fingerprint. */
  pins: Record<string, string>;
  /** Keep the machine awake while control is allowed; the display may still turn off. */
  keepAwake: boolean;
  /** This machine runs the server for the local network. */
  runServer: boolean;
  /** Ask the release page a few times a day whether there is a newer version. Nothing is fetched or installed without a press. */
  lookForUpdates: boolean;
  /** Run Cloudflare's program for the way in from the internet, see tunnel.ts. */
  tunnel: boolean;
  /** Its settings file, where that is not in the usual place. */
  tunnelConfig?: string;
  /** Ask this machine's router for a port when a session finds no direct route, see door/door.ts. */
  door: boolean;
  /** Windows runs that server as a service, so it works before anyone signs in. */
  service?: boolean;
}

const DEFAULTS: Settings = { hosting: false, unattended: {}, askWho: true, answers: [], clipboard: true, files: true, onboarded: false, pins: {}, runServer: false, keepAwake: false, lookForUpdates: true, tunnel: false, door: false };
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

/** From the interface: take only the allowed keys with the right types. */
export function cleanPatch(v: unknown): Partial<Settings> {
  const p = (v ?? {}) as Record<string, unknown>;
  return {
    ...(typeof p['hosting'] === 'boolean' ? { hosting: p['hosting'] } : {}),
    ...(p['access'] === 'direct' || p['access'] === 'ask' ? { access: p['access'] } : {}),
    ...(typeof p['clipboard'] === 'boolean' ? { clipboard: p['clipboard'] } : {}),
    ...(typeof p['askWho'] === 'boolean' ? { askWho: p['askWho'] } : {}),
    ...(typeof p['files'] === 'boolean' ? { files: p['files'] } : {}),
    ...(typeof p['keepAwake'] === 'boolean' ? { keepAwake: p['keepAwake'] } : {}),
    ...(typeof p['lookForUpdates'] === 'boolean' ? { lookForUpdates: p['lookForUpdates'] } : {}),
    ...(typeof p['onboarded'] === 'boolean' ? { onboarded: p['onboarded'] } : {}),
  };
}

/** The machine allows control but has not been told about direct mode, new in 0.1.3. */
export const accessUndecided = () => settings().onboarded && settings().hosting && !settings().access;
