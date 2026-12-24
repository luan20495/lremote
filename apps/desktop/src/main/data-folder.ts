import { app } from 'electron';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

/** Rebuilt by Chromium when missing, or tied to a running program. */
const SKIP = /^(.*Cache|Crashpad|Singleton.*|lockfile|DevToolsActivePort|MOVED\.txt)$/;

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true, recursive: true }).filter((e) => e.isFile()).map((e) => relative(dir, join(e.parentPath, e.name)));
const digest = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

/**
 * Copies the data of the app's first name, NoiDesk, into the current folder, reads every file back, and leaves the
 * old folder as it was. settings.json arrives last, so an interrupted copy simply starts over next time.
 */
export function copyData(from: string, to: string): void {
  const part = `${to}.partial`;
  rmSync(part, { recursive: true, force: true });
  mkdirSync(part, { recursive: true, mode: 0o700 });
  const entries = readdirSync(from).filter((n) => !SKIP.test(n));
  for (const n of entries) cpSync(join(from, n), join(part, n), { recursive: true, preserveTimestamps: true });
  for (const f of files(part)) if (digest(join(part, f)) !== digest(join(from, f))) throw new Error(`copy differs: ${f}`);
  mkdirSync(to, { recursive: true, mode: 0o700 });
  for (const n of entries.sort((a, b) => Number(a === 'settings.json') - Number(b === 'settings.json'))) {
    rmSync(join(to, n), { recursive: true, force: true });
    renameSync(join(part, n), join(to, n));
  }
  rmSync(part, { recursive: true, force: true });
}

const has = (dir: string) => existsSync(join(dir, 'settings.json')) && statSync(join(dir, 'settings.json')).size > 0;

/** Chooses the data folder. Returns false if the old app is still running, which must not happen while copying. */
export function useDataFolder(folder: string, old: string): boolean {
  app.setPath('userData', folder);
  if (has(folder) || !has(old)) return true;
  // The lock belongs to the data folder, so holding the old one proves nobody is writing there.
  app.setPath('userData', old);
  if (!app.requestSingleInstanceLock()) return false;
  try {
    copyData(old, folder);
    writeFileSync(join(old, 'MOVED.txt'), `LRemote now keeps its data in ${folder}\nThis folder is a leftover copy.\n`);
    app.releaseSingleInstanceLock();
    app.setPath('userData', folder);
  } catch (e) {
    // For example a full disk. Working from the old folder beats losing the account; the next start tries again.
    console.error('data folder:', e instanceof Error ? e.message : e);
    app.releaseSingleInstanceLock();
  }
  return true;
}
