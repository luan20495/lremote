/**
 * Runs windows.e2e.mjs with the rights of an ordinary program. An administrator's process lowers its own integrity
 * level to medium, and the apps it starts inherit that. Windows opened before keep higher rights, as an administrator
 * terminal would on someone's PC.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import koffi from 'koffi';

// Keeps its rights, so that it can bring Notepad to the front, and put it away, when the test asks for it with a file.
if (process.argv[2] === 'front') {
  const { existsSync, readFileSync, renameSync, rmSync, writeFileSync } = await import('node:fs');
  const { spawnSync } = await import('node:child_process');
  const user32 = koffi.load('user32.dll');
  const FindWindowW = user32.func('intptr __stdcall FindWindowW(str16 name, str16 title)');
  const SetForegroundWindow = user32.func('int __stdcall SetForegroundWindow(intptr window)');
  const keybd_event = user32.func('void __stdcall keybd_event(uint8 key, uint8 scan, uint32 flags, uintptr extra)');
  const MoveWindow = user32.func('int __stdcall MoveWindow(intptr window, int x, int y, int w, int h, int paint)');
  const ShowWindow = user32.func('int __stdcall ShowWindow(intptr window, int how)');
  setInterval(() => {
    // A command that needs an administrator, as if the person had answered Windows' prompt.
    if (existsSync(`${process.argv[3]}-run`)) {
      const [program, ...args] = JSON.parse(readFileSync(`${process.argv[3]}-run`, 'utf8'));
      rmSync(`${process.argv[3]}-run`);
      const r = spawnSync(program, args, { encoding: 'utf8' });
      writeFileSync(`${process.argv[3]}-tmp`, JSON.stringify({ code: r.status, out: `${r.stdout}${r.stderr}${r.error ?? ''}` }));
      renameSync(`${process.argv[3]}-tmp`, `${process.argv[3]}-done`);
    }
    if (existsSync(`${process.argv[3]}-away`)) {
      ShowWindow(FindWindowW('Notepad', null), 6);
      rmSync(`${process.argv[3]}-away`);
    }
    if (!existsSync(process.argv[3])) return;
    // Windows lets a program change the front window only after it has seen some input.
    keybd_event(0x12, 0, 0, 0);
    keybd_event(0x12, 0, 2, 0);
    ShowWindow(FindWindowW('Notepad', null), 9);
    // Beside the window that counts clicks, which opens at the bottom left.
    MoveWindow(FindWindowW('Notepad', null), 500, 80, 480, 340, 1);
    SetForegroundWindow(FindWindowW('Notepad', null));
    rmSync(process.argv[3]);
  }, 100);
  await new Promise(() => undefined);
}
const flag = join(mkdtempSync(join(tmpdir(), 'front-')), 'now');
const helper = spawn(process.execPath, [import.meta.filename, 'front', flag], { stdio: 'inherit' });
process.on('exit', () => helper.kill());
process.env.E2E_FRONT = flag;

const kernel32 = koffi.load('kernel32.dll');
const advapi32 = koffi.load('advapi32.dll');
const LABEL = koffi.struct({ sid: 'void *', attributes: 'uint32' });
const GetCurrentProcess = kernel32.func('intptr __stdcall GetCurrentProcess()');
const OpenProcessToken = advapi32.func('int __stdcall OpenProcessToken(intptr process, uint32 access, _Out_ intptr *token)');
const ConvertStringSidToSidW = advapi32.func('int __stdcall ConvertStringSidToSidW(str16 text, _Out_ void **sid)');
const GetLengthSid = advapi32.func('uint32 __stdcall GetLengthSid(void *sid)');
const SetTokenInformation = advapi32.func('__stdcall', 'SetTokenInformation', 'int', ['intptr', 'int', koffi.pointer(LABEL), 'uint32']);

const AdjustTokenPrivileges = advapi32.func('int __stdcall AdjustTokenPrivileges(intptr token, int none, const void *change, uint32 size, void *old, void *used)');

const [token, sid] = [[0], [null]];
const ok = OpenProcessToken(GetCurrentProcess(), 0x0080 | 0x0020 | 0x0008, token) && ConvertStringSidToSidW('S-1-16-8192', sid)
  && SetTokenInformation(token[0], 25, { sid: sid[0], attributes: 0x20 }, koffi.sizeof(LABEL) + GetLengthSid(sid[0]));
// People do not have these: take ownership, back up, restore, debug. With the last one every process can be opened.
for (const privilege of [9, 17, 18, 20]) {
  const change = Buffer.alloc(16);
  [1, privilege, 0, 4].forEach((v, i) => change.writeUInt32LE(v, i * 4));
  AdjustTokenPrivileges(token[0], 0, change, change.length, null, null);
}
console.log(ok ? 'running with ordinary rights' : 'COULD NOT lower rights; the test of a window with higher rights will be skipped');
process.env.E2E_LOWERED = ok ? '1' : '';
await import('./windows.e2e.mjs');
