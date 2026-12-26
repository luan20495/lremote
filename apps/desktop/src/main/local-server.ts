import { APP_NAME } from '@lremote/core';
import type { AccessState } from '@lremote/server';
import { app, utilityProcess, type UtilityProcess } from 'electron';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homeServerEnv, readSettings } from './server-env.js';
import { askService, configureService, installService, readStatus, removeService, serviceSupported, takeBack, updateService } from './service.js';
import { saveSettings, settings } from './settings.js';
import { VERSION } from './update/place.js';
import { DIST } from './windows.js';

export interface LocalServer {
  port: number;
  fingerprint: string;
  code: string;
  addresses: string[];
  /** Port for a tunnel client on this machine, or null if something else holds it. */
  tunnel: number | null;
  /** Cloudflare's code before the web page. Missing: the service is from before 0.1.20. */
  access?: AccessState;
  /** Set when Windows runs the server as a service: the version it runs. */
  service?: string;
}

let proc: UtilityProcess | null = null;
/** What the process that is there now was started for. */
let starting: Promise<LocalServer> | null = null;
let stopping = false;
/** Waits longer after each failure in a row, up to a minute. */
let failures = 0;
let running: LocalServer | null = null;
export const localServer = () => running;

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
# Cloudflare tính tiền khi quá 1.000 GB mỗi tháng. LRemote tự ngừng dùng TURN ở mức này, tính bằng GB trong 31 ngày gần nhất:
# RELAY_LIMIT_GB=900
# Mã qua email của Cloudflare trước khi mở trang web từ internet (Cloudflare Access):
# ACCESS_TEAM=
# ACCESS_AUD=
# Mời người khác tạo tài khoản:
# SIGNUP_CODE=
`, { mode: 0o600 });
  }
  return file;
}

/** What the settings file says now, which the running server may not know yet. */
export function serverSettings(): { access: boolean; unread: ReturnType<typeof readSettings>['unread'] } {
  const { values, unread } = readSettings(serverConfigFile());
  return { access: !!(values['ACCESS_TEAM'] || values['ACCESS_AUD']), unread };
}

/** Runs the server inside the app, for the local network only. Its data lives in the app's folder. */
export function startLocalServer(changed: () => void): Promise<LocalServer> {
  if (settings().service) return followService(changed);
  if (running) return Promise.resolve(running);
  // A second one next to it would open the same database.
  if (proc && starting) return starting;
  stopping = false;
  return (starting = new Promise((resolve, reject) => {
    const p = (proc = utilityProcess.fork(join(DIST, 'server.mjs'), [], {
      serviceName: `${APP_NAME} Server`, stdio: 'pipe',
      env: { ...process.env, ...homeServerEnv({ settings: join(app.getPath('userData'), 'server.env.txt'), data: join(app.getPath('userData'), 'server'), web: join(DIST, 'web') }) },
    }));
    p.stderr?.on('data', (d: Buffer) => console.error('server:', d.toString().trim()));
    p.once('message', (m: { ok: boolean; error?: string } & LocalServer) => {
      if (!m.ok) return reject(new Error(m.error));
      setTimeout(() => proc === p && (failures = 0), 60_000);
      running = { port: m.port, fingerprint: m.fingerprint, code: m.code, addresses: m.addresses, tunnel: m.tunnel, ...(m.access ? { access: m.access } : {}) };
      // The server belongs to this very app, so pin its certificate straight away.
      saveSettings({ runServer: true, pins: { ...settings().pins, [`localhost:${m.port}`]: m.fingerprint } });
      changed();
      resolve(running);
    });
    p.once('exit', (code) => {
      if (proc !== p) return reject(new Error('Máy chủ đã dừng.'));
      proc = starting = null;
      const wasUp = !!running;
      running = null;
      changed();
      // Other machines depend on this server, so bring it back if it dies, and try again if it cannot start: after an accident or an
      // update, the one before may still hold the port. Only the very first start is reported instead.
      if (!stopping && (wasUp || failures || settings().runServer)) {
        setTimeout(() => !stopping && !proc && settings().runServer && void startLocalServer(changed).catch((e: Error) => console.error(e.message)), Math.min(60_000, 1000 * 2 ** failures++));
      }
      reject(new Error(`Máy chủ đã dừng (mã ${code}).`));
    });
  }));
}

/** Resolves once the process is gone, because its data must not be copied while it writes. */
function stopProcess(): Promise<void> {
  stopping = true;
  const p = proc;
  if (!p) return Promise.resolve();
  return new Promise((resolve) => {
    p.once('exit', () => resolve());
    p.postMessage({ do: 'stop' });
  });
}

export function stopLocalServer(): void {
  if (settings().service) throw new Error('Tắt mục tự chạy khi PC bật trước.');
  saveSettings({ runServer: false });
  void stopProcess();
}

let following: NodeJS.Timeout | null = null;
/** The service starts and stops by itself; this only keeps the app's picture of it current. */
async function followService(changed: () => void): Promise<LocalServer> {
  // Removed without this app, for example by an administrator: take the data back and run the server here again.
  if (await takeBack()) {
    saveSettings({ service: false });
    return startLocalServer(changed);
  }
  const look = () => {
    const s = settings().service ? readStatus() : null;
    const before = JSON.stringify(running);
    running = s && { port: s.port, fingerprint: s.fingerprint, code: s.code, addresses: s.addresses, tunnel: s.tunnel, ...(s.access ? { access: s.access } : {}), service: s.version };
    if (JSON.stringify(running) === before) return;
    if (running) saveSettings({ pins: { ...settings().pins, [`localhost:${running.port}`]: running.fingerprint } });
    changed();
  };
  following ??= setInterval(look, 2000);
  look();
  for (let i = 0; !running && i < 60; i++) await new Promise((r) => setTimeout(r, 1000));
  if (!running) throw new Error('Dịch vụ máy chủ chưa chạy.');
  return running;
}
function unfollow(): void {
  if (following) clearInterval(following);
  following = running = null;
}

let changing = false;
export const serviceStatus = () => ({ supported: serviceSupported(), on: !!settings().service, busy: changing, outdated: !!running?.service && running.service !== VERSION });

/** The person has said yes in the app; Windows then asks for administrator rights itself. */
export async function changeService(what: 'on' | 'off' | 'update' | 'config', changed: () => void): Promise<void> {
  if (changing) throw new Error('Đang đổi dịch vụ, chờ một chút.');
  if ((what === 'on') === !!settings().service) return;
  if (what === 'on' && !running) throw new Error('Máy này chưa làm máy chủ.');
  changing = true;
  changed();
  try {
    if (what === 'update') return await updateService();
    if (what === 'config') return await configureService(serverConfigFile());
    if (what === 'on') {
      await stopProcess();
      try {
        await installService(serverConfigFile());
        saveSettings({ service: true, runServer: true });
      } finally {
        // After a refusal or a failure the app's own server simply continues.
        await startLocalServer(changed);
      }
    } else {
      await removeService();
      unfollow();
      saveSettings({ service: false });
      await startLocalServer(changed);
    }
  } finally {
    changing = false;
    changed();
  }
}

/** For a change that takes the service along, so that one Windows prompt does for both; see changeAdminInput(). */
export async function withService(changed: () => void, change: () => Promise<void>): Promise<void> {
  if (changing) throw new Error('Đang đổi dịch vụ, chờ một chút.');
  changing = true;
  changed();
  try {
    await change();
  } finally {
    changing = false;
    changed();
  }
}

/** Talks to the server process directly, not over the network: only someone at this machine can. */
let asked = 0;
export function askServer(what: { do: 'emails' } | { do: 'reset-password'; email: string; next: string }): Promise<unknown> {
  if (settings().service) return askService(what);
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
