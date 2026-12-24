/**
 * Runs windows.e2e.mjs with the rights of an ordinary program. An administrator's process lowers its own integrity
 * level to medium, and the apps it starts inherit that. Windows opened before keep higher rights, as an administrator
 * terminal would on someone's PC.
 */
import koffi from 'koffi';

const kernel32 = koffi.load('kernel32.dll');
const advapi32 = koffi.load('advapi32.dll');
const LABEL = koffi.struct({ sid: 'void *', attributes: 'uint32' });
const GetCurrentProcess = kernel32.func('intptr __stdcall GetCurrentProcess()');
const OpenProcessToken = advapi32.func('int __stdcall OpenProcessToken(intptr process, uint32 access, _Out_ intptr *token)');
const ConvertStringSidToSidW = advapi32.func('int __stdcall ConvertStringSidToSidW(str16 text, _Out_ void **sid)');
const GetLengthSid = advapi32.func('uint32 __stdcall GetLengthSid(void *sid)');
const SetTokenInformation = advapi32.func('__stdcall', 'SetTokenInformation', 'int', ['intptr', 'int', koffi.pointer(LABEL), 'uint32']);

const [token, sid] = [[0], [null]];
const ok = OpenProcessToken(GetCurrentProcess(), 0x0080 | 0x0008, token) && ConvertStringSidToSidW('S-1-16-8192', sid)
  && SetTokenInformation(token[0], 25, { sid: sid[0], attributes: 0x20 }, koffi.sizeof(LABEL) + GetLengthSid(sid[0]));
console.log(ok ? 'running with ordinary rights' : 'COULD NOT lower rights; the test of a window with higher rights will be skipped');
process.env.E2E_LOWERED = ok ? '1' : '';
await import('./windows.e2e.mjs');
