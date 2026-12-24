/** Turns control of administrator windows on and off. The part with higher rights is in apps/desktop/service/input.c. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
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

const FOLDER = join(process.env['ProgramW6432'] ?? process.env['ProgramFiles'] ?? '', 'LRemote Input');
let busy = false;
let state: AdminInput | null = null;

function look(): AdminInput {
  const none = { supported: serviceSupported(), on: false, busy, outdated: false, host: null, devices: [] };
  try {
    const [, host, ...devices] = readFileSync(join(FOLDER, 'devices.txt'), 'utf8').split('\n').filter(Boolean);
    const outdated = !readFileSync(join(FOLDER, 'LRemoteInput.exe')).equals(readFileSync(serviceHelper()));
    return { ...none, on: true, outdated, host: host ?? null, devices };
  } catch {
    return none;
  }
}
export const adminInput = (): AdminInput => ({ ...(state ??= look()), busy });

/** `devices` replaces the whole list. Windows asks for administrator rights itself. */
export async function changeAdminInput(to: { host: string; devices: string[] } | null, changed: () => void): Promise<void> {
  if (busy) throw new Error('Đang đổi dịch vụ, chờ một chút.');
  busy = true;
  changed();
  try {
    if (to) await must('input-on', to.host, ...to.devices);
    else if (existsSync(FOLDER)) await must('input-off');
  } finally {
    busy = false;
    state = null;
    changed();
  }
}
