# NoiDesk bản web

Điều khiển Mac hoặc Windows từ trình duyệt trên máy tính. Dùng `@noidesk/core`, theo `docs/HOP-DONG.md`. React 19 và Vite 8, đều giấy phép MIT.

## Dựng và chạy

Cần Node 22.12 trở lên. Chạy ở thư mục gốc `noidesk`:

```bash
npm install
npm run build
npm run build -w @noidesk/web
WEB_DIR=../web/dist npm run server
```

Mở http://localhost:8787. Chưa có máy thật thì mở thêm cửa sổ lệnh, chạy `npm run sim`, rồi đăng nhập `sim@noidesk.local` / `noidesk-sim-2026`.

`WEB_DIR` tính từ `apps/server`, vì npm chạy máy chủ trong thư mục đó. Đường dẫn tuyệt đối cũng được. Trên Windows (PowerShell): `$env:WEB_DIR='../web/dist'; npm run server`.

Khi sửa giao diện: để máy chủ chạy, rồi `npm run dev -w @noidesk/web` và mở http://localhost:5173. Máy chủ ở chỗ khác thì đặt `NOIDESK_SERVER`.

Mở từ máy khác trong mạng thì phải có https, vì trình duyệt chỉ cho tạo khoá thiết bị trên trang an toàn. Với `TLS=self`, trình duyệt sẽ cảnh báo chứng chỉ ở lần đầu.

## Kiểm thử

```bash
npm run e2e -w @noidesk/web                                # Chrome đã cài trên máy
E2E_BROWSER=/duong/dan/chromium npm run e2e -w @noidesk/web
E2E_BROWSER=electron npm run e2e -w @noidesk/web           # nhân Chromium của Electron
E2E_ENGINE=firefox npm run e2e -w @noidesk/web             # cần Firefox của Playwright; tương tự với webkit
```

Bài thử tự mở máy chủ và máy giả lập riêng. `E2E_SHOTS=<thư mục>` lưu ảnh từng màn hình.

Đã chạy trên Linux ngày 23/12/2026, mọi bước đạt: Chromium 158 không giao diện và Electron (Chromium 156). Chưa thử: Firefox, Safari, Edge, trình duyệt trên Mac và Windows thật, máy bị điều khiển thật, mạng khác nhau qua TURN, phím hệ thống khi toàn màn hình.

## Giới hạn theo trình duyệt

- **Phím hệ thống:** Alt+Tab, phím Windows và Ctrl+W chỉ gửi được khi toàn màn hình trên Chrome hoặc Edge (Keyboard Lock). Ở nơi khác thì dùng nút **Phím**.
- **Clipboard:** Ctrl+V hoặc Cmd+V đưa chữ sang máy kia rồi mới dán, không cần xin quyền. Chiều về, nếu trình duyệt không cho ghi thì hiện nút **Chép về máy này**. Chỉ có chữ, chưa có ảnh hay tệp.
- **Ctrl+Alt+Del:** không có nút, vì Windows không nhận tổ hợp này từ SendInput.
- **Cảm ứng:** chưa hỗ trợ, thuộc phần app điện thoại và máy tính bảng.

## Việc cần ở phần lõi

Bản web không tự sửa mã chung. `de-xuat-phan-loi.patch` chứa hai sửa đổi dưới đây, đã qua bộ kiểm thử web, `e2e:sim` và 14 bài thử máy chủ. Áp ở thư mục gốc bằng `patch -p1 < apps/web/de-xuat-phan-loi.patch`.

1. **Máy kia vẫn "đang bị điều khiển" khoảng 15 giây sau khi đã ngắt**, nếu kênh `/ws` từng đứt trong phiên. Máy chủ đã quên phiên nên không chuyển `session.end`. Sửa: `HostSession` kết thúc khi kênh `control` đóng.
2. **Máy tính vừa được duyệt chưa điều khiển được cho tới khi app của nó nối lại `/ws`**, vì máy chủ chỉ xét vai trò `host` lúc xác thực. Sửa: máy chủ nâng vai trò ngay khi duyệt. Đường vào bằng mã khôi phục (`AuthService.recover`) cũng cần gọi như vậy; bản vá chưa gồm phần này.

Nên thêm `npm run build -w @noidesk/web` vào lệnh `build` ở gốc.
