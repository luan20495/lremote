/**
 * Self-test of input on a real machine: npm run selftest -w @lremote/desktop
 * Moves the pointer to a few points and reads it back. It clicks and types nothing.
 */
import { createBackend } from './index.js';

const b = createBackend();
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
