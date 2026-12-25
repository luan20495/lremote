/** Turns the Windows service on and off. The work with administrator rights is in apps/desktop/service/service.c. */
import { app } from 'electron';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { copyData } from './data-folder.js';
import { answerFile, askFile, seal, type Ask, type ServiceStatus } from './service-mail.js';

const HOME = join(process.env['ProgramData'] ?? '', 'LRemote');
const control = (name: string) => join(HOME, 'control', name);
/** Tests on other systems put a stand-in here. */
const standIn = app.isPackaged ? undefined : process.env['LREMOTE_SERVICE_HELPER'];
export const serviceHelper = () => standIn ?? join(process.resourcesPath, 'service', 'LRemoteService.exe');

export const serviceSupported = () => !!standIn || (process.platform === 'win32' && app.isPackaged && existsSync(serviceHelper()));

const NONE = 11;
const PROBLEMS: Record<number, string> = {
  2: 'Danh sách thiết bị không dùng được. Mở lại app rồi thử lại.',
  3: 'Chưa có quyền quản trị, nên không đổi gì.',
  11: 'Dịch vụ không còn trên máy này.',
  20: 'Không chép được tệp. Kiểm tra ổ đĩa còn chỗ rồi thử lại.',
  21: 'Windows không cho đổi dịch vụ. Thử lại sau vài giây.',
  22: 'Dịch vụ không chạy được, nên đã trở lại như cũ.',
  23: 'Dịch vụ đã có trên máy này rồi.',
};
const run = (...args: string[]) => new Promise<number>((resolve) => {
  execFile(serviceHelper(), args, { windowsHide: true }, (e) => resolve(!e ? 0 : typeof e.code === 'number' ? e.code : 1));
});
export async function must(...args: string[]): Promise<void> {
  const code = await run(...args);
  if (code) throw new Error(PROBLEMS[code] ?? `Có lỗi xảy ra (mã ${code}).`);
}

/** null: the service is not running, or is still starting. */
export function readStatus(): ServiceStatus | null {
  try {
    if (Date.now() - statSync(control('status.json')).mtimeMs > 60_000) return null;
    return JSON.parse(readFileSync(control('status.json'), 'utf8')) as ServiceStatus;
  } catch {
    return null;
  }
}

const own = (name: string) => join(app.getPath('userData'), name);
/** The app's own copy, kept as it was when the service took over. */
const ASIDE = 'server.before-service';

export async function installService(settings: string): Promise<void> {
  await must('on', own('server'), settings, join(process.resourcesPath, '..'));
  // From here on the service's data counts. A second live copy could bring back a device that was revoked since.
  rmSync(own(ASIDE), { recursive: true, force: true });
  renameSync(own('server'), own(ASIDE));
}

/** Takes the data back after the service was removed, here or by the uninstaller. False: there was nothing to take. */
export async function takeBack(): Promise<boolean> {
  const from = join(HOME, 'handover');
  if (!existsSync(join(from, 'server.key')) || (await run('state')) !== NONE) return false;
  copyData(from, own('server'));
  rmSync(from, { recursive: true, force: true });
  return true;
}

export async function removeService(): Promise<void> {
  await must('off');
  if (!(await takeBack())) throw new Error(`Không thấy dữ liệu máy chủ trong ${join(HOME, 'handover')}.`);
}
export const updateService = () => must('update', join(process.resourcesPath, '..'));
export const configureService = (settings: string) => must('config', settings);

export async function askService(ask: Ask): Promise<unknown> {
  const s = readStatus();
  if (!s) throw new Error('Dịch vụ máy chủ chưa chạy.');
  const id = randomUUID();
  writeFileSync(control(`${id}.tmp`), seal(s.publicKey, ask));
  renameSync(control(`${id}.tmp`), control(askFile(id)));
  for (let i = 0; i < 100; i++) {
    await new Promise((r) => setTimeout(r, 150));
    if (!existsSync(control(answerFile(id)))) continue;
    const a = JSON.parse(readFileSync(control(answerFile(id)), 'utf8')) as { value?: unknown; error?: string };
    rmSync(control(answerFile(id)), { force: true });
    if (a.error) throw new Error(a.error);
    return a.value;
  }
  throw new Error('Dịch vụ máy chủ không trả lời.');
}
