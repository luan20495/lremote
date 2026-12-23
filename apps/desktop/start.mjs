/** Chạy app từ mã nguồn. Tự thêm --no-sandbox khi là root trên máy Linux dùng để kiểm thử. */
import { spawn } from 'node:child_process';
import electron from 'electron';

const args = ['.', ...process.argv.slice(2)];
if (process.getuid?.() === 0) args.unshift('--no-sandbox');
spawn(electron, args, { stdio: 'inherit', cwd: import.meta.dirname }).on('exit', (c) => process.exit(c ?? 1));
