# Dùng LRemote qua internet

PC Windows luôn bật làm máy chủ, tên miền của bạn dẫn tới nó qua Cloudflare Tunnel. Không cần thuê máy chủ, không cần mở cổng trên router.

**Cần bản LRemote 0.1.10 trở lên trên PC làm máy chủ và trên mọi máy bị điều khiển.** Bản cũ có lỗi để người lạ làm máy chủ dừng, và không đếm được lưu lượng.

Đường này đã chạy thật ngày 24/12/2026: một máy Mac điều khiển PC Windows từ mạng khác.

## Chi phí

| Mục | Giá |
|---|---|
| Cloudflare Tunnel | Tài liệu không ghi khoản phí nào cho cách dùng này |
| Chuyển hình khi hai máy không nối thẳng được (TURN) | Miễn phí 1.000 GB mỗi tháng, sau đó 0,05 USD mỗi GB |
| Tên miền | Bạn đã có |

Nối thẳng thì không tốn. Qua TURN, hình dùng nhiều nhất 8 Mb/s, tức khoảng 3,6 GB một giờ, nên 900 GB được ít nhất 250 giờ.

**LRemote tự ngừng dùng TURN khi đã chuyển 900 GB trong 31 ngày gần nhất**, để không phát sinh tiền. Hai máy cùng mạng hoặc nối thẳng được thì vẫn dùng bình thường. Xem đã dùng bao nhiêu ở **Cài đặt** > **Máy chủ**. Muốn đổi mức thì thêm dòng này vào **Cấu hình qua internet**:

```
RELAY_LIMIT_GB=900
```

Phần chừa lại 100 GB là cho những gì LRemote không thấy: dịch vụ khác cùng dùng Cloudflare Realtime trên tài khoản đó, và vài giây cuối nếu máy tắt đột ngột.

## 1. Khoá các cửa trước

1. Bật xác thực hai lớp cho **tài khoản Cloudflare**. Ai vào được tài khoản này thì sửa được trang web mà trình duyệt của bạn mở, nên đây là cửa quan trọng nhất.
2. Trong LRemote, mở **Thiết bị** và thu hồi mọi máy bạn không còn dùng hoặc không nhận ra.
3. Điện thoại và laptop đã duyệt vào thẳng được PC mà không phải hỏi. Đặt khoá màn hình cho từng máy. Đừng đăng nhập trên trình duyệt của máy dùng chung.

## 2. Để PC tự chạy lại sau khi mất điện

1. Trong LRemote, mở **Cài đặt**, bật **Mở LRemote khi đăng nhập vào máy** và **Không cho máy ngủ**. Đóng cửa sổ thì máy chủ vẫn chạy ở khay.
2. Vào BIOS của PC, tìm mục tên kiểu **Restore on AC Power Loss** hoặc **After Power Failure**, chọn **Power On**.
3. Ngồi tại PC, vào **Cài đặt** > **Máy chủ**, bấm **Bật tự chạy** rồi cho phép khi Windows hỏi quyền quản trị (cần bản 0.1.9 trở lên). Từ đó máy chủ chạy ngay khi PC bật, kể cả chưa ai đăng nhập Windows, nên các máy khác nối lại được với nhau.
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

Làm trên PC, trong **Windows PowerShell**. `remote.example.com` ở đây và bên dưới chỉ là ví dụ, hãy thay bằng tên của bạn. Trước đó vào **DNS** > **Records** của tên miền, chắc rằng chưa có bản ghi nào trùng tên.

1. Cài công cụ của Cloudflare, rồi đóng và mở lại PowerShell:

```
winget install --id Cloudflare.cloudflared
```

2. Đăng nhập. Trình duyệt mở ra, chọn đúng tên miền:

```
cloudflared tunnel login
```

3. Tạo đường hầm và gắn tên:

```
cloudflared tunnel create lremote
cloudflared tunnel route dns lremote remote.example.com
```

4. Tạo thư mục `C:\LRemoteTunnel` với tệp `config.yml`. Mã đường hầm và tệp `.json` là hai thứ mà lệnh `create` vừa in ra:

```
tunnel: mã đường hầm
credentials-file: đường dẫn tới tệp .json
ingress:
  - hostname: remote.example.com
    service: http://127.0.0.1:8788
  - service: http_status:404
```

5. Chạy thử:

```
cloudflared tunnel --config C:\LRemoteTunnel\config.yml run
```

Thấy các dòng **Registered tunnel connection** là được. Đường hầm chỉ chạy khi cửa sổ này còn mở, nên làm tiếp bước 6.

6. **Cho LRemote tự chạy đường hầm** (từ bản 0.1.21). Đóng cửa sổ lệnh ở bước 5. Ngồi tại PC, mở LRemote > **Cài đặt** > **Máy chủ**, ở mục **Đường vào từ internet** bấm **Để LRemote tự chạy**. Thấy **đang chạy** kèm tên miền là xong.

LRemote dùng đúng công cụ và tệp `config.yml` vừa tạo, không sửa gì trong đó. Đường hầm mở khi app chạy ở khay và tắt khi thoát app. Rớt mạng hay công cụ bị tắt thì app tự chạy lại. Tệp cấu hình để chỗ khác thì app cho chọn. Tệp có mục khác ngoài các trang web, ví dụ SSH hoặc ghi nhật ký ra tệp, thì app không tự chạy.

PC có nhiều người dùng chung thì để tệp cấu hình và tệp `.json` trong `C:\Users\tên bạn\.cloudflared` rồi chọn tệp đó, vì người dùng khác trên PC thường sửa được thư mục tạo ngay trong ổ `C:`.

Muốn đường hầm chạy cả khi chưa ai đăng nhập Windows (dùng cùng **Bật tự chạy** ở mục 2) thì vẫn phải cài công cụ của Cloudflare thành dịch vụ Windows. Khi đó đừng bật mục này, vì chạy hai nơi là thừa.

Tệp `.json` và tệp `cert.pem` là chìa khoá của đường hầm, đừng gửi cho ai.

Số cổng phải khớp dòng **Địa chỉ cho Cloudflare Tunnel** trong Cài đặt của LRemote. Dùng đúng cổng 8788, không dùng 8787: nhờ cổng này máy chủ biết ai đến từ internet.

## 5. Đổi địa chỉ trên các máy

Trên từng máy đã đăng nhập (trừ PC làm máy chủ), vào **Cài đặt** > **Máy chủ**:

- **Địa chỉ chính:** `https://remote.example.com`
- **Địa chỉ dự phòng:** địa chỉ nội bộ đang dùng, dạng `https://192.168...:8787`

Cùng mạng thì hình vẫn đi thẳng giữa hai máy. Mất internet thì app chuyển sang địa chỉ dự phòng.

## 6. Thêm thiết bị mới từ internet

1. Trên thiết bị mới, mở app hoặc `https://remote.example.com` rồi đăng nhập. Đúng mật khẩu thì thiết bị vào hàng chờ.
2. Trên một máy đã duyệt, mở **Thiết bị**, so mã trên hai máy, giống hệt thì bấm **Duyệt**. Duyệt một lần là dùng mãi.

Ai được duyệt sẽ điều khiển được PC, nên đừng duyệt thiết bị lạ, kể cả khi tên trông quen. Thấy thiết bị lạ trong hàng chờ nghĩa là có người biết mật khẩu: bấm từ chối rồi đổi mật khẩu.

Bấm **Duyệt** xong, app hỏi lại mật khẩu của tài khoản. Thu hồi một thiết bị cũng vậy, để người cầm được máy của bạn không tự cho máy khác vào.

### Bật xác thực hai bước (nên làm, từ bản 0.1.18)

Bật lên thì người biết mật khẩu vẫn không vào được nếu không có mã trên điện thoại của bạn.

1. Trên máy đã duyệt, mở **Cài đặt**, bấm **Bật xác thực hai bước**, nhập mật khẩu. Trên web thì vào biểu tượng tài khoản > **Xác thực hai bước**.
2. Mở Google Authenticator, 1Password hoặc Mật khẩu của Apple trên điện thoại, thêm tài khoản rồi quét hình.
3. Nhập mã 6 số mà điện thoại đang hiện, bấm **Bật**.

Giữ các mã khôi phục ở nơi khác điện thoại: mất điện thoại thì nhập một mã khôi phục thay cho mã 6 số. Mất cả hai thì ngồi tại PC làm máy chủ, vào **Quên mật khẩu**: việc này đặt lại mật khẩu và tắt luôn xác thực hai bước.

Trang web hỏi lại mật khẩu mỗi ngày một lần. App trên máy tính thì không.

Khi có người thử mật khẩu, xin vào hay đổi gì trong tài khoản, các máy đã duyệt đang mở sẽ hiện thông báo. **Lịch sử** ghi lại kèm địa chỉ.

Trang đăng nhập luôn mở ra internet, nên hãy đặt mật khẩu dài và không dùng lại ở nơi khác. Người lạ thử sai quá nhiều thì máy chủ tạm không nhận thiết bị mới từ ngoài trong một ngày. Khi đó, trên một máy đã duyệt mở **Thiết bị** > **Thêm thiết bị** > **Thiết bị mới báo máy chủ tạm không nhận?** và bấm nút ở đó. Máy đã duyệt không bị ảnh hưởng.

## 7. Mã qua email trước trang web (nên làm, từ bản 0.1.20)

Bật lên thì ai mở trang web từ internet cũng phải nhập mã mà Cloudflare gửi vào email của bạn, mỗi ngày một lần, rồi mới thấy trang đăng nhập. Thiết bị mới cũng vậy, kể cả app: chưa có mã thì không thử được mật khẩu.

App trên các máy đã duyệt vẫn chạy như cũ, không hỏi mã. Trong cùng mạng, mở bằng địa chỉ nội bộ thì cũng không hỏi.

**Chi phí:** gói Free của Zero Trust dùng được tới 50 người. Cloudflare vẫn bắt nhập thẻ khi mở gói này, và ghi rõ là không trừ tiền.

**Làm đúng thứ tự: Cloudflare trước, LRemote sau.**

**Làm khi đang ngồi ở mạng nhà, cạnh PC.** Từ bước A5 tới khi xong bước A6, app ở ngoài mạng không vào được máy chủ. Máy trong mạng nhà dùng địa chỉ nội bộ (dạng `https://192.168.1.10:8787`) không bị ảnh hưởng, nên có sai thì vẫn sửa được ngay tại đó.

**A. Trong Cloudflare**

1. Mở **Zero Trust**. Lần đầu thì đặt tên nhóm (team name) và chọn gói **Free**. Tên này xem lại được ở **Zero Trust** > **Settings**.
2. Vào **Integrations** > **Identity providers** > **Add new identity provider** > **One-time PIN**.
3. Vào **Access controls** > **Applications** > **Create new application** > **Self-hosted and private** > **Add public hostname**, chọn `remote.example.com`.
4. Ở **Access policies**, tạo một policy: Action là **Allow**, Include là **Emails**, điền đúng email của bạn.
5. Đặt **Session Duration** là **24 hours**, rồi bấm **Create**.
6. Mở lại ứng dụng đó bằng **Edit** > **Destinations** > **Public path overrides** > **Manage public paths**. Thêm hai mẫu `/api/*` và `/ws`, bấm **Apply** rồi **Save**.
7. Vẫn trong **Edit**, mở **Additional settings**, chép **Application Audience (AUD) Tag**.

Bước 6 là để app trên máy tính vẫn vào được. **Thiếu bước này hoặc gõ sai mẫu thì mọi app ở ngoài mạng mất kết nối**, kể cả máy đã duyệt. Sửa lại cho đúng, hoặc xoá ứng dụng trong Cloudflare, là app tự nối lại, không phải duyệt lại.

**B. Trên PC làm máy chủ**

1. LRemote > **Cài đặt** > **Cấu hình qua internet**. Tìm hai dòng dưới đây, **bỏ dấu `#` ở đầu dòng**, điền rồi lưu. Tệp tạo từ bản cũ không có sẵn hai dòng này thì thêm vào cuối:

```
ACCESS_TEAM=tên nhóm
ACCESS_AUD=chuỗi AUD vừa chép
```

2. Bấm **Áp dụng cấu hình**, hoặc thoát LRemote ở khay rồi mở lại.
3. Xem ở **Cài đặt** > **Máy chủ**: phải thấy **Mã qua email trước trang web: đang bật**, kèm đúng tên nhóm.

**Bước 3 là bước quan trọng nhất.** Nếu ở đó ghi **đang tắt** thì điện thoại vẫn bị Cloudflare hỏi mã, nhìn như đã xong, nhưng người lạ vẫn thử được mật khẩu qua đường dành cho app. Dòng nào trong tệp sai thì mục này ghi số dòng.

**C. Thử**

1. Trên điện thoại, mở trang web ở một thẻ riêng tư: Cloudflare hỏi email, gửi mã, nhập xong mới thấy trang đăng nhập.
2. Trên máy tính khác đã duyệt, app vẫn nối bình thường. Thử từ mạng khác, ví dụ phát 4G từ điện thoại, vì trong mạng nhà app có thể không đi qua Cloudflare.

Nhập đúng mã mà trang báo **máy chủ LRemote chưa công nhận** thì tên nhóm hoặc chuỗi AUD chưa khớp. App trên các máy đã duyệt không bị ảnh hưởng.

Vào bằng VPN như Tailscale thì máy chủ coi là từ ngoài, mà không có chỗ nhập mã, nên trình duyệt và thiết bị mới phải đi qua địa chỉ của Cloudflare.

Bỏ một email khỏi policy thì người đó vẫn mở được trang tới hết ngày, và vẫn cần mật khẩu.

Không thấy email thì xem thư rác, người gửi là `noreply@notify.cloudflare.com`. Nhập sai email thì Cloudflare vẫn báo đã gửi mã, nhưng không gửi.

**Hết một ngày:** phiên đang điều khiển không bị ngắt. Mở phiên mới hoặc tải lại trang thì nhập mã mới. Trình duyệt vẫn được duyệt, không phải so mã lại.

**Muốn bỏ:** xoá hai dòng `ACCESS_` trên PC và áp dụng cấu hình trước, rồi xoá ứng dụng trong Cloudflare. Không vào được bằng web thì vẫn vào PC được bằng app đã duyệt, hoặc trong cùng mạng.

## 8. Kiểm tra

- [ ] Điện thoại tắt Wi-Fi, dùng 4G, mở `https://remote.example.com`: thấy trang đăng nhập (hoặc trang hỏi mã, nếu đã làm mục 7), không có cảnh báo chứng chỉ.
- [ ] Đăng nhập, so mã, duyệt: điều khiển được PC. Dòng ở góc ghi "Internet, nối thẳng" hoặc "Internet, qua máy chủ".
- [ ] Khởi động lại PC, đợi vài phút: nối lại được mà không phải làm gì, nếu đã chọn tự đăng nhập.

## Tắt nhanh

Muốn ngắt khỏi internet ngay: trong Cloudflare, xoá route `remote` của đường hầm. Hoặc trên PC, mở **Services** của Windows và dừng **Cloudflared**, hoặc đóng cửa sổ PowerShell đang chạy đường hầm. Dùng trong cùng mạng không bị ảnh hưởng.

Mất điện thoại: mở LRemote trên máy khác, **Thiết bị** > nút **⋯** cạnh điện thoại đó > thu hồi. Phiên đang chạy cũng bị ngắt.

## Cloudflare thấy gì

Trang web, email, tên thiết bị, địa chỉ mạng, lúc nào máy nào nối với nhau, mã khôi phục gõ để duyệt một máy đang chờ và 6 số lúc bật xác thực hai bước đi qua Cloudflare, và về kỹ thuật họ đọc được. Mật khẩu thì không: từ bản 0.1.19 app và trang web chỉ chứng minh là biết mật khẩu chứ không gửi nó đi.

Riêng trang web được tải về qua Cloudflare. Ai vào được tài khoản Cloudflare của bạn thì sửa được trang đó, và trang bị sửa đọc được mật khẩu gõ vào. Hãy bật xác thực hai lớp cho tài khoản Cloudflare.

App cũ hơn vẫn gửi mật khẩu cho tới khi được cập nhật, nên cập nhật hết các máy rồi đổi mật khẩu một lần.

Hình màn hình, chuột, phím, clipboard và file được mã hoá giữa hai máy của bạn, kể cả khi đi qua TURN.
