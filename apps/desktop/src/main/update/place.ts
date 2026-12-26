/** Which app this is, for updates. */
import { app } from 'electron';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { UPDATE_KEYS } from './keys.js';

export const VERSION = (JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8')) as { version: string }).version;

/** Tests bring a key of their own. Never in a packaged app. */
const test = (name: string) => (app.isPackaged ? undefined : process.env[name]);
/**
 * On Windows the app runs the new installer itself, without a window and without administrator rights. On a Mac it only fetches and checks the
 * new app, and the person puts it in place: macOS guards its programs against each other, and an app that could
 * change its own code would open that door to every other program of the same person.
 */
export const installs = process.platform === 'win32' || test('LREMOTE_UPDATE_INSTALLS') === '1';
export const updateKeys = (): readonly string[] => (test('LREMOTE_UPDATE_KEY') ? [test('LREMOTE_UPDATE_KEY')!] : UPDATE_KEYS);
/** Always the newest release. Whoever answers here cannot make the app take anything: only a signed manifest counts. */
export const RELEASES = test('LREMOTE_UPDATE_URL') ?? 'https://github.com/luan20495/lremote/releases';
export const downloads = () => test('LREMOTE_DOWNLOADS') ?? app.getPath('downloads');
