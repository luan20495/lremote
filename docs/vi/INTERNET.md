# Dùng LRemote qua internet

PC Windows luôn bật làm máy chủ, tên miền của bạn dẫn tới nó qua Cloudflare Tunnel. Không cần thuê máy chủ, không cần mở cổng trên router.

**Cần bản LRemote 0.1.4 trở lên trên PC làm máy chủ.** Bản cũ chưa có khoá chặn người lạ thử mật khẩu, nên đừng mở ra internet với bản cũ.

Các bước này soạn theo tài liệu Cloudflare đọc ngày 23 và 24/12/2026, **chưa chạy thử với tài khoản thật**. Tên nút có thể khác đôi chút.

## Chi phí

| Mục | Giá |
|---|---|
| Cloudflare Tunnel | Tài liệu không ghi khoản phí nào cho cách dùng này |
| Chuyển hình khi hai máy không nối thẳng được (TURN) | Miễn phí 1.000 GB mỗi tháng, sau đó 0,05 USD mỗi GB |
| Tên miền | Bạn đã có |

Ở 10 Mb/s, một giờ điều khiển qua TURN tốn khoảng 4,5 GB, nên 1.000 GB được khoảng 220 giờ. Nối thẳng thì không tốn. Tài liệu không nói rõ có phải thêm thẻ thanh toán mới bật được TURN hay không. Nếu Cloudflare đòi thẻ, bạn có thể bỏ qua bước 3: máy nào nối thẳng được vẫn dùng bình thường.

## 1. Khoá các cửa trước

1. Bật xác thực hai lớp cho **tài khoản Cloudflare**. Ai vào được tài khoản này thì sửa được trang web mà trình duyệt của bạn mở, nên đây là cửa quan trọng nhất.
2. Trong LRemote, mở **Thiết bị** và thu hồi mọi máy bạn không còn dùng hoặc không nhận ra.
3. Điện thoại và laptop đã duyệt vào thẳng được PC mà không phải hỏi. Đặt khoá màn hình cho từng máy. Đừng đăng nhập trên trình duyệt của máy dùng chung.

## 2. Để PC tự chạy lại sau khi mất điện

1. Trong LRemote, mở **Cài đặt**, bật **Mở LRemote khi đăng nhập vào máy** và **Không cho máy ngủ**. Đóng cửa sổ thì máy chủ vẫn chạy ở khay.
2. Vào BIOS của PC, tìm mục tên kiểu **Restore on AC Power Loss** hoặc **After Power Failure**, chọn **Power On**.
3. Ngồi tại PC, vào **Cài đặt** > **Máy chủ**, bấm **Bật tự chạy** rồi cho phép khi Windows hỏi quyền quản trị (cần bản 0.1.8 trở lên). Từ đó máy chủ chạy ngay khi PC bật, kể cả chưa ai đăng nhập Windows, nên các máy khác nối lại được với nhau.
4. Điều khiển chính PC này vẫn phải chờ có người đăng nhập Windows. Muốn điều khiển được PC ngay sau khi mất điện thì để Windows tự đăng nhập bằng công cụ **Autologon** của Microsoft Sysinternals. Đổi lại, ai ngồi vào PC cũng vào được Windows.
5. Sau này sửa **Cấu hình qua internet** xong thì bấm **Áp dụng cấu hình**. Cập nhật app xong mà thấy nút **Cập nhật dịch vụ** thì bấm nút đó.

Đừng khoá màn hình PC bằng Windows + L nếu muốn điều khiển nó từ xa: bản này chưa điều khiển được màn hình khoá.

## 3. Tạo khoá TURN

1. Trong trang quản lý Cloudflare, vào **Realtime** > **TURN Server**, tạo một khoá. Mã bí mật chỉ hiện một lần.
2. Trên PC, mở LRemote > **Cài đặt** > **Cấu hình qua internet**. Bỏ dấu `#` và điền:

```
CF_TURN_KEY_ID=mã khoá
CF_TURN_API_TOKEN=mã bí mật
```

3. Lưu tệp, thoát LRemote ở khay rồi mở lại.

Bỏ qua TURN thì chỉ cần dòng này, để hai máy tự tìm đường nối thẳng:

```
STUN_URLS=stun:stun.cloudflare.com:3478
```

Giữ hai mã trên PC, đừng gửi cho ai và đừng dán vào khung chat.

## 4. Tạo đường hầm

1. Chọn một tên, ví dụ `remote.toolsmcp.uk`. Vào **DNS** > **Records** của tên miền, tìm `remote`. Đã có bản ghi trùng tên thì chọn tên khác, đừng sửa bản ghi đó.
2. Vào **Networking** > **Tunnels** > **Create Tunnel**, đặt tên `lremote`.
3. Chọn **Windows**. Tải và cài `cloudflared`, mở **Command Prompt** bằng quyền quản trị, rồi chạy lệnh cài đặt mà trang đó hiện ra. Lệnh chứa mã bí mật, đừng chia sẻ. `cloudflared` sẽ tự chạy mỗi khi PC khởi động.
4. Đợi đường hầm báo **Healthy**.
5. Mở đường hầm vừa tạo, ở **Routes** chọn **Add route** > **Published application**. Chọn tên con `remote`, tên miền `toolsmcp.uk`, và ở **Service URL** điền:

```
http://127.0.0.1:8788
```

6. Kiểm tra số cổng với dòng **Địa chỉ cho Cloudflare Tunnel** trong Cài đặt của LRemote. Dùng đúng cổng 8788, không dùng 8787: nhờ cổng này máy chủ biết ai đến từ internet.

## 5. Đổi địa chỉ trên các máy

Trên từng máy đã đăng nhập (trừ PC làm máy chủ), vào **Cài đặt** > **Máy chủ**:

- **Địa chỉ chính:** `https://remote.toolsmcp.uk`
- **Địa chỉ dự phòng:** địa chỉ nội bộ đang dùng, dạng `https://192.168...:8787`

Cùng mạng thì hình vẫn đi thẳng giữa hai máy. Mất internet thì app chuyển sang địa chỉ dự phòng.

## 6. Thêm thiết bị mới từ internet

Bình thường máy chủ từ chối mọi thiết bị lạ đăng nhập từ internet, kể cả khi đúng mật khẩu.

1. Trên một máy tính đã duyệt, mở **Thiết bị**, kéo xuống mục **Thêm thiết bị**, bấm **Cho thiết bị mới vào từ internet, 10 phút**.
2. Trên thiết bị mới, mở app hoặc `https://remote.toolsmcp.uk` rồi đăng nhập. Cửa đóng lại ngay sau một thiết bị.
3. So mã trên hai máy, giống hệt thì bấm **Duyệt**.

Trình duyệt trên cùng Wi-Fi mà mở bằng tên miền cũng tính là từ internet.

## 7. Kiểm tra

- [ ] Điện thoại tắt Wi-Fi, dùng 4G, mở `https://remote.toolsmcp.uk`: thấy trang đăng nhập, không có cảnh báo chứng chỉ.
- [ ] Chưa mở cửa mà đăng nhập: bị báo đang khoá thiết bị mới.
- [ ] Mở cửa, đăng nhập, duyệt: điều khiển được PC. Dòng ở góc ghi "Internet, nối thẳng" hoặc "Internet, qua máy chủ".
- [ ] Khởi động lại PC, đợi vài phút: nối lại được mà không phải làm gì, nếu đã chọn tự đăng nhập.

## Tắt nhanh

Muốn ngắt khỏi internet ngay: trong Cloudflare, xoá route `remote` của đường hầm. Hoặc trên PC, mở **Services** của Windows và dừng **Cloudflared**. Dùng trong cùng mạng không bị ảnh hưởng.

Mất điện thoại: mở LRemote trên máy khác, **Thiết bị** > nút **⋯** cạnh điện thoại đó > thu hồi. Phiên đang chạy cũng bị ngắt.

## Cloudflare thấy gì

Trang web, email và mật khẩu lúc đăng nhập đi qua Cloudflare, và về kỹ thuật họ đọc được. Hình màn hình, chuột và phím được mã hoá giữa hai máy của bạn, kể cả khi đi qua TURN.
