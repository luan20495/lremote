# Cài đặt LRemote

Thử nhanh trong cùng mạng: xem [SAME-NETWORK-TEST.md](SAME-NETWORK-TEST.md), chỉ cần cài app, không cần tài liệu này.

## 1. Đi qua internet mà không thuê máy chủ

Xem [INTERNET.md](INTERNET.md): một máy luôn bật làm máy chủ, đi qua Cloudflare Tunnel.

## 2. Thuê một máy chủ nhỏ

Một máy chủ Linux có IP công khai chạy được cả tài khoản lẫn TURN. Ví dụ gói rẻ nhất của DigitalOcean là 4 USD mỗi tháng với 512 MB RAM và 500 GiB truyền; nên chọn gói 1 GB RAM trở lên vì có PostgreSQL, và chọn vùng Singapore cho gần Việt Nam.

1. Trỏ tên miền về IP máy chủ. Mở cổng 80, 443 (TCP), 3478 (TCP và UDP), 49160 đến 49400 (UDP).
2. Chép thư mục `noidesk` lên máy chủ rồi:

```bash
cd noidesk/deploy
cp .env.example .env    # điền DOMAIN, PUBLIC_IP và hai mật khẩu
docker compose --env-file .env up -d --build
```

3. Mở `https://tên-miền`, tạo tài khoản đầu tiên. Người khác cần mã mời `SIGNUP_CODE`.

Tệp `docker-compose.yml` mới được kiểm tra cú pháp, chưa dựng thật. Bộ TURN (coturn) và máy chủ trên PostgreSQL đã chạy thử riêng trên Linux.

Quên mật khẩu (máy chủ chạy trong app thì đặt lại ngay trong Cài đặt của app): `docker compose exec server node apps/server/dist/admin.js reset-password email@congty.vn`

## 3. Tự build app

Cần Node 22.12 trở lên.

```bash
npm install
npm run build
npm run desktop                                  # chạy từ mã nguồn
npm run dist:mac -w @noidesk/desktop             # trên máy Mac, ra .dmg
npm run dist:win -w @noidesk/desktop             # trên máy Windows, ra tệp cài
npm run selftest -w @noidesk/desktop             # tự kiểm tra phần điều khiển chuột
```

Đặt sẵn địa chỉ máy chủ vào app: `NOIDESK_SERVER=https://noidesk.congty.vn npm run build`.

**Mac:** mỗi lần cài bản chưa ký mới, macOS có thể coi là app khác và đòi cấp lại quyền Ghi màn hình và Trợ năng. Từ macOS 15, hệ thống còn hỏi lại quyền ghi màn hình khoảng mỗi tháng. Ký bằng Developer ID thì hết phần cấp lại sau mỗi bản cài.

**Phát cho người khác** nên ký app trước; chi phí ở mục 8 của [DESIGN.md](../DESIGN.md).

## 4. Kiểm thử

```bash
npm test             # giao thức và máy chủ
npm run e2e:sim      # trọn phiên với máy giả lập
npm run e2e:desktop  # hai app máy tính thật trên Linux, cần Xvfb, openbox, xterm
npm run bench:net    # đo fps, độ trễ dưới mạng giả lập, cần quyền root trên Linux
```
