/**
 * Self-test of input on a real machine: npm run selftest -w @lremote/desktop
 * Moves the pointer to a few points and reads it back. It clicks and types nothing.
 * `node dist/selftest.mjs refused` prints whether Windows would drop input for the window in front.
 */
import { writeFileSync } from 'node:fs';
import { createBackend } from './index.js';

const b = createBackend();
if (process.argv[2] === 'refused') {
  // runas gives the program a console of its own, so also write the answer to a file.
  writeFileSync(process.argv[3] ?? 'refused.txt', String(b.refuses?.(null)));
  process.exit(0);
}
const start = b.cursor();
let bad = 0;
for (const [x, y] of [[200, 200], [333, 257], [101, 402], [640, 360]] as const) {
  b.move(x, y, null);
  await new Promise((r) => setTimeout(r, 120));
  const p = b.cursor();
  const ok = Math.abs(p.x - x) <= 1 && Math.abs(p.y - y) <= 1;
  if (!ok) bad++;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  asked ${x},${y}  read ${p.x},${p.y}`);
}
b.move(start.x, start.y, null);
if (bad && process.platform === 'darwin') console.log('On a Mac: grant Accessibility to the terminal running this command, then try again.');
process.exit(bad ? 1 : 0);
