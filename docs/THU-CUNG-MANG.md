# Thử NoiDesk trong cùng một mạng

Bản 0.1.0, chưa ký. Cần Mac chạy macOS 13 trở lên và Windows 10 hoặc 11 (64-bit), cùng nối một router.

## 1. Cài trên Mac

1. Chọn tệp theo chip: menu  > Giới thiệu về máy Mac này. Chip M dùng **Mac-AppleSilicon**, chip Intel dùng **Mac-Intel**.
2. Giải nén, kéo **NoiDesk** vào thư mục Ứng dụng.
3. Bản thử chưa ký nên macOS sẽ chặn. Mở Terminal, chạy lệnh này rồi mở NoiDesk:

```bash
xattr -cr /Applications/NoiDesk.app && open /Applications/NoiDesk.app
```

## 2. Cho Mac làm máy chủ

1. Bấm **Dùng máy này làm máy chủ**, tạo tài khoản, lưu mã khôi phục.
2. Bấm **Cho phép**, rồi cấp hai quyền trong Cài đặt hệ thống > Quyền riêng tư & Bảo mật: **Ghi màn hình** và **Trợ năng**. Nếu macOS bảo mở lại app thì mở lại.
3. Nếu macOS hỏi về **Mạng nội bộ**, bấm Cho phép.
4. Giữ màn hình này: máy Windows cần địa chỉ `https://...:8787` và **Mã máy chủ** ở đây.

## 3. Cài trên Windows

1. Chạy tệp **Windows.exe**. SmartScreen hiện ra thì bấm **Thông tin thêm** > **Vẫn chạy**.
2. Tường lửa hỏi thì cho phép **mạng riêng**.
3. Nhập địa chỉ của Mac, email và mật khẩu vừa tạo. So **Mã máy chủ**, giống hệt thì bấm tin.
4. Màn hình Windows hiện mã thiết bị. Trên Mac, so mã rồi bấm **Duyệt**. Trên Windows bấm **Cho phép**.

## 4. Danh sách kiểm tra

Bấm **Điều khiển** ở máy này, bấm **Cho phép** ở máy kia. Dòng chữ ở góc phải cho biết đường truyền, fps và ms. Ghi lại số khi đang kéo một cửa sổ.

| Việc | Mac điều khiển Windows | Windows điều khiển Mac |
|---|---|---|
| Thấy hình, máy kia hiện dải đỏ | | |
| Bấm, nhấp đúp, chuột phải, kéo thả, cuộn | | |
| Gõ chữ, gõ tiếng Việt bằng bộ gõ của máy kia | | |
| Chép chữ máy này, dán ở máy kia | | |
| Đường truyền ghi "Cùng mạng" | | |
| fps, ms mạng, ms trễ khi kéo cửa sổ | | |
| Ghi "phần cứng" hay "phần mềm" sau H264 | | |
| Bấm **Ngắt** ở máy bị điều khiển thì dừng ngay | | |

Mục tiêu trong cùng mạng: 55 đến 60 fps và trễ dưới 50 ms. Đây là mục tiêu, chưa phải số đo trên máy thật.

## 5. Khi không được

- **Windows không nối được tới Mac:** hai máy phải cùng mạng, không phải mạng khách. Tắt VPN rồi thử lại.
- **Thấy hình nhưng không bấm được trên Mac:** thiếu quyền Trợ năng. Đã bật mà vẫn vậy thì xoá NoiDesk khỏi danh sách rồi thêm lại.
- **Đen màn hình:** thiếu quyền Ghi màn hình.
- **Windows: không bấm được vào cửa sổ chạy quyền quản trị** hoặc hộp hỏi quản trị: bản này chưa làm được.
