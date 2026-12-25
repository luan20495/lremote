import { APP_NAME } from '@lremote/protocol';

const REASONS: Record<string, string> = {
  denied: 'Máy kia đã từ chối.',
  timeout: 'Không ai bấm đồng ý trên máy kia.',
  busy: 'Máy kia đang có quá nhiều thiết bị cùng vào. Thoát bớt một thiết bị rồi thử lại.',
  replaced: 'Thiết bị khác đã vào máy này.',
  untrusted: 'Máy kia chưa tin thiết bị này. Hãy xác nhận trên chính máy đó.',
  'no-permission': `Máy kia chưa cấp quyền ghi màn hình cho ${APP_NAME}.`,
  'host-stopped': 'Người ở máy kia đã ngắt phiên.',
  host_offline: 'Máy kia không trực tuyến.',
  same_device: 'Không thể điều khiển chính máy này.',
  revoked: 'Thiết bị đã bị thu hồi.',
  access_needed: 'Mã qua email của Cloudflare đã hết hạn. Xác nhận lại rồi vào.',
  'who-timeout': 'Chưa kịp xác nhận là bạn. Kết nối lại rồi thử lần nữa.',
  'who-refused': 'Chưa xác nhận được là bạn.',
  'who-unknown': `Máy kia cần quét khuôn mặt, vân tay hoặc nhập mật khẩu mỗi lần vào. Cập nhật ${APP_NAME} trên thiết bị này. Đang dùng trang web thì cập nhật máy làm máy chủ rồi tải lại trang.`,
  disconnected: 'Máy kia mất kết nối.',
  lost: 'Mất kết nối với máy kia.',
  offline: `Máy này không tới được máy chủ ${APP_NAME}. Kiểm tra mạng của máy này, rồi tới máy chủ.`,
  'link-failed': 'Hai máy không nối được với nhau.',
  'relay-limit': 'Đã dùng hết mức lưu lượng qua Cloudflare trong 31 ngày, nên LRemote ngừng đường này để không phát sinh tiền. Hai máy cùng mạng hoặc nối thẳng được thì vẫn dùng bình thường.',
  'no-relay': 'Hai máy không nối thẳng được với nhau, và máy chủ chưa có TURN để chuyển tiếp.',
  'bad-signature': 'Phiên bị dừng vì chữ ký của máy kia không khớp.',
  'host-untrusted': 'Chưa xác minh được máy kia. So mã rồi bấm tin thiết bị trước khi kết nối.',
};
/** Nobody chose to end these, so an app may connect again by itself after a session that did work. */
const PASSING = new Set(['disconnected', 'offline', 'link-failed', 'host_offline']);
export const mayReconnect = (r: string | undefined) => !!r && PASSING.has(r);
export const reasonText = (r: string | undefined) => (r ? (REASONS[r] ?? 'Phiên đã kết thúc.') : '');
