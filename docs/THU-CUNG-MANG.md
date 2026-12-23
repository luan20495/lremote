# Thử NoiDesk trong cùng một mạng

Bản 0.1.3, chưa ký. Cần Mac chạy macOS 13 trở lên và Windows 10 hoặc 11 (64-bit), cùng nối một router.

Chọn một trong hai máy làm **máy chủ**, nên là máy hay bật nhất. Máy kia chỉ cần nhập địa chỉ của nó. Đã có tài khoản từ bản trước thì cài đè lên, tài khoản và thiết bị vẫn còn.

## 1. Cài

**Windows**

1. Giải nén tệp zip, chạy **Cai-dat.exe**. SmartScreen hiện ra thì bấm **Thông tin thêm** > **Vẫn chạy**.
2. Tường lửa hỏi thì cho phép **mạng riêng**. Bước này bắt buộc nếu Windows làm máy chủ.

**Mac**

1. Chọn tệp theo chip, xem ở menu Apple > Giới thiệu về máy Mac này. Chip M dùng **Mac-AppleSilicon**, chip Intel dùng **Mac-Intel**.
2. Giải nén, kéo **NoiDesk** vào thư mục Ứng dụng.
3. Bản thử chưa ký nên macOS sẽ chặn. Mở Terminal, chạy lệnh này:

```bash
xattr -cr /Applications/NoiDesk.app && open /Applications/NoiDesk.app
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

**Riêng trên Mac**, cấp hai quyền trong Cài đặt hệ thống > Quyền riêng tư & Bảo mật: **Ghi màn hình** và **Trợ năng**. macOS bảo mở lại app thì mở lại.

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
| Bấm **Ngắt** ở máy bị điều khiển thì dừng ngay | | |

Mục tiêu trong cùng mạng: 55 đến 60 fps và trễ dưới 50 ms. Đây là mục tiêu, chưa phải số đo trên máy thật.

Khi đã có máy chủ qua internet (xem CAI-DAT.md), làm lại bảng này với một máy dùng 4G. Đường truyền sẽ ghi "Internet, nối thẳng" hoặc "Internet, qua máy chủ".

## 5. Thử bằng trình duyệt

Trên máy khác trong mạng, mở `https://...:8787` của máy chủ, chấp nhận cảnh báo chứng chỉ rồi đăng nhập và duyệt như trên.

- **Máy tính:** điều khiển được đầy đủ.
- **iPhone, iPad:** xem được màn hình, chưa điều khiển bằng cảm ứng. Safari thường chặn kênh tin với chứng chỉ tự ký, nên từ bản 0.1.2 app tự chuyển sang kênh khác. Phần này đã thử bằng cách giả lập WebSocket hỏng, chưa thử trên iPhone thật.

## 6. Khi không được

- **Báo sai mật khẩu:** bấm **Hiện** để xem chữ đã gõ. Quên thì vào **Cài đặt > Quên mật khẩu hiện tại** trên máy đang làm máy chủ, hoặc **Quên mật khẩu?** ở màn hình đăng nhập của máy đó. Thiết bị đã duyệt không bị ảnh hưởng.

- **Máy kia không nối được tới máy chủ:** hai máy phải cùng mạng, không phải mạng khách; tắt VPN. Windows làm máy chủ thì mở Tường lửa Windows > Cho phép ứng dụng, đánh dấu NoiDesk ở cả hai cột.
- **Thấy hình nhưng không bấm được trên Mac:** thiếu quyền Trợ năng. Đã bật mà vẫn vậy thì xoá NoiDesk khỏi danh sách rồi thêm lại.
- **Đen màn hình trên Mac:** thiếu quyền Ghi màn hình.
- **Windows: không bấm được vào cửa sổ chạy quyền quản trị** hoặc hộp hỏi quản trị: bản này chưa làm được.
