# Hợp đồng kết nối NoiDesk (giao thức v1)

Tài liệu này dành cho người làm bản web và bản điện thoại, máy tính bảng. Mã trong `packages/protocol` là nguồn đúng nhất; nếu tài liệu và mã khác nhau thì theo mã và báo lại.

## 1. Ai giữ thư mục nào

| Thư mục | Người giữ | Nội dung |
|---|---|---|
| `packages/protocol` | Agent lõi | Kiểu dữ liệu, chữ ký, chuỗi tin cậy, bảng phím |
| `packages/core` | Agent lõi | `NoiDeskClient`, `ViewerSession`, `HostAgent`, `attachKeyboardMouse` |
| `apps/server` | Agent lõi | Tài khoản, thiết bị, bắt tay, TURN |
| `apps/desktop` | Agent lõi | App Mac và Windows |
| `tools/simulator`, `e2e/simulator.e2e.mjs`, `docs/HOP-DONG.md` | Agent lõi | Máy giả lập và hợp đồng |
| `apps/web` | Agent web | Bản điều khiển trên trình duyệt |
| `apps/mobile` | Agent điện thoại | iPhone, iPad, Android |

Cần đổi phần của agent khác thì nhờ kênh chính chuyển lời, không tự sửa. `package.json` và `package-lock.json` ở gốc do agent lõi giữ. Thư mục `apps/*` tự vào workspace, nên app mới chỉ cần `package.json` của riêng nó; mỗi agent chạy `npm install` trong bản sao riêng và **không** chép `node_modules`, `dist` hay lockfile đã đổi lên thư mục chung.

## 2. Chạy ở máy

Cần Node 22.12 trở lên. Không cần Docker hay PostgreSQL: máy chủ dùng PGlite nhúng.

```bash
npm install
npm run build
npm run server          # http://localhost:8787
npm run sim             # máy giả lập, tự đăng ký tài khoản đầu tiên và tự duyệt mọi thiết bị
```

Tài khoản thử: `sim@noidesk.local` / `noidesk-sim-2026`. Đăng nhập từ app của bạn bằng tài khoản này, máy giả lập duyệt sau dưới 1 giây, rồi "Máy giả lập" hiện trong danh sách với `hosting: true`.

- Chạy máy chủ trước máy giả lập. Xoá `apps/server/data` để làm lại từ đầu.
- Dev server của bạn chạy ở cổng khác thì khai nguồn: `ALLOWED_ORIGINS=http://localhost:5173 npm run server`. Hoặc proxy `/api` và `/ws` (có `ws: true`) về cổng 8787.
- Phục vụ bản web đã build từ chính máy chủ: `WEB_DIR=/duong/dan/apps/web/dist npm run server`. Có sẵn fallback SPA và CSP (`script-src 'self'`, không inline script).
- Máy giả lập nhận `--consent=yes|denied|timeout|no-permission`, `--approve=auto|off`, `--platform=mac|windows`, `--data=<thư mục>`, `--name=<tên>`. Ví dụ: `npm run sim -- --consent=denied`.
- Mọi thao tác nhận được đều in ra dòng `SIM input {...}`, nên có thể kiểm bằng cách đọc log.
- Kiểm thử đầu cuối mẫu: `npm run e2e:sim`. Trang `tools/simulator/src/viewer.html` là ví dụ điều khiển nhỏ nhất.

## 3. Hai cách tích hợp

**JavaScript/TypeScript (web, Capacitor, React Native có WebCrypto + WebRTC):** dùng `@noidesk/core`, không tự viết lại giao thức.

```ts
import { NoiDeskClient, IndexedDbStore, ViewerSession, attachKeyboardMouse, reasonText } from '@noidesk/core';

const client = new NoiDeskClient({ store: new IndexedDbStore() });
const me = (await client.restore()) ?? (await client.login({ serverUrl: location.origin, email, password, name: 'Chrome trên MacBook', platform: 'web', canHost: false }));
client.on('devices', refresh);      // danh sách đổi
client.on('signedOut', showLogin);  // bị thu hồi
client.connect();

const s = new ViewerSession(client, device, { viewerIsMac });
s.on('state', ({ state, reason }) => ...);   // waiting | connecting | connected | unstable | ended
s.on('stream', (st) => (video.srcObject = st));
s.on('info', (i) => ...);                     // danh sách màn hình, canInput
s.on('stats', (x) => ...);                    // rttMs, fps, kbps, codec, route
const detach = attachKeyboardMouse(surface, video, s);  // chuột + phím vật lý; bỏ qua cảm ứng
await s.start();
s.click(0.5, 0.5); s.move(x, y); s.wheel(0, 120); s.key('KeyA', true); s.text('xin chào');
s.setDisplay(id); s.setQuality('smooth'); s.sendClipboard(text); s.end();
```

Cảm ứng do app tự làm: đổi cử chỉ thành `move`, `button`, `click`, `wheel`; đổi bàn phím ảo thành `text()` và `combo()`. `toVideoPoint()` đổi toạ độ màn hình sang 0..1.

**Ngôn ngữ khác (Flutter, Swift, Kotlin):** làm theo mục 4 tới 7. Phần dễ sai nhất là định dạng chữ ký, xem mục 5.

## 4. API HTTP

Gốc: `/api/v1`. Thân JSON. Lỗi luôn có dạng `{ "code": "...", "message": "câu tiếng Việt hiện được cho người dùng" }`. Hãy rẽ nhánh theo `code`.

| Lệnh | Cần | Thân gửi | Trả về |
|---|---|---|---|
| `GET /health` | không | | `{name, protocol}` |
| `POST /auth/nonce` | không | `{}` | `{nonce}` dùng một lần, sống 2 phút |
| `POST /auth/register` | không | `{email, password, nonce, signature, device, signupCode?}` | `AuthResult` kèm `recoveryCodes` (chỉ hiện một lần) |
| `POST /auth/login` | không | như trên, không có `signupCode` | `AuthResult`; thiết bị mới là `pending` |
| `POST /auth/token` | không | `{deviceId, nonce, signature}` | `AuthResult` với token mới |
| `GET /me` | token, kể cả chờ duyệt | | `Me` |
| `POST /auth/recover` | token chờ duyệt | `{code}` | `Me` đã duyệt |
| `POST /auth/password` | token | `{current, next}` | `{ok}` |
| `POST /auth/recovery-codes` | token | `{password}` | `{recoveryCodes}`; mọi mã cũ hết tác dụng |
| `GET /devices` | token | | `DeviceView[]`, gồm cả đã thu hồi |
| `POST /devices/:id/approve` | token | `{signature}` | 204 |
| `PATCH /devices/:id` | token | `{name}` | 204 |
| `DELETE /devices/:id?cascade=1` | token | | 204. Từ chối, thu hồi hoặc tự đăng xuất |
| `GET /history` | token | | `HistoryItem[]`, 100 mục gần nhất |
| `GET /ice` | token | | `{iceServers}` cho `RTCPeerConnection` |

`device` = `{name, platform, canHost, publicKey}`, `platform` là `mac|windows|linux|ios|android|web`. Web và điện thoại luôn gửi `canHost: false`. Token gửi ở `Authorization: Bearer`, sống 15 phút.

Mã lỗi cần xử lý: `bad_credentials`, `signup_closed`, `signup_code`, `email_taken`, `weak_password`, `rate_limited`, `device_pending`, `unauthorized` (xin token mới), `revoked` (xoá khoá, về màn hình đăng nhập), `bad_code`.

## 5. Khoá và chữ ký

- Mỗi thiết bị tự sinh một cặp khoá **ECDSA P-256**, khoá riêng không rời máy (IndexedDB non-extractable, iOS Keychain/Secure Enclave, Android Keystore).
- `publicKey`: điểm chưa nén 65 byte (`0x04 || X || Y`), base64url không đệm, 87 ký tự.
- Chữ ký: ECDSA với SHA-256, dạng **thô `r || s` 64 byte** (IEEE P1363), base64url không đệm. Keychain và Keystore trả về DER nên phải đổi.
- Chuỗi được ký là UTF-8, các phần nối bằng `\n`:

| Việc | Chuỗi |
|---|---|
| Đăng ký, đăng nhập | `noidesk-login-v1\n{nonce}\n{email viết thường}` |
| Xin token | `noidesk-token-v1\n{nonce}\n{deviceId}` |
| Duyệt thiết bị | `noidesk-approve-v1\n{accountId}\n{deviceId}\n{publicKey}` |
| Tin bắt tay | `noidesk-signal-v1\n{body}` với `body` là nguyên chuỗi đã gửi |

Mã so mắt 12 ký tự: xem `deviceCode()` trong `packages/protocol/src/crypto.ts`.

**Duyệt thiết bị.** Thiết bị mới hiện mã của chính nó và chờ. Trên thiết bị cũ, người dùng so mã rồi bấm duyệt, app ký `approve`. Màn hình duyệt **phải** hiện mã, đây là bước chống tráo khoá.

**Chuỗi tin cậy.** Sau khi được duyệt, app ghim khoá của chính nó và của thiết bị gốc. Trước khi điều khiển, kiểm tra chuỗi chữ ký từ máy đích về khoá đã ghim (`client.trusts()`). Thiết bị vào bằng mã khôi phục không có chữ ký duyệt, nên các máy khác hiện "chưa xác minh" tới khi người dùng so mã và bấm tin ngay trên máy đó (`trustLocally()`).

## 6. Kênh tin `/ws`

Tin đầu tiên trong 10 giây: `{"t":"auth","token":"...","role":"ui","v":1}`. Nhận `{"t":"ready"}` là xong.

| Gửi lên | Nhận về |
|---|---|
| `{t:'ping'}` | `{t:'pong'}` |
| `{t:'session.open', sessionId, hostId}` (`sessionId` là UUID do bên điều khiển tạo) | `{t:'devices'}`: gọi lại `GET /devices` |
| `{t:'signal', sessionId, body, sig}` | `{t:'signal', sessionId, from, body, sig}` |
| `{t:'session.end', sessionId, reason}` | `{t:'session.ended', sessionId, reason}` |
| `{t:'session.resume', sessionId}`: gửi cho mỗi phiên đang chạy, ngay sau khi nối lại | các tin đã lỡ, hoặc `session.ended` nếu phiên không còn |
| | `{t:'error', code, sessionId?}`: `host_offline`, `same_device`, `device_pending`, `unsupported_version` |
| | `{t:'signed-out'}`: thiết bị bị thu hồi |

Mã đóng: 4001 hết hạn hoặc chưa đăng nhập, 4003 thu hồi, 4008 gửi quá nhanh (400 tin mỗi 10 giây), 4010 sai phiên bản. Mất kết nối thì nối lại với độ trễ tăng dần.

**Bắt tay.** `body` là JSON `{sessionId, from, to, seq, payload}`, `seq` tăng từ 1.

1. Bên điều khiển: `session.open`, rồi `payload {kind:'request', name}`.
2. Máy đích kiểm tra chữ ký và chuỗi tin cậy, rồi gửi `{kind:'offer', sdp}` ngay nếu máy để chế độ vào thẳng (mặc định). Máy để chế độ hỏi thì chờ người ngồi ở đó bấm Cho phép, tối đa 30 giây.
3. Bên điều khiển kiểm tra chữ ký, trả `{kind:'answer', sdp}`.
4. Hai bên trao đổi `{kind:'ice', candidate}`.

**Khi không mở được WebSocket.** Safari thường từ chối `wss` với chứng chỉ tự ký dù người dùng đã chấp nhận trang, và vài proxy chặn WebSocket. Sau 2 lần hỏng liên tiếp, `@noidesk/core` tự dùng kênh HTTPS, `client.link` và các sự kiện không đổi:

- `GET /api/v1/channel` với `Authorization: Bearer`: dòng `text/event-stream`, tin đầu là `{t:'channel', key}`, tiếp theo là đúng các tin của `/ws` (`ready`, `devices`, `signal`...). Chỉ dành cho bên điều khiển.
- `POST /api/v1/channel` với `{key, messages: [...]}`: gửi tin lên theo thứ tự. Im lặng 45 giây thì máy chủ đóng kênh. Kênh đã đóng trả 404.

**Đổi đường truyền.** Máy đích có thể gửi `offer` mới giữa phiên (ICE restart) với `n` tăng dần; trả `answer` kèm đúng `n` đó. Bên điều khiển gửi `{kind:'restart'}` để nhờ máy đích làm việc này, ví dụ khi vừa đổi mạng. Máy đích gửi `{t:'hb'}` mỗi 250 ms trên kênh `moves`; hơn 1 giây không thấy thì nên gửi `restart`. Rớt `/ws` thì máy chủ giữ phiên 45 giây chờ `session.resume`. `@noidesk/core` đã làm sẵn tất cả.

Tin sai chữ ký, sai phiên hoặc lặp `seq` thì dừng phiên. Mất kênh `/ws` khi WebRTC đang chạy thì **không** dừng phiên.

Lý do kết thúc: `viewer-ended`, `host-stopped`, `denied`, `timeout`, `busy`, `untrusted`, `no-permission`, `revoked`, `disconnected`, `link-failed`, `bad-signature`. `reasonText()` có câu tiếng Việt cho từng lý do.

## 7. Kênh dữ liệu WebRTC

Máy đích tạo cả ba kênh và một track video.

| Kênh | Kiểu | Nội dung |
|---|---|---|
| `input` | có thứ tự, đảm bảo | bấm, cuộn, phím, chữ |
| `moves` | không thứ tự, không gửi lại | chỉ di chuột |
| `control` | có thứ tự, đảm bảo | màn hình, chất lượng, clipboard |

Sự kiện nhập, mỗi tin một JSON. `n` là số nguyên tăng dần dùng chung cho cả hai kênh; `x`, `y` trong 0..1 của màn hình đang xem.

| Tin | Nghĩa |
|---|---|
| `{t:'m', n, x, y}` | di chuột, tối đa khoảng 125 tin mỗi giây |
| `{t:'b', n, b, d, x, y}` | nút `b`: 0 trái, 1 giữa, 2 phải; `d` true là nhấn |
| `{t:'w', n, dx, dy}` | cuộn theo pixel, dương là xuống hoặc sang phải |
| `{t:'k', n, c, d}` | phím theo `KeyboardEvent.code`; danh sách trong `KEYS` |
| `{t:'x', n, s}` | gõ chuỗi Unicode, tối đa 1000 ký tự; dùng cho bàn phím ảo và bộ gõ |
| `{t:'r', n}` | nhả mọi phím và nút; gửi khi app mất tiêu điểm hoặc xuống nền |

`control`, từ máy đích: `{t:'info', name, platform, displays, active, clipboard, canInput, locked?}`, `{t:'clip', text}`, `{t:'stats', encodeMs, hardware, encoder, limitedBy}` mỗi 2 giây. Từ bên điều khiển: `{t:'display', id}`, `{t:'quality', mode: auto|sharp|smooth}`, `{t:'clip', text}` (tối đa 200.000 ký tự).

## 8. Đánh phiên bản

- `PROTOCOL_VERSION` là số nguyên, gửi ở `auth.v`. Chỉ tăng khi bản cũ không còn nói chuyện được với bản mới.
- Thêm trường hoặc loại tin mới thì không tăng: bên nhận phải bỏ qua trường và loại tin không biết.
- Mỗi thay đổi ghi một dòng vào mục 9.

## 9. Nhật ký thay đổi

- v1: bản đầu.
- v1, 24/12/2026, tương thích ngược, build lại `@noidesk/core` là có:
  - `session.resume`, `payload.kind = 'restart'`, `n` trong `offer` và `answer`, nhịp `hb` trên kênh `moves`.
  - `stats` và `locked` trên kênh `control`. `LinkStats` thêm `network` (`lan`, `internet`, `relay`), `latencyMs`, `receiveMs`, `encodeMs`, `hardware`, `limitedBy`, `loss`.
  - `client.setServer(url, 'main' | 'alt')` và `identity.altServerUrl`: địa chỉ dự phòng. `client.probe()`: kiểm tra nhanh kênh tin khi app thức dậy hoặc trở lại từ nền.
  - `POST /auth/recovery-codes`, `client.renewRecoveryCodes(password)`: tạo lại mã khôi phục.
  - Máy chủ cho phép sẵn nguồn `capacitor://localhost` và `https://localhost`.
  - Thiết bị vừa được duyệt nhận điều khiển được ngay, không phải nối lại.
  - `GET /ice` có thể trả nhiều máy chủ TURN (coturn hoặc Cloudflare).
  - Kênh tin dự phòng qua HTTPS (`/api/v1/channel`) khi không mở được WebSocket. Bản web phải build lại để có.
  - Mật khẩu được đưa về Unicode NFC trước khi băm, nên cùng một chữ có dấu gõ trên máy nào cũng khớp. Lịch sử có thêm loại `password.reset`.
  - **Duyệt một thiết bị nghĩa là cho nó điều khiển mà không hỏi lại.** Màn hình duyệt ở mọi app phải nói rõ điều này. Từng máy vẫn đổi được sang hỏi mỗi lần hoặc không cho điều khiển. Thiết bị vào bằng mã khôi phục bị từ chối cho tới khi người ở máy đó so mã và xác nhận.
  - `PASSWORD_MIN` (6) và `passwordProblem(password)`: luật mật khẩu mới, dùng chung cho máy chủ và mọi app. Đừng ghi cứng con số ở giao diện.
  - `SHORTCUTS`: danh sách phím tắt của Windows và Mac để làm nút. `ViewerSession.key()` khi bật đổi phím thì tự đổi cả Alt+Tab thành ⌘Tab và ngược lại.
