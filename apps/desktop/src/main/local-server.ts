import { app, utilityProcess, type UtilityProcess } from 'electron';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { saveSettings, settings } from './settings.js';
import { DIST } from './windows.js';

export interface LocalServer {
  port: number;
  fingerprint: string;
  code: string;
  addresses: string[];
}

let proc: UtilityProcess | null = null;
let running: LocalServer | null = null;
export const localServer = () => running;

/** Chạy máy chủ ngay trong app, chỉ để dùng trong mạng nội bộ. Dữ liệu nằm trong thư mục của app. */
export function startLocalServer(changed: () => void): Promise<LocalServer> {
  if (running) return Promise.resolve(running);
  return new Promise((resolve, reject) => {
    const web = join(DIST, 'web');
    const p = (proc = utilityProcess.fork(join(DIST, 'server.mjs'), [], {
      serviceName: 'NoiDesk Server', stdio: 'pipe',
      env: { ...process.env, TLS: 'self', HOST: '0.0.0.0', PORT: process.env['NOIDESK_LOCAL_PORT'] ?? '8787', DATA_DIR: join(app.getPath('userData'), 'server'), ...(existsSync(web) ? { WEB_DIR: web } : {}) },
    }));
    p.stderr?.on('data', (d: Buffer) => console.error('server:', d.toString().trim()));
    p.once('message', (m: { ok: boolean; error?: string } & LocalServer) => {
      if (!m.ok) return reject(new Error(m.error));
      running = { port: m.port, fingerprint: m.fingerprint, code: m.code, addresses: m.addresses };
      // Máy chủ là của chính app này, nên ghim luôn chứng chỉ của nó.
      saveSettings({ runServer: true, pins: { ...settings().pins, [`localhost:${m.port}`]: m.fingerprint } });
      changed();
      resolve(running);
    });
    p.once('exit', (code) => {
      if (proc === p) proc = null;
      running = null;
      changed();
      reject(new Error(`Máy chủ đã dừng (mã ${code}).`));
    });
  });
}

export function stopLocalServer(): void {
  saveSettings({ runServer: false });
  proc?.postMessage('stop');
}
