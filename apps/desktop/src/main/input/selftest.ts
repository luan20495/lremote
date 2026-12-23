/**
 * Tự kiểm tra phần điều khiển trên máy thật: npm run selftest -w @noidesk/desktop
 * Di chuột quanh vài điểm rồi đọc lại vị trí. Không bấm và không gõ gì.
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
  console.log(`${ok ? 'đạt ' : 'HỎNG'}  yêu cầu ${x},${y}  đọc lại ${p.x},${p.y}`);
}
b.move(start.x, start.y, null);
if (bad && process.platform === 'darwin') console.log('Trên Mac: cấp quyền Trợ năng (Accessibility) cho ứng dụng Terminal đang chạy lệnh này rồi thử lại.');
process.exit(bad ? 1 : 0);
