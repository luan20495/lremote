import { APP_NAME } from '@lremote/core';
import { app, utilityProcess, type UtilityProcess } from 'electron';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { saveSettings, settings } from './settings.js';
import { DIST } from './windows.js';

export interface LocalServer {
  port: number;
  fingerprint: string;
  code: string;
  addresses: string[];
  /** Port for a tunnel client on this machine, or null if something else holds it. */
  tunnel: number | null;
}

let proc: UtilityProcess | null = null;
let stopping = false;
/** Waits longer after each failure in a row, up to a minute. */
let failures = 0;
let running: LocalServer | null = null;
export const localServer = () => running;

const KEYS = ['STUN_URLS', 'TURN_URLS', 'TURN_SECRET', 'CF_TURN_KEY_ID', 'CF_TURN_API_TOKEN', 'SIGNUP_CODE', 'ALLOWED_ORIGINS'];

/** Config file of the embedded server; a template is created if it does not exist. */
export function serverConfigFile(): string {
  const file = join(app.getPath('userData'), 'server.env.txt');
  if (!existsSync(file)) {
    mkdirSync(app.getPath('userData'), { recursive: true });
    writeFileSync(file, `# Cấu hình máy chủ ${APP_NAME} trên máy này. Bỏ dấu # ở đầu dòng để dùng, rồi mở lại app.
# Đi qua internet: STUN giúp hai máy nối thẳng, TURN chuyển hình khi không nối thẳng được. Xem INTERNET.md.
# STUN_URLS=stun:stun.cloudflare.com:3478
# CF_TURN_KEY_ID=
# CF_TURN_API_TOKEN=
# Mời người khác tạo tài khoản:
# SIGNUP_CODE=
`, { mode: 0o600 });
  }
  return file;
}

function serverConfig(): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    for (const line of readFileSync(join(app.getPath('userData'), 'server.env.txt'), 'utf8').split(/\r?\n/)) {
      const m = /^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (m && m[2] && KEYS.includes(m[1]!)) out[m[1]!] = m[2];
    }
  } catch {
    // No config file yet.
  }
  return out;
}

/** Runs the server inside the app, for the local network only. Its data lives in the app's folder. */
export function startLocalServer(changed: () => void): Promise<LocalServer> {
  if (running) return Promise.resolve(running);
  stopping = false;
  return new Promise((resolve, reject) => {
    const web = join(DIST, 'web');
    const p = (proc = utilityProcess.fork(join(DIST, 'server.mjs'), [], {
      serviceName: `${APP_NAME} Server`, stdio: 'pipe',
      env: { ...process.env, ...serverConfig(), TLS: 'self', HOST: '0.0.0.0', PORT: process.env['LREMOTE_LOCAL_PORT'] ?? '8787', TUNNEL_PORT: process.env['LREMOTE_TUNNEL_PORT'] ?? '8788', DATA_DIR: join(app.getPath('userData'), 'server'), ...(existsSync(web) ? { WEB_DIR: web } : {}) },
    }));
    p.stderr?.on('data', (d: Buffer) => console.error('server:', d.toString().trim()));
    p.once('message', (m: { ok: boolean; error?: string } & LocalServer) => {
      if (!m.ok) return reject(new Error(m.error));
      setTimeout(() => proc === p && (failures = 0), 60_000);
      running = { port: m.port, fingerprint: m.fingerprint, code: m.code, addresses: m.addresses, tunnel: m.tunnel };
      // The server belongs to this very app, so pin its certificate straight away.
      saveSettings({ runServer: true, pins: { ...settings().pins, [`localhost:${m.port}`]: m.fingerprint } });
      changed();
      resolve(running);
    });
    p.once('exit', (code) => {
      if (proc === p) proc = null;
      const wasUp = !!running;
      running = null;
      changed();
      // Other machines depend on this server, so bring it back if it dies. A first start that fails is reported instead.
      if (!stopping && (wasUp || failures)) {
        setTimeout(() => !stopping && !proc && settings().runServer && void startLocalServer(changed).catch((e: Error) => console.error(e.message)), Math.min(60_000, 1000 * 2 ** failures++));
      }
      reject(new Error(`Máy chủ đã dừng (mã ${code}).`));
    });
  });
}

export function stopLocalServer(): void {
  stopping = true;
  saveSettings({ runServer: false });
  proc?.postMessage({ do: 'stop' });
}

/** Talks to the server process directly, not over the network: only someone at this machine can. */
let asked = 0;
export function askServer(what: { do: 'emails' } | { do: 'reset-password'; email: string; next: string }): Promise<unknown> {
  const p = proc;
  if (!p || !running) return Promise.reject(new Error('Máy này không làm máy chủ.'));
  const id = ++asked;
  return new Promise((resolve, reject) => {
    const done = (fn: () => void) => {
      p.off('message', on);
      p.off('exit', gone);
      fn();
    };
    const on = (m: { id?: number; value?: unknown; error?: string }) => m.id === id && done(() => (m.error ? reject(new Error(m.error)) : resolve(m.value)));
    const gone = () => done(() => reject(new Error('Máy chủ đã dừng.')));
    p.on('message', on);
    p.on('exit', gone);
    p.postMessage({ id, ...what });
  });
}
