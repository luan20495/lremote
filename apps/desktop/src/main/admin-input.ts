/** Turns control of administrator windows on and off. The part with higher rights is in apps/desktop/service/input.c. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ADMIN_FOLDER } from './admin-folder.js';
import { must, serviceHelper, serviceSupported } from './service.js';

export interface AdminInput {
  supported: boolean;
  on: boolean;
  busy: boolean;
  /** An older version of the app installed it. */
  outdated: boolean;
  /** This machine's key and the keys of the devices allowed in, as an administrator last wrote them. */
  host: string | null;
  devices: string[];
}

let busy = false;
let state: AdminInput | null = null;

const readList = () => readFileSync(join(ADMIN_FOLDER, 'devices.txt'), 'utf8').split('\n').filter(Boolean);
/** As it is now, whoever changed it. */
export function listedDevices(): string[] {
  try {
    return readList().slice(2);
  } catch {
    return [];
  }
}

function look(): AdminInput {
  const none = { supported: serviceSupported(), on: false, busy, outdated: false, host: null, devices: [] };
  try {
    const [, host, ...devices] = readList();
    const outdated = !readFileSync(join(ADMIN_FOLDER, 'LRemoteInput.exe')).equals(readFileSync(serviceHelper()));
    return { ...none, on: true, outdated, host: host ?? null, devices };
  } catch {
    return none;
  }
}
export const adminInput = (): AdminInput => ({ ...(state ??= look()), busy });

/** `devices` replaces the whole list. `server`: also bring the server's service to this version. Windows asks for administrator rights itself, once. */
export async function changeAdminInput(to: { host: string; devices: string[]; server: boolean } | null, changed: () => void): Promise<void> {
  if (busy) throw new Error('Đang đổi dịch vụ, chờ một chút.');
  busy = true;
  changed();
  try {
    if (to) await must('rights', to.server ? join(process.resourcesPath, '..') : '-', to.host, ...to.devices);
    else if (existsSync(ADMIN_FOLDER)) await must('input-off');
  } finally {
    busy = false;
    state = null;
    changed();
  }
}
