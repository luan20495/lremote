# Thử LRemote trong cùng một mạng

Bản 0.1.13, chưa ký. Cần Mac chạy macOS 13 trở lên và Windows 10 hoặc 11 (64-bit), cùng nối một router.

Chọn một trong hai máy làm **máy chủ**, nên là máy hay bật nhất. Máy kia chỉ cần nhập địa chỉ của nó.

## Đã cài bản NoiDesk trước đó

LRemote là tên mới của NoiDesk. Tài khoản, thiết bị và cài đặt cũ vẫn dùng tiếp.

- **Windows:** bấm chuột phải vào biểu tượng NoiDesk ở khay, chọn **Thoát**, rồi cài LRemote đè lên. **Đừng gỡ NoiDesk trước**, vì trình gỡ của bản cũ xoá luôn tài khoản trên máy chủ.
- **Mac:** thoát NoiDesk, kéo LRemote vào thư mục Ứng dụng, rồi xoá NoiDesk cũ. macOS có thể hỏi lại quyền Ghi màn hình và Trợ năng.
- **Mở LRemote lần đầu:** app hỏi một lần, bấm **Cho vào thẳng** ngay trên máy đó để các thiết bị đã duyệt vào mà không phải hỏi.

## 1. Cài

**Windows**

1. Giải nén tệp zip, chạy **LRemote-0.1.13-Setup.exe**. SmartScreen hiện ra thì bấm **Thông tin thêm** > **Vẫn chạy**.
2. Tường lửa hỏi thì cho phép **mạng riêng**. Bước này bắt buộc nếu Windows làm máy chủ.

**Mac**

1. Chọn tệp theo chip, xem ở menu Apple > Giới thiệu về máy Mac này. Chip M dùng **Mac-AppleSilicon**, chip Intel dùng **Mac-Intel**.
2. Giải nén, kéo **LRemote** vào thư mục Ứng dụng.
3. Bản thử chưa ký nên macOS sẽ chặn. Mở Terminal, chạy lệnh này:

```bash
xattr -cr /Applications/LRemote.app && open /Applications/LRemote.app
```

4. macOS hỏi về **Mạng nội bộ** thì bấm Cho phép.

## 2. Trên máy làm máy chủ

1. Bấm **Dùng máy này làm máy chủ**.
2. Tạo tài khoản: email đủ dạng `ten@congty.vn`, mật khẩu ít nhất 6 ký tự. Bấm **Hiện** để xem lại mật khẩu, vì bộ gõ tiếng Việt có thể tự thêm dấu. Lưu mã khôi phục.
3. Bấm **Cho phép**.
4. Giữ màn hình này: máy kia cần địa chỉ `https://...:8787` và **Mã máy chủ**.

## 3. Trên máy còn lại

1. Nhập địa chỉ ở bước trên, email và mật khẩu vừa tạo, rồi bấm **Đăng nhập**.
2. So **Mã máy chủ** với máy kia, giống hệt thì bấm tin.
3. Máy này hiện mã thiết bị. Sang máy làm máy chủ, so mã rồi bấm **Duyệt**.
4. Quay lại máy này, bấm **Cho phép**.

**Riêng trên Mac**, cấp hai quyền trong Cài đặt hệ thống > Quyền riêng tư & Bảo mật: **quyền ghi màn hình** và **quyền điều khiển**. Tên mục khác nhau theo bản macOS, app ghi đúng tên trên máy bạn: ghi màn hình là **Ghi màn hình** (macOS 14 trở về trước) hoặc **Screen & System Audio Recording** (từ macOS 15); điều khiển là **Trợ năng** (tới macOS 26), **Device Control and Data Access** (macOS 27.0 tới 27.2) hoặc **System & App Protection Override** (từ macOS 27.3). macOS bảo mở lại app thì mở lại.

## 4. Danh sách kiểm tra

Bấm **Điều khiển** ở máy này. Thiết bị đã duyệt vào thẳng, máy kia không phải bấm gì. Máy nâng từ bản cũ sẽ hỏi bạn một lần: bấm **Cho vào thẳng** trên chính máy đó. Dòng chữ ở góc phải cho biết đường truyền, fps và ms. Ghi lại số khi đang kéo một cửa sổ.

| Việc | Mac điều khiển Windows | Windows điều khiển Mac |
|---|---|---|
| Thấy hình, máy kia hiện dải đỏ | | |
| Bấm, nhấp đúp, chuột phải, kéo thả, cuộn | | |
| Gõ chữ, gõ tiếng Việt bằng bộ gõ của máy kia | | |
| Toàn màn hình; giữ chuột ở mép trên để hiện thanh; thoát bằng Ctrl+Alt+Enter | | |
| Alt+Tab, phím Windows khi toàn màn hình; mục Gửi phím | | |
| Chép chữ máy này, dán ở máy kia | | |
| Đường truyền ghi "Cùng mạng" | | |
| fps, ms mạng, ms trễ khi kéo cửa sổ | | |
| Ghi "phần cứng" hay "phần mềm" sau H264 | | |
| Tắt Wi-Fi máy điều khiển 5 giây rồi bật lại, phiên tự chạy tiếp | | |
| Bấm nút đóng, kéo thanh tiêu đề của chính cửa sổ LRemote từ xa | | |
| Dải đỏ thu lại thành một vạch nhỏ sau khoảng 5 giây, chỉ vào thì mở ra | | |
| Bấm **Ngắt** trên dải đỏ ở máy bị điều khiển thì dừng ngay | | |

Mục tiêu trong cùng mạng: 55 đến 60 fps và trễ dưới 50 ms. Đây là mục tiêu, chưa phải số đo trên máy thật.

Khi đã có máy chủ qua internet (xem INTERNET.md), làm lại bảng này với một máy dùng 4G. Đường truyền sẽ ghi "Internet, nối thẳng" hoặc "Internet, qua máy chủ".

## 5. Thử bằng trình duyệt

Trên máy khác trong mạng, mở `https://...:8787` của máy chủ, chấp nhận cảnh báo chứng chỉ rồi đăng nhập và duyệt như trên.

- **Máy tính:** điều khiển được đầy đủ.
- **iPhone, iPad:** xem và điều khiển bằng cảm ứng. **Chế độ chuột** dùng ngón tay như bàn di chuột, **chế độ chạm** bấm đúng chỗ ngón tay chạm. Hai ngón để cuộn, chụm để phóng to. Phần cảm ứng mới thử trên iPhone và iPad giả lập, chưa thử trên máy thật.
- **Bị treo ở bước nối:** Safari thường chặn một kênh nối khi chứng chỉ do máy tự tạo. App tự chuyển sang kênh khác sau vài giây.

## 6. Khi không được

- **Báo sai mật khẩu:** bấm **Hiện** để xem chữ đã gõ. Quên thì vào **Cài đặt > Quên mật khẩu hiện tại** trên máy đang làm máy chủ, hoặc **Quên mật khẩu?** ở màn hình đăng nhập của máy đó. Thiết bị đã duyệt không bị ảnh hưởng.

- **Máy kia không nối được tới máy chủ:** hai máy phải cùng mạng, không phải mạng khách; tắt VPN. Windows làm máy chủ thì mở Tường lửa Windows > Cho phép ứng dụng, đánh dấu LRemote ở cả hai cột.
- **Thấy hình nhưng không bấm được trên Mac:** thiếu quyền điều khiển (tên mục ở bước cấp quyền cho Mac bên trên). Đã bật mà vẫn vậy thì xoá LRemote khỏi danh sách rồi thêm lại.
- **Đen màn hình trên Mac:** thiếu quyền Ghi màn hình.
- **Windows: không bấm được khi có cửa sổ quản trị ở trước:** tại PC, vào **Cài đặt**, bấm **Bật** ở mục **Điều khiển đầy đủ**, rồi bấm **Có** khi Windows hỏi (từ bản 0.1.17 app tự hỏi một lần). Sau khi khởi động lại PC, vẫn phải có người đăng nhập Windows một lần thì mới điều khiển được.
