/**
 * Runs Cloudflare's own program for the way in from the internet, so that no command window has to stay open. The program
 * and its settings are the person's: LRemote neither brings nor changes them, it starts what the guide (docs/vi/INTERNET.md) has them set up.
 */
import { app } from 'electron';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, isAbsolute, join } from 'node:path';
import { checkConfig, connections } from './tunnel-config.js';
import { settings } from './settings.js';

export interface TunnelStatus {
  /** What keeps it from running, or how it goes. `asleep`: this machine runs no server now. */
  is: 'off' | 'no-program' | 'no-config' | 'wrong-config' | 'asleep' | 'starting' | 'up' | 'retrying';
  /** The public name in the settings. */
  name: string | null;
  config: string;
  /** For `wrong-config`. */
  why?: 'port' | 'key' | 'unread' | 'more';
}

const win = process.platform === 'win32';
const test = (name: string) => (app.isPackaged ? undefined : process.env[name]);

/** Looked for on the disk again after this long, because the status is asked for all the time. */
const LOOK_EVERY_MS = 15_000;
let found: { path: string | null; at: number } | null = null;
export function findProgram(): string | null {
  if (!found || Date.now() - found.at > LOOK_EVERY_MS) found = { path: search(), at: Date.now() };
  return found.path;
}
function search(): string | null {
  const own = test('LREMOTE_CLOUDFLARED');
  if (own !== undefined) return existsSync(own) ? own : null;
  const env = process.env;
  const places = win
    ? [join(env['ProgramFiles'] ?? '', 'cloudflared', 'cloudflared.exe'), join(env['ProgramFiles(x86)'] ?? '', 'cloudflared', 'cloudflared.exe'), join(env['LOCALAPPDATA'] ?? '', 'Microsoft', 'WinGet', 'Links', 'cloudflared.exe')]
    : ['/opt/homebrew/bin/cloudflared', '/usr/local/bin/cloudflared', '/usr/bin/cloudflared'];
  // An app keeps the PATH from when the person signed in to Windows, so this comes last.
  // Not over the network, where a share that is gone holds everything up.
  for (const p of (env['PATH'] ?? '').split(delimiter)) if (isAbsolute(p) && !p.startsWith('\\\\')) places.push(join(p, win ? 'cloudflared.exe' : 'cloudflared'));
  return places.find((p) => existsSync(p)) ?? null;
}
export const configFile = () => test('LREMOTE_TUNNEL_CONFIG') ?? settings().tunnelConfig ?? (win ? 'C:\\LRemoteTunnel\\config.yml' : join(homedir(), '.cloudflared', 'config.yml'));

export class Tunnel {
  private child: ChildProcess | null = null;
  private up = new Set<string>();
  private failures = 0;
  private again?: NodeJS.Timeout;
  private over = false;

  /** `port`: where the server listens for the tunnel, null while there is none. */
  constructor(private readonly port: () => number | null, private readonly changed: () => void) {}
  private readonly pidFile = () => join(app.getPath('userData'), 'cloudflared.pid');

  /**
   * Before the server starts: on a Mac, a program that outlived an app that was killed also keeps that app's server alive, which
   * still has the port and the database.
   */
  endLeftOver(): void {
    endLeftOver(this.pidFile());
  }

  private look(): { program: string | null; status: TunnelStatus } {
    const config = configFile();
    const program = findProgram();
    const port = this.port();
    let text: string | null = null;
    try {
      text = readFileSync(config, 'utf8');
    } catch {
      // Not there.
    }
    const c = text === null ? null : checkConfig(text, port, existsSync);
    const is: TunnelStatus['is'] = !program ? 'no-program' : !c ? 'no-config' : c.problem ? 'wrong-config' : !settings().tunnel ? 'off' : !port ? 'asleep' : this.up.size ? 'up' : this.failures ? 'retrying' : 'starting';
    return { program, status: { is, name: c?.name ?? null, config, ...(c?.problem ? { why: c.problem } : {}) } };
  }
  get status(): TunnelStatus {
    return this.look().status;
  }

  /** Starts or stops it as the settings and the server have it now. Call after any change. */
  follow(): void {
    if (this.over) return;
    if (!settings().tunnel) return this.stop();
    const { program, status } = this.look();
    if (!['asleep', 'starting', 'up', 'retrying'].includes(status.is) || !this.port()) return this.stop();
    if (this.child || this.again) return;
    this.start(program!, status.config);
  }

  private start(program: string, config: string): void {
    const pid = this.pidFile();
    this.endLeftOver();
    // Its own variables would outvote the settings file that was just checked.
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^TUNNEL_/i.test(k)));
    const since = Date.now();
    let c: ChildProcess;
    try {
      c = this.child = spawn(program, ['tunnel', '--no-autoupdate', '--pidfile', pid, '--config', config, 'run'], { env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (e) {
      // For example a program for another kind of processor, or one that a virus scanner holds back.
      console.error('cloudflared:', (e as Error).message);
      return this.later();
    }
    let rest = '';
    c.stderr!.setEncoding('utf8').on('data', (d: string) => {
      const lines = (rest + d).split('\n');
      rest = lines.pop()!.slice(-4000);
      const before = this.up.size > 0;
      for (const l of lines) connections(this.up, l);
      if (before !== this.up.size > 0) this.changed();
    });
    c.once('error', (e) => console.error('cloudflared:', e.message));
    c.once('close', (code) => {
      if (this.child !== c) return;
      this.child = null;
      this.up.clear();
      if (Date.now() - since > 60_000) this.failures = 0;
      console.warn(`cloudflared ended (${code}), starting it again`);
      this.later();
      this.changed();
    });
    this.changed();
  }
  private later(): void {
    this.again = setTimeout(() => {
      this.again = undefined;
      this.follow();
      this.changed();
    }, Math.min(60_000, 2000 * 2 ** this.failures++));
  }

  /** The app closes: other parts that end now would have it started again. */
  end(): void {
    this.over = true;
    this.stop();
  }
  stop(): void {
    clearTimeout(this.again);
    this.again = undefined;
    this.failures = 0;
    this.up.clear();
    const c = this.child;
    this.child = null;
    if (c?.kill()) this.changed();
  }
}

/** One that outlived an app that was killed. Checked by name, because the number may belong to another program by now. */
function endLeftOver(pidFile: string): void {
  try {
    const pid = Number(readFileSync(pidFile, 'utf8').trim());
    rmSync(pidFile, { force: true });
    if (!Number.isInteger(pid) || pid < 2) return;
    const name = win
      ? /^"([^"]+)"/.exec(execFileSync(join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'tasklist.exe'), ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true, timeout: 5000 }))?.[1]
      : basename(execFileSync('/bin/ps', ['-o', 'comm=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000 }).trim());
    if (name && /^cloudflared(\.exe)?$/i.test(name)) process.kill(pid);
  } catch {
    // No such file or no such process.
  }
}
