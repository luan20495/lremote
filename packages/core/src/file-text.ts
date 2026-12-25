import { APP_NAME, type FileProblem } from '@lremote/protocol';
import type { Transfer } from './file-link.js';

const PROBLEMS: Record<FileProblem, string> = {
  off: 'máy kia đang tắt gửi và nhận file',
  space: 'ổ đĩa bên nhận không đủ chỗ',
  'relay-limit': 'lưu lượng qua Cloudflare của 31 ngày này không còn đủ',
  cancelled: 'đã huỷ',
  busy: 'cửa sổ chọn file đang mở sẵn trên máy kia',
  unwanted: 'máy này không yêu cầu file đó',
  'too-long': 'quá lớn',
  kind: 'kiểu file này máy có thể tự chạy hoặc dẫn đi nơi khác, hãy nén thành .zip rồi gửi',
  failed: 'gửi dở dang, hãy gửi lại',
};
export const fileProblemText = (why: FileProblem | undefined) => PROBLEMS[why ?? 'failed'];

const number = (n: number) => n.toLocaleString('vi', { maximumFractionDigits: n < 10 ? 1 : 0 });
export function fileSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} byte`;
  for (const [unit, name] of [[1e9, 'GB'], [1e6, 'MB'], [1e3, 'KB']] as const) if (bytes >= unit) return `${number(bytes / unit)} ${name}`;
  return '';
}
function timeLeft(seconds: number): string {
  if (seconds < 60) return `còn ${Math.max(1, Math.round(seconds))} giây`;
  if (seconds < 3600) return `còn ${Math.round(seconds / 60)} phút`;
  return `còn ${number(seconds / 3600)} giờ`;
}

/** One line on how far a transfer is. */
export function transferText(t: Transfer): string {
  if (t.state === 'done') return `${fileSize(t.size)}, ${t.out ? 'đã gửi' : 'đã nhận'}`;
  if (t.state === 'failed') return `${t.why === 'cancelled' ? '' : 'Không xong: '}${fileProblemText(t.why)}`;
  if (t.state === 'waiting') return `${fileSize(t.size)}, đang chờ`;
  const parts = [`${fileSize(t.moved)} / ${fileSize(t.size)}`];
  if (t.speed) parts.push(`${fileSize(t.speed)}/giây`, timeLeft((t.size - t.moved) / t.speed));
  return parts.join(', ');
}

/** `ready` as in FileLink; undefined while there is no way for files at all. */
export function fileHint(ready: boolean | null | undefined): string {
  if (ready === false) return 'Máy kia đang tắt gửi và nhận file. Bật lại ở Cài đặt trên máy đó.';
  return ready ? '' : `Máy kia cần ${APP_NAME} 0.1.17 trở lên để gửi và nhận file.`;
}
