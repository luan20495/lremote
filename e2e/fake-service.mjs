#!/usr/bin/env node
/** Stand-in for LRemoteService.exe on other systems: the same commands, folders and exit codes, without Windows. */
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const home = join(process.env.ProgramData, 'LRemote');
const [data, control, handover, pidFile] = [join(home, 'data'), join(home, 'control'), join(home, 'handover'), join(process.env.ProgramData, 'pid')];
const [cmd, ...a] = process.argv.slice(2);
const refuse = join(process.env.ProgramData, 'refuse');
if (!cmd.endsWith('state') && existsSync(refuse)) process.exit(Number(readFileSync(refuse, 'utf8')));
// Control of administrator windows: only the files that the app reads.
const input = join(process.env.ProgramFiles ?? home, 'LRemote Input');
const keys = cmd === 'rights' ? a.slice(1) : a;
if (cmd === 'input-on' || cmd === 'rights') {
  mkdirSync(input, { recursive: true });
  cpSync(import.meta.filename, join(input, 'LRemoteInput.exe'));
  writeFileSync(join(input, 'devices.txt'), `${['S-1-5-21-1', ...keys].join('\n')}\n`);
}
if (cmd === 'input-off') rmSync(input, { recursive: true, force: true });
if (cmd.startsWith('input-') || (cmd === 'rights' && a[0] === '-')) process.exit(0);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const pid = () => (existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8')) : 0);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const start = async () => {
  rmSync(join(control, 'failed.txt'), { force: true });
  // `tail` holds the input open, so killing it is the signal to stop.
  const p = spawn('sh', ['-c', `tail -f /dev/null --pid=$$ | exec "$E" "$S" >> "${data}/service.log" 2>&1`], {
    detached: true, stdio: 'ignore', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', LREMOTE_HOME: home, E: process.env.LREMOTE_TEST_ELECTRON, S: process.env.LREMOTE_TEST_SERVICE },
  });
  p.unref();
  writeFileSync(pidFile, String(p.pid));
  for (let i = 0; i < 300 && !existsSync(join(control, 'failed.txt')); i++) {
    if (existsSync(join(control, 'status.json'))) return true;
    await sleep(100);
  }
  return false;
};
const stop = async () => {
  try { process.kill(-pid(), 'SIGTERM'); } catch { /* already gone */ }
  while (alive(pid())) await sleep(50);
  rmSync(join(control, 'status.json'), { force: true });
};
if (cmd === 'state') process.exit(existsSync(pidFile) ? (alive(pid()) ? 0 : 10) : 11);
if (cmd === 'on') {
  rmSync(home, { recursive: true, force: true });
  mkdirSync(control, { recursive: true });
  cpSync(a[0], data, { recursive: true });
  if (existsSync(a[1])) cpSync(a[1], join(data, 'server.env.txt'));
  process.exit((await start()) ? 0 : 22);
}
if (cmd === 'off') {
  await stop();
  cpSync(data, handover, { recursive: true });
  for (const d of [data, control, pidFile]) rmSync(d, { recursive: true, force: true });
  process.exit(0);
}
await stop();
if (cmd === 'config') cpSync(a[0], join(data, 'server.env.txt'));
process.exit((await start()) ? 0 : 22);
