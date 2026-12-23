# NoiDesk cho iPhone, iPad và Android

App điều khiển máy Mac và Windows bằng cảm ứng. Điện thoại ở đây chỉ là bên điều khiển, chưa cho máy khác điều khiển nó.

**Công nghệ:** Capacitor 9, Preact và `@noidesk/core`. App dùng lại nguyên phần mã hoá, duyệt thiết bị và WebRTC của lõi chung, nên iOS, Android, web và máy tính không bị lệch giao thức. Flutter vẽ giao diện tốt, nhưng phải viết lại và giữ song song toàn bộ giao thức bằng Dart. Mọi thư viện app dùng đều có giấy phép MIT hoặc 0BSD, bán bản đóng mã được.

## 1. Chuẩn bị máy chủ

App chỉ nhận địa chỉ `https` có chứng chỉ mà điện thoại tin, ví dụ Caddy hoặc Cloudflare Tunnel với tên miền thật. Chế độ `TLS=self` của máy chủ **không** dùng được trên điện thoại, vì app chưa có hộp thoại so vân tay chứng chỉ như app máy tính.

Máy chủ cho phép sẵn hai nguồn của app: `capacitor://localhost` (iOS) và `https://localhost` (Android).

## 2. Dựng app

Cần Node 24 trở lên cho công cụ của Capacitor. Chạy ở thư mục gốc `noidesk`:

```bash
npm install
npm run build -w @noidesk/protocol && npm run build -w @noidesk/core
npm run sync -w @noidesk/mobile
```

`sync` build phần giao diện rồi chép vào dự án iOS và Android. Chạy lại mỗi khi sửa mã trong `src`.

### iPhone và iPad

Cần máy Mac có Xcode 27 trở lên. App chạy từ iOS 16.4.

1. Chạy `npm run ios -w @noidesk/mobile` để mở Xcode.
2. Chọn target **App**, mục **Signing & Capabilities**, chọn Team của bạn.
3. Đổi **Bundle Identifier** thành mã riêng, ví dụ `vn.congty.noidesk`.
4. Cắm iPhone hoặc iPad, chọn nó ở thanh trên, bấm **Run**.
5. Lần đầu, trên iPhone mở **Cài đặt > Cài đặt chung > VPN & Quản lý thiết bị** và tin nhà phát triển.

Thử nhanh không cần iPhone: chạy máy chủ và máy giả lập ngay trên Mac, chọn iPad hoặc iPhone Simulator trong Xcode, rồi nhập máy chủ `http://localhost:8787`.

### Android

Cần Android Studio 2026.1.4 trở lên, trên Mac, Windows hoặc Linux. App chạy từ Android 8, với Android System WebView 111 trở lên.

1. Chạy `npm run android -w @noidesk/mobile` để mở Android Studio, chờ Gradle tải xong.
2. Trên điện thoại bật **Tuỳ chọn nhà phát triển > Gỡ lỗi USB**, rồi cắm cáp.
3. Bấm **Run**. Muốn có tệp APK thì vào **Build > Generate App Bundles or APKs > Generate APKs**.

Thử nhanh khi chưa có https: chạy máy chủ trên máy tính, gõ `adb reverse tcp:8787 tcp:8787`, rồi nhập máy chủ `http://localhost:8787`. Điện thoại và máy tính vẫn phải chung Wi-Fi vì hình đi thẳng giữa hai máy.

Android 17 trở lên hỏi quyền truy cập mạng nội bộ ở lần mở đầu. Bấm cho phép để hai máy nối thẳng.

### Dựng trên GitHub

Kho riêng tư `luan20495/noidesk` có sẵn quy trình **App điện thoại** trong mục **Actions**. Nó chỉ chạy khi bấm **Run workflow**, để không tốn phút chạy.

- **Android:** tải `NoiDesk-android-apk` ở cuối trang lần chạy, giải nén rồi mở `app-debug.apk` trên điện thoại. Mỗi lần dựng ký bằng khoá thử khác nhau, nên gỡ bản cũ trước khi cài bản mới.
- **iOS:** `NoiDesk-ios-simulator` chỉ chạy trên Simulator của Mac. Muốn cài lên iPhone hay iPad thì dựng bằng Xcode với tài khoản Apple của bạn, như các bước ở trên.

## 3. Khi nào cần tài khoản nhà phát triển

| Việc | Apple | Google |
|---|---|---|
| Cài thử lên máy của mình | Apple Account miễn phí. Hết hạn sau 7 ngày, tối đa 3 thiết bị | Không cần, cài qua cáp (adb) |
| Phát cho người trong công ty | Apple Developer Program, 99 USD mỗi năm, qua TestFlight hoặc Ad Hoc | Gửi APK. Từ 2027 Google bắt đầu áp dụng xác minh nhà phát triển trên toàn cầu; có loại tài khoản miễn phí tới 50 thiết bị |
| Đưa lên store để bán | Apple Developer Program. Đứng tên công ty thì cần số D-U-N-S | Google Play, 25 USD một lần |

Đọc ngày 23/12/2026 tại developer.apple.com/support/compare-memberships, developer.apple.com/support/enrollment và developer.android.com/developer-verification/guides/faq.

Trước khi phát hành, đổi `appId` trong `capacitor.config.ts`, `PRODUCT_BUNDLE_IDENTIFIER` trong Xcode và `applicationId` trong `android/app/build.gradle`. Mã này không đổi được sau khi lên store.

## 4. Kiểm thử

```bash
npm test -w @noidesk/mobile                                    # cử chỉ, bộ gõ, phóng to, bảng phím
npm run build && npm run e2e -w @noidesk/mobile                # máy chủ và máy giả lập thật, nguồn iOS
ORIGIN=https://localhost npm run e2e -w @noidesk/mobile        # như trên, nguồn Android
```

Kiểm thử đầu cuối chạy trong Chromium, giả cảm ứng nhiều ngón và bộ gõ. Nó không thay được máy thật.

### Cần thử trên máy thật

- [ ] Dựng được trong Xcode và Android Studio
- [ ] Gõ Telex và VNI bằng bàn phím iOS, Gboard, Laban Key
- [ ] Bàn phím ảo đẩy đúng hàng phím lên, cất bàn phím thì hình về chỗ cũ
- [ ] Hình có độ trễ chấp nhận được, trên Wi-Fi và 4G
- [ ] Khoá màn hình rồi mở lại thì tự nối
- [ ] Vuốt gần mép không bị hệ điều hành cướp cử chỉ
- [ ] iPad với bàn phím và chuột rời
- [ ] Gửi và lấy clipboard (iOS sẽ hỏi quyền dán)

## 5. Mã nguồn

| Tệp | Việc |
|---|---|
| `src/lib/gestures.ts` | Đổi cử chỉ nhiều ngón thành chuột |
| `src/lib/typing.ts` | Đổi bàn phím ảo và bộ gõ tiếng Việt thành phím |
| `src/lib/view.ts` | Phóng, kéo và đổi toạ độ |
| `src/lib/keys.ts` | Phím tắt theo Mac và Windows |
| `src/lib/native.ts` | Mọi chỗ gọi phần gốc của iOS và Android |
| `src/screens/*` | Đăng nhập, chờ duyệt, danh sách máy, điều khiển |
| `ios/`, `android/` | Dự án gốc. Phần do Capacitor sinh ra không lưu, `sync` sẽ tạo lại |

Khoá thiết bị nằm trong IndexedDB ở dạng không xuất ra được. Gỡ app, hoặc hệ điều hành dọn dữ liệu khi máy quá đầy, thì phải đăng nhập và duyệt lại.
