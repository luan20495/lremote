/** What the history and the notices say, shared by every app. */
import type { Alert, HistoryItem } from '@lremote/protocol';
import qrcode from 'qrcode-generator';

const KINDS: Record<string, string> = {
  'account.created': 'Tạo tài khoản', 'login.failed': 'Nhập sai mật khẩu', 'login.refused': 'Chặn vì thử sai mật khẩu quá nhiều', 'login.bad-code': 'Đúng mật khẩu, sai mã xác thực',
  'login.no-code': 'Đúng mật khẩu nhưng không nhập mã xác thực', 'device.requested': 'Thiết bị xin vào', 'device.approved': 'Duyệt thiết bị', 'device.revoked': 'Thu hồi thiết bị', 'device.recovered': 'Vào bằng mã khôi phục',
  'pairing.opened': 'Mở cho thiết bị mới từ internet', 'codes.renewed': 'Tạo lại mã khôi phục', 'password.changed': 'Đổi mật khẩu', 'password.reset': 'Đặt lại mật khẩu trên máy chủ', 'password.wrong': 'Nhập sai mật khẩu nhiều lần để đổi cài đặt',
  'second.on': 'Bật xác thực hai bước', 'second.off': 'Tắt xác thực hai bước', 'web.signed-in': 'Trang web đăng nhập lại', 'passkey.set': 'Bật quét khuôn mặt, vân tay', 'session.opened': 'Bắt đầu điều khiển', 'session.ended': 'Kết thúc điều khiển',
};
export const historyTitle = (h: HistoryItem): string => `${KINDS[h.kind] ?? h.kind}${h.count && h.count > 1 ? ` ${h.count} lần` : ''}`;

let countries: Intl.DisplayNames | null = null;
/** "203.0.113.5 VN" -> "203.0.113.5, Việt Nam". */
export function placeText(place: string | null | undefined): string {
  const [ip = '', code] = (place ?? '').split(' ');
  if (!code) return ip;
  try {
    countries ??= new Intl.DisplayNames('vi', { type: 'region' });
    return `${ip}, ${countries.of(code) ?? code}`;
  } catch {
    return `${ip}, ${code}`;
  }
}
/** The second line of an item: what it is about, who did it and from where. */
export const historyDetail = (h: HistoryItem): string => [h.detail, h.deviceName && h.deviceName !== h.detail && `từ ${h.deviceName}`, placeText(h.place)].filter(Boolean).join(' · ');

/** For a notice at once. */
export function alertText(a: Alert): { title: string; body: string } {
  const from = a.place ? ` Từ ${placeText(a.place)}.` : '';
  const name = a.detail ? `“${a.detail}”` : 'Một thiết bị';
  const notYou = 'Không phải bạn thì đổi mật khẩu ngay.';
  switch (a.kind) {
    case 'login.failed': return { title: 'Có người nhập sai mật khẩu của bạn', body: `Đã sai 3 lần.${from} Vẫn chưa vào được tài khoản.` };
    case 'login.refused': return { title: 'Đang chặn việc thử mật khẩu', body: `Có quá nhiều lần thử sai trong hôm nay.${from} Thiết bị đã duyệt vẫn dùng bình thường.` };
    case 'login.bad-code': return { title: 'Có người biết mật khẩu của bạn', body: `Họ nhập đúng mật khẩu nhưng sai mã xác thực 3 lần.${from} ${notYou}` };
    case 'login.no-code': return { title: 'Có người biết mật khẩu của bạn', body: `Họ nhập đúng mật khẩu nhưng không có mã xác thực.${from} ${notYou}` };
    case 'device.requested': return { title: 'Thiết bị mới xin vào', body: `${name} đã nhập đúng mật khẩu.${from} So mã giống hệt rồi mới duyệt. ${notYou}` };
    case 'device.approved': return { title: 'Đã duyệt thêm một thiết bị', body: `${name} giờ điều khiển được các máy của bạn.${from} Không phải bạn thì thu hồi nó ngay.` };
    case 'device.recovered': return { title: 'Có thiết bị vào bằng mã khôi phục', body: `${name}.${from} Không phải bạn thì thu hồi nó và tạo lại mã khôi phục.` };
    case 'device.revoked': return { title: 'Đã thu hồi một thiết bị', body: `${name} không còn trong tài khoản.${from}` };
    case 'password.wrong': return { title: 'Có thiết bị nhập sai mật khẩu nhiều lần', body: 'Một thiết bị đã duyệt đang thử mật khẩu để đổi cài đặt. Kiểm tra xem các thiết bị của bạn có còn ở chỗ bạn không.' };
    case 'second.off': return { title: 'Đã tắt xác thực hai bước', body: `Thiết bị mới giờ chỉ cần mật khẩu.${from} ${notYou}` };
    default: return { title: KINDS[a.kind] ?? 'Tài khoản vừa thay đổi', body: `${from.trim()} ${a.kind === 'second.on' ? '' : notYou}`.trim() || 'Xem thêm trong Lịch sử.' };
  }
}

/** The dark squares of a QR code, row by row. */
export function qrRows(text: string): boolean[][] {
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  const n = q.getModuleCount();
  return Array.from({ length: n }, (_x, r) => Array.from({ length: n }, (_y, c) => q.isDark(r, c)));
}
/** As one path for an SVG whose view box is `size` wide. The white edge is part of it, because readers need it. */
export function qrPath(text: string): { size: number; d: string } {
  const rows = qrRows(text);
  return { size: rows.length + 8, d: rows.flatMap((row, y) => row.flatMap((dark, x) => (dark ? [`M${x + 4} ${y + 4}h1v1h-1z`] : []))).join('') };
}
