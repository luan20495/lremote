/** Opens the simulator. Adds a virtual display on Linux machines without one, such as CI servers. */
import { spawn } from 'node:child_process';
import electron from 'electron';

const args = ['.', ...process.argv.slice(2)];
if (process.getuid?.() === 0) args.unshift('--no-sandbox');
const headless = process.platform === 'linux' && !process.env.DISPLAY;
const child = headless
  ? spawn('xvfb-run', ['-a', '-s', '-screen 0 1280x800x24', electron, ...args], { stdio: 'inherit', cwd: import.meta.dirname })
  : spawn(electron, args, { stdio: 'inherit', cwd: import.meta.dirname });
child.on('exit', (c) => process.exit(c ?? 1));
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => child.kill(s));
