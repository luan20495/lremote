import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { systemPreferences } from 'electron';
import { APP_NAME } from '@lremote/protocol';

/** unavailable: this machine has no way to ask, so the account's password has to do. */
export type Person = 'yes' | 'no' | 'unavailable';

/** Windows Hello, which is a WinRT class that PowerShell can call without anything installed. The reason comes in the environment, so it is never code. */
const HELLO = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$v = [Windows.Security.Credentials.UI.UserConsentVerifier, Windows.Security.Credentials.UI, ContentType = WindowsRuntime]
$wait = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function Answer($operation, $type) { $wait.MakeGenericMethod($type).Invoke($null, @($operation)).GetAwaiter().GetResult() }
$can = Answer ($v::CheckAvailabilityAsync()) ([Windows.Security.Credentials.UI.UserConsentVerifierAvailability])
if ("$can" -ne 'Available') { "Not $can"; exit }
Answer ($v::RequestVerificationAsync($env:LREMOTE_WHY)) ([Windows.Security.Credentials.UI.UserConsentVerificationResult])
`;

/** What Windows said, in our words. */
export function readHello(out: string): Person {
  const said = out.trim().split(/\s+/).at(-1);
  if (said === 'Verified') return 'yes';
  return said === 'Canceled' || said === 'RetriesExhausted' ? 'no' : 'unavailable';
}

function windowsHello(why: string): Promise<Person> {
  const shell = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  return new Promise((resolve) => {
    execFile(shell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(HELLO, 'utf16le').toString('base64')], { env: { ...process.env, LREMOTE_WHY: why }, windowsHide: true, timeout: 80_000 }, (e, out) => {
      if (e) console.error('Windows Hello:', e.message.split('\n').at(-1));
      resolve(e ? 'unavailable' : readHello(out));
    });
  });
}

/** Asks the person at this machine to show that it is them: Touch ID, the Mac's password, or Windows Hello. */
export async function askPerson(name: string): Promise<Person> {
  const to = name.replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 60);
  if (process.platform === 'win32') return windowsHello(`${APP_NAME}: xác nhận là bạn để điều khiển ${to}`);
  if (process.platform !== 'darwin') return 'unavailable';
  try {
    // Also takes the Mac's password, so a Mac without Touch ID can answer as well. macOS puts "LRemote is trying to" in front.
    await systemPreferences.promptTouchID(`xác nhận là bạn để điều khiển ${to}`);
    return 'yes';
  } catch (e) {
    return /cancel|fail/i.test((e as Error).message) ? 'no' : 'unavailable';
  }
}
