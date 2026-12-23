# Thiết kế NoiDesk

NoiDesk là tên tạm. Bản 0.1, dùng nội bộ trước, giữ đường để bán sau.

## 1. Hướng đã chọn

Tự viết phần lõi bằng TypeScript trên WebRTC, app máy tính dùng Electron.

| Hướng | Được | Mất |
|---|---|---|
| Dựng trên RustDesk | Đủ tính năng ngay, đã chạy trên mọi hệ máy | Giấy phép AGPL-3.0: phát hành hay cho dùng qua mạng thì phải công bố mã đã sửa. Tài khoản, danh bạ nằm ở bản máy chủ trả phí, từ 11,88 USD mỗi tháng cho 1 người dùng |
| Flutter + WebRTC | Một giao diện cho mọi máy, bạn đã quen | Quay màn hình và bơm phím vẫn phải viết mã riêng cho Mac và Windows; web nặng hơn |
| **Electron + WebRTC (chọn)** | Bộ quay màn hình, nén phần cứng và mã hoá của Chromium có sẵn; web, điện thoại dùng chung lõi; giấy phép MIT và Apache 2.0, bán bản đóng mã được | App nặng khoảng 130 MB; khó ép độ trễ xuống mức của mã viết riêng |

Nếu số đo trên máy thật chưa đủ mượt thì chỉ viết lại phần quay và nén bằng Rust; tài khoản, giao thức và giao diện giữ nguyên.

## 2. Các phần

```
app Mac/Windows ─┐                         ┌─ app Mac/Windows
trình duyệt ─────┼─ HTTPS + WebSocket ─ máy chủ ─┤  (máy bị điều khiển)
điện thoại ──────┘   (tài khoản, bắt tay)        └──────┐
        └────────── WebRTC: hình, chuột, phím ──────────┘
              đi thẳng, hoặc qua TURN khi không nối thẳng được
```

- **Máy chủ** (`apps/server`): NestJS, PostgreSQL hoặc PGlite nhúng. Chỉ giữ tài khoản, danh sách thiết bị và chuyển tin bắt tay. Không thấy hình hay phím.
- **Lõi** (`packages/core`): đăng nhập, chuỗi tin cậy, phiên điều khiển.
- **App máy tính** (`apps/desktop`): một cửa sổ ẩn làm việc quay hình, tiến trình chính bơm chuột và phím qua `SendInput` (Windows) và `CGEvent` (Mac).

## 3. An toàn

- **Mật khẩu không đủ để vào.** Thiết bị mới nằm ở trạng thái chờ cho tới khi một thiết bị cũ so mã và ký duyệt.
- **Khoá riêng không rời máy.** App không lưu mật khẩu hay token dài hạn; mỗi lần cần token thì ký bằng khoá thiết bị.
- **Máy chủ bị chiếm cũng không tự điều khiển được máy nào.** Máy bị điều khiển tự kiểm tra chuỗi chữ ký về khoá đã ghim. Mọi tin bắt tay đều ký, nên không ai đứng giữa để nghe được.
- **Không có chế độ ngầm.** Dải đỏ hiện trước khi có hình rời máy. Dải này mất vì bất cứ lý do gì thì phiên dừng và mọi phím được nhả.
- **Thu hồi có hiệu lực ngay**, kể cả giữa phiên. Máy cũng nhớ thiết bị đã thu hồi.
- **Thiết bị đã duyệt vào thẳng, không hỏi.** Đây là mặc định bạn chọn, nên lúc so mã và duyệt thiết bị mới là chốt chặn chính. Mỗi máy đổi được sang hỏi từng phiên hoặc không cho điều khiển. Chuyển sang vào thẳng chỉ làm được khi máy không bị điều khiển từ xa. Thiết bị vào bằng mã khôi phục bị từ chối cho tới khi được xác nhận tại máy đó.
- **Mật khẩu tối thiểu 6 ký tự**, chặn loại ai cũng đoán. Đoán đúng mật khẩu cũng chỉ tạo được thiết bị chờ duyệt. Đăng nhập bị chặn sau 10 lần sai trong 15 phút cho mỗi tài khoản, 30 lần cho mỗi địa chỉ; mã khôi phục 10 lần mỗi giờ. Bộ đếm nằm trong bộ nhớ, khởi động lại máy chủ thì về 0. Trước khi bán nên nâng `PASSWORD_MIN`.

Điểm còn yếu: nếu máy chủ bị chiếm đúng lúc bạn thêm một thiết bị mới, thiết bị mới đó có thể ghim nhầm gốc. Đăng nhập chưa có TOTP hay passkey. App chưa được bên ngoài kiểm định bảo mật.

## 4. Hai đường kết nối

- **Cùng mạng:** hình đi thẳng giữa hai máy, không ra internet. Máy chủ đặt trong mạng thì đăng nhập và thấy nhau được cả khi mất internet.
- **Qua internet:** nối thẳng nếu hai bên mạng cho phép, không thì qua TURN.
- **Đổi mạng giữa phiên:** app tự tìm đường mới, giữ phiên tối đa 45 giây.
- Máy chủ ở ngoài internet mà cả hai máy mất internet thì **không** mở được phiên mới. Đặt địa chỉ dự phòng trong Cài đặt nếu máy chủ có cả địa chỉ nội bộ.

### Số đo

Đo trên máy ảo Linux 4 nhân, mạng giả lập, nén phần mềm, hình 1280×720 đang cuộn chữ. Đây không phải số của Mac hay Windows thật. Chạy lại bằng `npm run bench:net`.

| Mạng giả lập | fps | Bấm tới lúc thấy hình đổi (giữa / 90%) |
|---|---|---|
| Cùng router | 57 | 38 / 41 ms |
| Internet tốt, ping 30 ms | 53 | 74 / 82 ms |
| Internet kém, ping 100 ms, mất 2% gói, 4 Mb/s | 41 | 168 / 189 ms |
| Qua TURN, 8 ms mỗi chặng | 54 | 76 / 83 ms |

Cắt hẳn đường thẳng giữa phiên: hình đứng 4,3 giây rồi chạy tiếp qua TURN. Đổi địa chỉ mạng: 2,3 giây. Mất máy chủ 3 giây: phiên không ảnh hưởng.

Bỏ bộ đệm hiện hình ở máy nhận giúp giảm từ 52 xuống 38 ms và tăng từ 47 lên 57 fps khi cùng router.

**Mục tiêu trên máy thật**, chưa đo: cùng mạng 55 đến 60 fps và dưới 50 ms; qua internet cộng thêm một vòng ping.

## 5. Vào máy khi không có ai

| Tình huống | Bản này | Cần gì để làm được |
|---|---|---|
| Máy đã đăng nhập, không khoá | Được với mọi thiết bị đã duyệt | |
| Khởi động lại rồi tự đăng nhập | Được, nếu bật tự mở NoiDesk | Tự đăng nhập làm máy kém an toàn hơn |
| Máy ngủ | Không. Có tuỳ chọn giữ máy thức | Wake-on-LAN, để sau |
| Màn hình khoá Mac | Chưa chắc, cần thử trên máy thật | Có thể cần tiến trình riêng chạy trước đăng nhập |
| Màn hình khoá Windows | Không | Dịch vụ Windows cài bằng quyền quản trị |
| Sau khởi động lại, trước đăng nhập | Không | Dịch vụ Windows; trên Mac là pre-login agent và quyền `persistent-content-capture` phải xin Apple. Mac bật FileVault thì không vào được trước khi mở khoá ổ |
| Hộp hỏi quyền quản trị và cửa sổ chạy quyền quản trị trên Windows | Không. Windows chặn app thường gửi phím vào đó | Dịch vụ Windows hoặc app đã ký có quyền uiAccess |

**Bàn phím.** Phím mà hệ điều hành ở máy ngồi giữ lại thì app không nhận được, nên đều có nút trong mục Gửi phím:

| Phím | Ngồi ở Windows | Ngồi ở Mac |
|---|---|---|
| Alt+Tab, phím Windows | Chỉ đi sang máy kia khi toàn màn hình | |
| ⌘Tab, ⌘Space, Mission Control | | macOS giữ lại, kể cả khi toàn màn hình. Cần bắt phím ở mức hệ thống bằng quyền Trợ năng, để sau |
| Win+L, Ctrl+Alt+Del | Windows giữ lại | Không gửi được |

Ctrl+Alt+Del cần dịch vụ Windows, hoặc app đã ký có uiAccess và chính sách của máy cho phép.

## 6. Chưa có và thứ tự đề xuất

1. Dịch vụ Windows cho màn hình khoá, trước đăng nhập và hộp quyền quản trị.
2. Gửi tệp.
3. Âm thanh, chat, ghi lại phiên.
4. Tự cập nhật app.

Để bán sau này cần thêm: tách dữ liệu theo khách, thanh toán, ký app, điều khoản, kiểm định bảo mật. Dữ liệu hiện đã gắn theo tài khoản, nên thêm lớp tổ chức ở trên bảng `accounts` là chính.

## 7. Chi phí nếu làm tiếp

- **Ký app Mac:** Apple Developer Program, 99 USD mỗi năm.
- **Ký app Windows:** chứng chỉ OV, khoảng 150 đến 300 USD mỗi năm. Azure Artifact Signing khoảng 9,99 USD mỗi tháng nhưng chưa nhận tổ chức ở Việt Nam.
- **Máy chủ và TURN:** xem CAI-DAT.md.

Nguồn, đọc ngày 23/12/2026: rustdesk.com/pricing, developer.apple.com/support/enrollment, learn.microsoft.com (Code signing options, SendInput), developer.apple.com/forums/thread/768146.
