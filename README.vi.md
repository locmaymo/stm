<div align="center">

<img src="apps/manager-panel/public/brand-mark.png" alt="SillyTavern Manager" width="104" height="104">

# SillyTavern Manager

**Một bảng điều khiển để cài đặt, chạy, chia sẻ, sao lưu và theo dõi [SillyTavern](https://github.com/SillyTavern/SillyTavern) — trên Windows, Android, macOS, Linux và Docker.**

[![Bản phát hành mới nhất](https://img.shields.io/github/v/release/locmaymo/stm?style=flat-square&label=release&color=2563eb)](https://github.com/locmaymo/stm/releases/latest)
[![npm](https://img.shields.io/npm/v/sillytavern-manager?style=flat-square&logo=npm&logoColor=white&color=cb3837)](https://www.npmjs.com/package/sillytavern-manager)
[![Verify](https://img.shields.io/github/actions/workflow/status/locmaymo/stm/verify.yml?branch=main&style=flat-square&label=verify)](https://github.com/locmaymo/stm/actions/workflows/verify.yml)
[![Lượt tải bản phát hành](https://img.shields.io/github/downloads/locmaymo/stm/total?style=flat-square&label=downloads&color=16a34a)](https://github.com/locmaymo/stm/releases)
[![Lượt tải npm](https://img.shields.io/npm/dm/sillytavern-manager?style=flat-square&label=npm%20downloads&color=16a34a)](https://www.npmjs.com/package/sillytavern-manager)
[![Node.js 22+](https://img.shields.io/badge/node-%E2%89%A5%2022-5FA04E?style=flat-square&logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![License AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-8b5cf6?style=flat-square)](LICENSE)

[Trang web](https://stm.locmaymo.top/vi/) ·
[Tài liệu](https://stm.locmaymo.top/vi/docs) ·
[Tải về](https://github.com/locmaymo/stm/releases/latest) ·
[npm](https://www.npmjs.com/package/sillytavern-manager) ·
[Bắt đầu nhanh](#bắt-đầu-nhanh) ·
[Ảnh màn hình](#ảnh-màn-hình) ·
[Cách hoạt động](#cách-hoạt-động) ·
[Sao lưu](#sao-lưu-và-khôi-phục) ·
[English](README.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/vi/overview-dark.webp">
  <img src=".github/screenshots/vi/overview-light.webp" alt="Trang tổng quan của SillyTavern Manager: SillyTavern đang chạy, truy cập từ xa, dữ liệu và sao lưu, tài nguyên hệ thống và log trực tiếp" width="900">
</picture>

</div>

---

## Manager làm được gì

SillyTavern Manager lo hết phần kỹ thuật của SillyTavern cho bạn — cài đặt, giữ cho nó chạy, cập nhật, sao lưu và mở nó trên các thiết bị khác — ngay trên một trang web. Không cửa sổ dòng lệnh, không phải chép những câu lệnh dài.

<p align="center">
<img src=".github/promo/promo-vi.webp" alt="Một vòng lặp 26 giây: ứng dụng Android được cài, chọn một phiên bản SillyTavern, chat mở thành bong bóng trên điện thoại, một bản sao lưu cũ được khôi phục, sao lưu cloud được bật, và cùng một đoạn chat mở trên điện thoại, laptop và máy tính bảng" width="420">
</p>

> **Mới ở bản 1.2** — sao lưu lên **Google Drive** chỉ với một lần đăng nhập, nhận **thông báo khi nhân vật trả lời**, chat bằng **bong bóng** trên Android, chuyển SillyTavern **từ Termux** sang, chọn **link cố định hay link nhanh**, và dán **proxy** cho các request của SillyTavern. Thiết lập giờ tự lưu.

### Không bao giờ mất chat nữa

Đăng nhập một lần, bằng **Google Drive** hoặc **Cloudflare**, và chat, nhân vật, thiết lập của bạn được chép lên **cloud của chính bạn** vài phút một lần, tự động. Máy hỏng, mất điện thoại hay lỡ tay xoá nhầm, chỉ cần đăng nhập lại trên bất kỳ thiết bị nào là mọi thứ quay về.

- Tự sao lưu vài phút một lần — chỉ gửi phần thay đổi
- Miễn phí: dung lượng sẵn có trong tài khoản Google của bạn (15 GB với tài khoản miễn phí, không cần thẻ), hoặc gói miễn phí của Cloudflare R2 (10 GB)
- Trên Google Drive, bản sao lưu nằm trong thư mục ẩn của ứng dụng, không lẫn vào tệp của bạn
- Đăng nhập một lần trên máy mới là lấy lại chat, phiên bản SillyTavern và thiết lập

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/vi/f-signin-dark.webp">
  <img src=".github/screenshots/vi/f-signin-light.webp" alt="Màn hình mời kết nối kho lưu trữ cloud của riêng bạn ở lần chạy đầu" width="360">
</picture>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/vi/f-cloud-dark.webp">
  <img src=".github/screenshots/vi/f-cloud-light.webp" alt="Thẻ sao lưu đám mây: sao lưu mỗi 5 phút, bản gần nhất, và các điểm khôi phục để lấy về" width="440">
</picture>
</p>

### Nhân vật trả lời là biết ngay

Gửi tin nhắn rồi cứ đặt điện thoại xuống. Khi câu trả lời xong, điện thoại báo cho bạn — kèm tên nhân vật và mấy chữ đầu — kể cả khi đã đóng SillyTavern. Trên Android, các đoạn chat còn nổi thành **bong bóng** trên mọi ứng dụng: chạm vào, trả lời, rồi làm tiếp việc đang dở.

- Thông báo trên Android, trên iPhone khi mở từ Màn hình chính, và trên máy tính
- Bong bóng chat trên Android 11 trở lên, mỗi nhân vật một bong bóng
- Tắt **Hiện nội dung tin nhắn** trên thiết bị người khác có thể nhìn thấy

<p align="center">
<img src=".github/promo/bubbles-vi.webp" alt="Một điện thoại Android: hai bong bóng chat hiện lên trên màn hình chính kèm thông báo, và mỗi bong bóng mở một đoạn chat SillyTavern riêng trong lúc câu trả lời đang được viết" width="360">
</p>

### SillyTavern trên mọi thiết bị của bạn

Bật một link là SillyTavern mở được trên điện thoại, máy tính bảng hay máy tính khác — ở nhà hay bất cứ đâu. Quét mã QR là mở ngay trên điện thoại. Mã PIN của riêng bạn giữ người khác ở ngoài.

- **Link cố định** không bao giờ đổi, hoặc **link ngẫu nhiên** nhanh nhất
- Quét mã QR thay vì gõ địa chỉ
- Khoá bằng mã PIN chỉ bạn biết; bản thân trình quản lý vẫn nằm sau mật khẩu riêng

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/vi/f-link-dark.webp">
  <img src=".github/screenshots/vi/f-link-light.webp" alt="Menu Mở SillyTavern với Mở kèm tiện ích và mã QR để mở SillyTavern trên điện thoại">
</picture>
</p>

### Phiên bản SillyTavern nào cũng chỉ một cú bấm

Chọn phiên bản bạn thích trong danh sách rồi bấm **Cài đặt**. Trình quản lý tải về từ GitHub chính thức của SillyTavern và cài sẵn cho bạn. Muốn thử bản mới hơn, hay quay về bản bạn ưng? Vẫn danh sách đó, vẫn nút đó — chat của bạn được chép ra chỗ an toàn trước.

- Bật, tắt SillyTavern bằng một nút
- Đổi phiên bản không cần cài lại gì
- Luôn là bản chính thức, lấy thẳng từ GitHub

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/vi/f-versions-dark.webp">
  <img src=".github/screenshots/vi/f-versions-light.webp" alt="Danh sách phiên bản đang mở trên trang tổng quan">
</picture>
</p>

### Có bản mới là biết ngay

Khi SillyTavern ra phiên bản mới, một thông báo hiện ngay trên trang tổng quan. Bấm **Cài bản này** là lên bản mới; **Để sau** thì nó ẩn đi tới bản kế tiếp.

- Báo ngay trên giao diện, không cần canh GitHub
- Một cú bấm để cập nhật, dữ liệu được chép ra chỗ an toàn trước

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/vi/f-update-dark.webp">
  <img src=".github/screenshots/vi/f-update-light.webp" alt="Thông báo trên trang tổng quan: đã có SillyTavern 1.19.0, kèm nút cài và để sau">
</picture>
</p>

### Khôi phục bản sao lưu bằng một nút

Chuyển từ SillyTavern cũ sang? Tải lên file ZIP bạn đã tải về từ nó, hoặc một bản sao lưu từ SillyTavern Manager khác. Không cần cài thêm app, không cần giải nén, không phải đi tìm đúng thư mục. Trình quản lý cho xem bên trong có gì, chép lại bản hiện tại, rồi đưa tất cả trở về.

- Dùng được file ZIP sao lưu của chính SillyTavern
- Trên Android, **Chuyển từ Termux** mang SillyTavern bạn từng chạy trong Termux sang, và để Termux y nguyên
- Xem bên trong có gì trước khi thay đổi
- Luôn chép một bản an toàn trước, nên lỡ tay vẫn hoàn tác được

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/vi/f-restore-dark.webp">
  <img src=".github/screenshots/vi/f-restore-light.webp" alt="Cửa sổ khôi phục một file ZIP tải lên: 1604 tệp, thay thế hoặc gộp" width="520">
</picture>
</p>

### SillyTavern, kèm hộp đồ nghề bên cạnh

**Mở kèm tiện ích** đặt một nút nhỏ ở mép SillyTavern. Sao lưu lên máy hay lên cloud mà không phải rời đoạn chat, xem nhật ký trực tiếp khi có gì lạ, tải lại SillyTavern hay phóng toàn màn hình — không cần cửa sổ dòng lệnh, trên điện thoại lẫn máy tính.

- Sao lưu ngay giữa lúc đang chat
- Nhật ký trực tiếp của SillyTavern và trình quản lý
- Dùng được cả qua link online

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/vi/f-tools-dark.webp">
  <img src=".github/screenshots/vi/f-tools-light.webp" alt="SillyTavern với menu tiện ích đang mở: sao lưu, nhật ký, tải lại" width="420">
</picture>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/vi/f-logs-dark.webp">
  <img src=".github/screenshots/vi/f-logs-light.webp" alt="SillyTavern với bảng nhật ký trực tiếp đang mở" width="420">
</picture>
</p>

### Máy ít dung lượng? Vẫn vừa

Trên điện thoại hay máy chủ nhỏ gần đầy, **Chế độ tiết kiệm** giữ bản sao lưu trên cloud thay vì trên máy. Khi bản sao lưu quá lớn để khôi phục, nó đề nghị bỏ bớt những thứ SillyTavern không cần — tệp tải về cũ của tiện ích, ảnh thu nhỏ, bản sao lưu riêng của SillyTavern — mà mọi chat, nhân vật và thiết lập vẫn quay về đủ.

- Tự bật khi máy thiếu chỗ
- Bỏ bớt tệp SillyTavern không cần
- Từ chối lần khôi phục không vừa, thay vì hỏng giữa chừng

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/vi/f-saver-dark.webp">
  <img src=".github/screenshots/vi/f-saver-light.webp" alt="Khôi phục ở chế độ tiết kiệm: 1,7 GB giảm còn 823 MB nhờ bỏ những thứ SillyTavern không cần" width="520">
</picture>
</p>

### Miễn phí trọn đời, dữ liệu là của bạn

- **Miễn phí trọn đời.** Không thuê bao, không dùng thử, không giới hạn — mã nguồn mở theo giấy phép AGPL-3.0.
- **SillyTavern chính chủ.** Luôn tải từ kho GitHub chính thức; tệp của nó không bao giờ bị sửa.
- **Chỉ bạn giữ dữ liệu.** Chat và nhân vật nằm trên thiết bị của bạn và trong tài khoản Cloudflare hay Google của chính bạn. Dự án không có máy chủ nào lưu chúng.
- **Khoá bằng mật khẩu của bạn.** Trình quản lý mở bằng mật khẩu của bạn, SillyTavern mở bằng mã PIN; đoán sai quá nhiều lần là cửa tự khoá.

Trình quản lý gửi một bản tóm tắt sử dụng nhỏ và ẩn danh, không bao giờ có chat, prompt, nhân vật hay khoá API của bạn. Xem [Telemetry](#telemetry) để biết từng trường.

### Còn nữa

| | |
| --- | --- |
| **Chạy và theo dõi** | Bật, tắt và mở SillyTavern ngay trong panel, cùng log trực tiếp của manager, SillyTavern, trình cài đặt, sao lưu và tunnel trong một dòng tin tìm kiếm được. |
| **Chia sẻ an toàn** | Bản thân SillyTavern chỉ nằm ở localhost. Thiết bị khác và Cloudflare Tunnel đi qua cổng truy cập của manager, cổng đó hỏi mật khẩu trước và không bao giờ chuyển tiếp bảng quản trị. |
| **Link dùng được lâu dài** | Đăng nhập Cloudflare là manager đặt `sillytavern.<bạn>.workers.dev` và `stm.<bạn>.workers.dev` đứng trước tunnel. Hostname của Quick Tunnel đổi sau mỗi lần khởi động lại; hai địa chỉ này thì không. |
| **Vào máy của mình từ xa** | Console có link riêng, nằm sau mật khẩu manager, để bạn quản trị máy từ nơi khác. Đó là một công tắc tách biệt với cái link bạn chia sẻ. |
| **Luôn thức** | **Giữ STM online** để trình tiết kiệm pin, hay một host tự tắt chương trình đang rảnh, không cho manager ngủ — kéo theo cả SillyTavern. |
| **Biết mình dùng bao nhiêu** | Số request, token, cache hit và độ trễ theo ngày, theo provider và theo model, đo từ chính lưu lượng của SillyTavern. |
| **Prompt dễ đọc** | Tìm trong các prompt của preset, đọc bản dịch cạnh bản gốc và sửa bằng tiếng Việt, ngay trên trang của SillyTavern. Chữ chỉ gửi tới Google dịch khi bạn bấm dịch. |
| **Tách dữ liệu** | Nhiều profile cho nhiều bộ dữ liệu SillyTavern, chuyển ngay trong panel, mỗi profile có bản sao lưu riêng. |
| **Ngôn ngữ của bạn** | Tiếng Việt và tiếng Anh, giao diện sáng và tối, máy tính và điện thoại. |
| **Thiết lập tự lưu** | Bật tắt một thiết lập SillyTavern là nó được ghi và áp dụng; đổi nhiều thứ liền nhau thì SillyTavern chỉ khởi động lại một lần. |
| **Proxy chỉ một lần dán** | **Proxy cho request** gửi các lượt gọi dịch vụ AI của SillyTavern qua proxy của bạn. Dán ở dạng bạn đang có — `ip:port`, `ip:port:user:pass`, `user:pass@ip:port` hay một link — và nó được đưa về đúng dạng. |
| **Mở bằng tài khoản của bạn** | Đăng nhập bằng tài khoản Cloudflare hay Google bạn dùng để sao lưu. Chỉ tài khoản của chủ máy vào được; tài khoản lạ bị từ chối trước khi bất cứ thứ gì của họ được giữ lại. |
| **Thư viện lớn** | Profile có rất nhiều nhân vật được tự bật tải khi cần, một lần, nên SillyTavern vẫn mở nhanh. |
| **Ổ lưu trữ mạng** | Khi thư mục dữ liệu nằm trên ổ mạng, SillyTavern và các profile chạy từ ổ đĩa của máy rồi ghi ngược lại, nên ổ mạng chậm không làm SillyTavern chậm. |

## Bắt đầu nhanh

| Nền tảng | Bắt đầu tại đây |
| --- | --- |
| **Windows** | [Tải bộ cài đặt](#windows) — không phải cài gì thêm |
| **Android** | [Cài ứng dụng](https://stm.locmaymo.top/vi/docs#android) từ tệp APK, hoặc [copy các lệnh Termux](#android-termux) |
| **macOS** | [Cài từ source](#macos) |
| **Linux / VPS** | [Chạy launcher Unix](#linux-và-vps) |
| **Docker / cloud** | [Build và chạy image](#docker-và-nền-tảng-cloud) |
| **npm** | [Dùng package](#npm) |

Dù chọn cách nào, lần mở đầu tiên manager sẽ yêu cầu bạn tạo một mật khẩu quản trị. Sau đó chọn phiên bản SillyTavern và bấm **Cài đặt**.

<details id="windows">
<summary><b>Windows — tải và cài đặt</b></summary>

<br>

1. Mở [bản phát hành GitHub mới nhất](https://github.com/locmaymo/stm/releases/latest).
2. Tải `SillyTavernManager-windows-x64-vX.Y.Z-setup.exe` cùng file checksum `.sha256`.
3. Chạy bộ cài đặt. Nếu Windows SmartScreen cảnh báo ứng dụng lạ, bấm **More info** rồi bấm **Run anyway**.
4. Mở **SillyTavern Manager** từ Start Menu hoặc lối tắt ngoài Desktop.

Ứng dụng máy tính sẽ mở thẳng vào giao diện quản lý trong cửa sổ riêng của nó. Đóng cửa sổ sẽ thu ứng dụng xuống khay hệ thống (system tray) để SillyTavern và các link vẫn chạy nền, đồng thời thông báo trên màn hình sẽ báo cho bạn (kèm ảnh đại diện tròn của nhân vật) khi nhân vật trả lời xong. Bấm chuột phải vào biểu tượng ở khay hệ thống để mở lại trình quản lý, mở SillyTavern, mở thư mục dữ liệu, hoặc bấm **Dừng & Thoát** — SillyTavern và Cloudflare tunnel sẽ tắt sạch cùng ứng dụng, nên không còn cổng nào bị chiếm và không phải đi tìm tiến trình trong Task Manager.

Nếu mở bản thứ hai trong khi một bản đang chạy, cửa sổ đang chạy sẽ được đưa lên trước.

Bộ cài đặt đã gồm Node.js, npm, Git, `cloudflared`, server manager, giao diện và dependency production. Bạn không cần cài gì bằng terminal hay quyền quản trị viên. Thư mục ứng dụng (`%LOCALAPPDATA%\Programs\SillyTavernManager`) và thư mục dữ liệu tách riêng, nên cập nhật hay cài lại không bao giờ đụng tới dữ liệu:

```text
%LOCALAPPDATA%\SillyTavernManager
```

</details>

<details id="android-termux">
<summary><b>Android — Termux, copy và paste</b></summary>

<br>

Cài [Termux từ F-Droid](https://f-droid.org/packages/com.termux/) hoặc nguồn đáng tin cậy khác. Không dùng bản Termux cũ trên Play Store.

**1. Cài đặt (một lần).** Mở Termux, dán các lệnh sau rồi bấm Enter. Hai lệnh đầu cập nhật chính Termux, mất một hai phút.

```bash
pkg update -y
pkg upgrade -y
pkg install -y git nodejs-lts
git clone https://github.com/locmaymo/stm.git
cd stm
npm ci
```

Lần đầu cập nhật, Termux sẽ dừng vài lần để hỏi về một tệp cấu hình (`sources.list`, `bash.bashrc`, `profile`, `openssl.cnf`), với dòng kết thúc bằng `(Y/I/N/O/D/Z) [default=N] ?`. **Cứ bấm Enter mỗi lần được hỏi.** Như vậy là chọn mặc định **N**, giữ nguyên tệp bạn đang có: đây là lựa chọn an toàn, không mất gì cả, và quá trình cập nhật chạy tiếp. Cứ bấm Enter cho tới khi các lệnh chạy xong.

<p align="center"><img src=".github/screenshots/termux/pkg-prompt.webp" width="360" alt="Termux hỏi về bash.bashrc và profile trong lần cập nhật đầu, mỗi câu kết thúc bằng (Y/I/N/O/D/Z) [default=N] ?"></p>

**2. Bật.** Mỗi lần muốn dùng SillyTavern, mở Termux và chạy:

```bash
cd stm
npm start
```

Termux luôn mở ở thư mục chính, cũng là nơi `stm` đã được tải về, nên `cd stm` sẽ tìm thấy nó. Khi khung có các địa chỉ hiện ra, mở `http://127.0.0.1:7860` trong trình duyệt của điện thoại; địa chỉ Wi‑Fi dành cho các thiết bị khác trong cùng mạng. Cứ để Termux mở trong lúc dùng SillyTavern, bấm **Ctrl+C** để dừng. Khi cần dùng iPhone hoặc mạng khác để truy cập, bạn có thể tạo public tunnel trong manager.

<p align="center"><img src=".github/screenshots/termux/start.webp" width="360" alt="Termux sau lệnh npm start: khung ST Manager với địa chỉ trên điện thoại này và trên Wi-Fi này"></p>

**3. Cập nhật.** Dừng manager bằng **Ctrl+C**, rồi chạy:

```bash
cd stm
git pull
npm ci
npm start
```

Dữ liệu Termux nằm ngoài repository tại `$PREFIX/var/sillytavern-manager`, nên vẫn còn sau `git pull` và sau khi cập nhật ứng dụng.

Cloudflared là tùy chọn; truy cập local vẫn hoạt động khi tunnel chưa cài hoặc đang offline. Bật tunnel trên Termux không cần cài gì bằng tay: Android chỉ chạy tệp thực thi độc lập vị trí còn bản của Cloudflare thì không, nên trình quản lý xin bản cloudflared của Termux, nếu không được thì chạy bản của Cloudflare qua `proot`, và tự cài thứ mà nó cần.

</details>

<details id="macos">
<summary><b>macOS — cài từ source</b></summary>

<br>

macOS dùng chung launcher Node.js với Linux. Cài Homebrew và Node.js 22 trở lên, sau đó copy các lệnh này vào Terminal:

```bash
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
brew install git node
git clone https://github.com/locmaymo/stm.git
cd stm
npm ci
node deploy/linux/launcher.mjs
```

Mở `http://127.0.0.1:7860`. SillyTavern vẫn ở `http://127.0.0.1:8002`. Dừng bằng <kbd>Ctrl</kbd>+<kbd>C</kbd>, lần sau chạy lại bằng:

```bash
cd "$HOME/stm"
node deploy/linux/launcher.mjs
```

Dữ liệu được lưu tại `~/.local/share/sillytavern-manager`.

</details>

<details id="linux-và-vps">
<summary><b>Linux và VPS</b></summary>

<br>

Cài Node.js 22 trở lên rồi chạy:

```bash
git clone https://github.com/locmaymo/stm.git
cd stm
npm ci
node deploy/linux/launcher.mjs
```

Dữ liệu được lưu tại `$XDG_DATA_HOME/sillytavern-manager`, hoặc `~/.local/share/sillytavern-manager` nếu biến đó chưa đặt.

Hãy đặt cổng `7860` sau firewall hoặc access control của VPS. Mở SillyTavern qua tunnel hoặc cổng truy cập thay vì public bảng quản trị.

</details>

<details id="docker-và-nền-tảng-cloud">
<summary><b>Docker và nền tảng cloud</b></summary>

<br>

Clone repository rồi build image:

```bash
git clone https://github.com/locmaymo/stm.git
cd stm
docker build -f deploy/docker/Dockerfile -t sillytavern-manager .
```

Chạy với volume persistent:

```bash
docker run --rm \
  -p 7860:7860 \
  -v sillytavern-manager-data:/data \
  -e STM_ADMIN_PASSWORD='chon-mat-khau-dai' \
  sillytavern-manager
```

Mở manager tại `http://127.0.0.1:7860`. SillyTavern vẫn chạy ở cổng nội bộ `8002`; tunnel chỉ trỏ tới cổng đó.

Trên nền tảng cloud có container, mở cổng `7860`, đặt `STM_ADMIN_PASSWORD` bằng phần secret của nền tảng và mount lưu trữ persistent tại `/data`. Không đưa mật khẩu vào Dockerfile hoặc Git.

Hạ tầng cloud thường tự quyết ba thứ thay bạn, và trình quản lý giờ đáp ứng cả ba mà không cần cấu hình.

**Cổng.** Nền tảng chỉ định tuyến một cổng ra ngoài sẽ báo cổng đó qua biến `PORT`; trình quản lý lắng nghe ở đó, nên một repo vừa import vào là chạy được ngay từ lần đầu. Còn cổng mà trình quản lý chỉ *ưu tiên* — `7860` của chính nó, `8001` của cổng truy cập, `8002` của SillyTavern — nếu đã bị thứ khác trên máy chiếm thì nó tự nhường sang cổng trống kế tiếp và ghi lại số cổng mới. Muốn cố định thì đặt `STM_PORT` hoặc `STM_ACCESS_PORT`; cổng đã cố định sẽ được bind hoặc báo lỗi hẳn chứ không tự dời.

**Mạng.** Ở nơi UDP bị chặn đi ra, cloudflared không tới được biên của Cloudflare qua QUIC, và đường hầm cứ đứng ở *Registering tunnel* cho tới khi link báo lỗi 1033. Trình quản lý nhận ra điều đó — qua dòng lỗi, hoặc qua sự im lặng — rồi quay lại bằng HTTP/2 và ghi nhớ, nên chỉ phải chờ một lần chứ không phải mỗi lần khởi động. Đặt `STM_TUNNEL_PROTOCOL=http2` để bỏ qua bước dò.

**Ổ đĩa.** Một số nền tảng cấp cho container một hệ thống tệp sinh ra cùng máy và bị xóa cùng máy, và tắt máy sau một thời gian không dùng. Trình quản lý kiểm tra thư mục dữ liệu thực sự nằm trên loại ổ nào, rồi báo trong log và trên trang dữ liệu: máy này không giữ dữ liệu của bạn, hãy kết nối Google Drive (hoặc Cloudflare R2).

Cảnh báo cuối đó có lối thoát. Hãy đặt bốn giá trị `STM_R2_*` vào `.env` hoặc vào phần biến môi trường của nền tảng, để chúng quay lại cùng bản checkout chứ không mất theo ổ đĩa bị xóa. Khi đó, lúc khởi động trình quản lý sẽ nhận ra hồ sơ đang trống còn bucket thì không, và mang bản khôi phục mới nhất về trước khi SillyTavern chạy. Hồ sơ đã có dữ liệu thì không bao giờ bị ghi đè.

</details>

<details id="npm">
<summary><b>npm (người dùng kỹ thuật)</b></summary>

<br>

Manager đã có trên npm với tên [`sillytavern-manager`](https://www.npmjs.com/package/sillytavern-manager). Máy có Node.js 22 trở lên:

```bash
npx sillytavern-manager
```

Hoặc cài global:

```bash
npm install --global sillytavern-manager
sillytavern-manager
```

Người dùng Windows nên chọn ZIP portable vì ZIP đã có sẵn Node.js. Package và launcher source dùng cùng cổng và cùng quy tắc thư mục dữ liệu.

</details>

### Thiết lập lần đầu

1. Mở manager ở cổng `7860` và tạo mật khẩu quản trị — hoặc bấm **Tiếp tục với Google Drive** (khuyên dùng) hay **Tiếp tục với Cloudflare**: thiết lập manager và kết nối sao lưu trong một bước, và về sau chính tài khoản đó mở được manager. Manager mở bằng tài khoản sẽ hỏi đặt mật khẩu ngay sau đó, để tài khoản không bao giờ là lối vào duy nhất.
2. Chọn phiên bản SillyTavern; mặc định là `latest`.
3. Bấm **Cài đặt** và chờ **Ready**. Ready nghĩa là SillyTavern đã trả lời ở cổng `8002`.
4. Mở link local, hoặc đặt mã PIN SillyTavern rồi bật truy cập mạng nội bộ hay public tunnel.

Mật khẩu manager và mã PIN SillyTavern là hai thứ khác nhau. Mã PIN được hỏi ở trang đăng nhập do chính manager phục vụ, nên nó hoạt động giống nhau trên mọi phiên bản SillyTavern, cũ hay mới; đổi mã PIN sẽ đăng xuất mọi thiết bị đang ở trong.

Cho tới khi mọi thứ xong xuôi, mục **Việc cần làm** ở trang Tổng quan liệt kê sáu bước nên làm — cài SillyTavern, kết nối Google Drive (hoặc R2) để sao lưu, đặt mật khẩu STM và mã PIN SillyTavern, kết nối Cloudflare để có link cố định và mở link SillyTavern — và tự đánh dấu từng bước khi nó xong. Bước đã xong thì giữ nguyên dấu tích, và danh sách tự thu gọn khi đủ cả sáu.

### Dùng SillyTavern ngay trong panel

**Dùng ngay tại đây**, trên khung xem trước ở trang Tổng quan, mở SillyTavern ngay bên trong trang của manager. Nó đã đăng nhập sẵn — mật khẩu manager bạn vừa nhập mạnh hơn nên không hỏi mã PIN nữa — và thanh phía trên cho phép **Thu nhỏ** về console mà vẫn giữ SillyTavern đang mở, **Toàn màn hình**, **sao lưu** trên máy hoặc lên cloud, **xem logs**, tải lại hoặc chuyển sang tab mới. **Đóng** thì gỡ nó ra và trả lại bộ nhớ.

Mũi tên cạnh **Mở SillyTavern** có **Mở kèm tiện ích**: một tab mới có cùng thanh cửa sổ và nút tiện ích nổi. Từ thiết bị khác, nơi không thể nhúng trang vào console, các nút đó mở SillyTavern trong tab mới ở địa chỉ tốt nhất.

## Ảnh màn hình

Mọi ảnh bên dưới được chụp với dữ liệu mẫu và tự đổi theo giao diện sáng hay tối của máy bạn.

<table>
<tr>
<td width="50%" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/vi/data-dark.webp">
  <img src=".github/screenshots/vi/data-light.webp" alt="Trang Dữ liệu với profile, sao lưu local và Cloudflare R2">
</picture>
</td>
<td width="50%" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/vi/metrics-dark.webp">
  <img src=".github/screenshots/vi/metrics-light.webp" alt="Trang Số liệu với request, token, cache hit và độ trễ">
</picture>
</td>
</tr>
<tr>
<td><b>Dữ liệu</b> — profile, sao lưu theo lịch và thủ công, Cloudflare R2 trong cùng một trang.</td>
<td><b>Số liệu</b> — request, token, cache hit và độ trễ theo ngày, theo provider và model.</td>
</tr>
<tr>
<td valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/vi/settings-dark.webp">
  <img src=".github/screenshots/vi/settings-light.webp" alt="Trang Thiết lập với bảo mật và cấu hình SillyTavern">
</picture>
</td>
<td valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/vi/sign-in-dark.webp">
  <img src=".github/screenshots/vi/sign-in-light.webp" alt="Màn hình đăng nhập của manager">
</picture>
</td>
</tr>
<tr>
<td><b>Thiết lập</b> — mật khẩu, và <code>config.yaml</code> của SillyTavern dưới dạng công tắc.</td>
<td><b>Đăng nhập</b> — một mật khẩu mở manager, và chỉ mở manager.</td>
</tr>
</table>

<table>
<tr>
<td width="25%" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/vi/overview-mobile-dark.webp">
  <img src=".github/screenshots/vi/overview-mobile-light.webp" alt="Trang tổng quan trên điện thoại">
</picture>
</td>
<td width="25%" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/vi/data-mobile-dark.webp">
  <img src=".github/screenshots/vi/data-mobile-light.webp" alt="Trang Dữ liệu trên điện thoại">
</picture>
</td>
<td width="25%" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/vi/metrics-mobile-dark.webp">
  <img src=".github/screenshots/vi/metrics-mobile-light.webp" alt="Trang Số liệu trên điện thoại">
</picture>
</td>
<td width="25%" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/vi/settings-mobile-dark.webp">
  <img src=".github/screenshots/vi/settings-mobile-light.webp" alt="Trang Thiết lập trên điện thoại">
</picture>
</td>
</tr>
<tr>
<td colspan="4" align="center"><b>Trên điện thoại</b> — vẫn panel đó, thanh điều hướng chuyển xuống dưới.</td>
</tr>
</table>

## Cách hoạt động

Ba cổng, và chỉ một cổng được chia sẻ ra ngoài:

```mermaid
flowchart LR
  subgraph machine["Máy của bạn"]
    M["Bảng quản trị<br/>:7860"]
    G["Cổng truy cập<br/>:8001"]
    S["SillyTavern<br/>:8002 · chỉ localhost"]
    M --> S
    G --> S
  end
  subgraph cf["Cloudflare, khi bạn đã đăng nhập"]
    WS["sillytavern.&lt;bạn&gt;.workers.dev"]
    WM["stm.&lt;bạn&gt;.workers.dev"]
  end
  A["Bạn, trên máy này"] --> M
  B["Điện thoại hoặc laptop<br/>cùng Wi-Fi"] -- mật khẩu --> G
  C["Người bạn gửi link"] --> WS
  D["Bạn, từ bất cứ đâu"] -- mật khẩu manager --> WM
  WS -- tunnel · mật khẩu --> G
  WM -- tunnel --> M
```

| Cổng | Cái gì đang lắng nghe | Ai vào được |
| --- | --- | --- |
| `7860` | Bảng quản trị manager | Máy này, và chính bạn từ xa khi đã bật link riêng của nó |
| `8002` | SillyTavern | Chỉ máy này |
| `8001` | Cổng truy cập | Mạng nội bộ hoặc Cloudflare Tunnel, sau khi nhập mật khẩu |

Hai công tắc tách riêng, vì hai cái link dành cho hai nhóm người khác nhau. **Cloudflare tunnel** ở trang tổng quan mở cổng truy cập — nó hỏi mật khẩu SillyTavern và không bao giờ chuyển tiếp bảng quản trị; đây là link bạn gửi cho người muốn chat cùng. **Mở trình quản lý này ra internet**, trong **Cài đặt**, mở chính console phía sau mật khẩu manager; nó để bạn quản trị máy của mình từ máy khác, không phải để chia sẻ.

### Địa chỉ không đổi

Cloudflare Quick Tunnel nhận một hostname ngẫu nhiên, và mỗi lần khởi động lại là một cái khác — nên cái link lưu hôm qua hôm nay đã là một cái tên chết, và điện thoại đã bookmark nó nhận `DNS_PROBE_FINISHED_NXDOMAIN` chứ không phải một trang báo hãy thử lại sau.

Đăng nhập Cloudflare (đúng cái đăng nhập dùng để sao lưu) và manager đặt hai Worker nhỏ lên subdomain `workers.dev` của chính tài khoản bạn: `sillytavern.<bạn>.workers.dev` đứng trước SillyTavern và `stm.<bạn>.workers.dev` đứng trước console. Chúng chuyển tiếp tới tunnel đang chạy và được deploy lại ngay khi tunnel đổi, nên địa chỉ bạn ghi lại, bookmark hay gửi đi là của bạn mãi mãi. Lúc máy tắt, chúng trả về một trang ngắn báo đúng như vậy.

Manager không deploy đè lên Worker trùng tên mà nó không tạo ra, nên tài khoản đã có sẵn một cái thì vẫn giữ nguyên — bảng điều khiển sẽ báo thay vì ghi đè. Ngắt kết nối Cloudflare sẽ xoá cả hai.

Vì vậy khi đã đăng nhập, mỗi link có hai địa chỉ, và hộp thoại link chọn **Link mặc định** — link hiện trên thẻ, sau nút **Mở** và trong mã QR:

- **Link cố định** — đi qua Worker. Nó không bao giờ đổi, nên là link để lưu bookmark, thêm vào Màn hình chính iPhone và nhận thông báo. Mỗi request phải đi thêm một chặng, nên chậm hơn một chút.
- **Link ngẫu nhiên** — đi thẳng tới cloudflared. Nó nhanh nhất, và đổi sau mỗi lần khởi động.

Link của SillyTavern mặc định là link ngẫu nhiên, để chat mượt nhất, còn link của console mặc định là link cố định. Dù chọn cái nào, Worker vẫn đi theo tunnel nên địa chỉ đã chia sẻ vẫn chạy. Địa chỉ của tunnel mới chỉ được đưa ra khi nó đã trả lời, và trong lúc Worker đang được trỏ sang, link cố định báo là đang tới thay vì đưa ra một địa chỉ sẽ lỗi.

Tài khoản Cloudflare miễn phí trả lời 100.000 lượt Worker mỗi ngày, đặt lại vào nửa đêm UTC (7 giờ sáng giờ Việt Nam), và hai địa chỉ trên dùng chung hạn mức đó với Worker mang bản sao lưu của bạn. Hết hạn mức sẽ làm cả ba cùng ngừng, nên manager theo dõi con số này và buông dần theo thứ tự trước khi điều đó xảy ra: đầu tiên bảng điều khiển lặng lẽ hỏi thưa hơn, sau đó giữ lại địa chỉ cố định của chính bảng điều khiển, cuối cùng mới đến của SillyTavern. Mỗi lần như vậy địa chỉ tunnel được đưa ra thay thế, và mọi thứ trở lại bình thường khi hạn mức được đặt lại. Việc này được ghi vào log, và bạn không phải bấm gì cả.

Dùng cá nhân bình thường thì không bao giờ chạm tới — một tab bảng điều khiển mở cả ngày, cộng SillyTavern đang dùng và sao lưu đang chạy, tốn khoảng một phần mười hạn mức. Cái có thể chạm tới là chia sẻ link SillyTavern cho nhiều người: mỗi lần tải trang tốn khoảng 320 lượt, nên trần rơi vào khoảng 300 lượt tải trang mỗi ngày. Cũng lưu ý: địa chỉ ai đó đã lưu sẵn vẫn đi qua Worker — việc giữ lại một địa chỉ chỉ bảo vệ những link được đưa ra từ lúc đó trở đi, chứ không phải cái đã nằm trong trình duyệt người khác.

Dữ liệu của bạn nằm ở đâu:

| Nền tảng | Thư mục dữ liệu |
| --- | --- |
| Windows | `%LOCALAPPDATA%\SillyTavernManager` |
| macOS và Linux | `$XDG_DATA_HOME/sillytavern-manager`, nếu không thì `~/.local/share/sillytavern-manager` |
| Termux | `$PREFIX/var/sillytavern-manager` |
| Docker | `/data` (nhớ mount) |

Thư mục này chứa profile, backup, log, metrics và telemetry outbox. Nó không nằm trong thư mục ứng dụng, nên cập nhật ứng dụng không bao giờ đụng tới nó.

### Giữ cho máy luôn thức

Một chương trình không ai hỏi tới trong một lúc có thể bị cho ngủ — bởi trình tiết kiệm pin của laptop, chế độ quản lý năng lượng của điện thoại, hay một host tự dừng container đang rảnh — và SillyTavern tắt theo. **Thiết lập → Trong lúc trình quản lý đang mở → Giữ STM online**, bật sẵn, cho manager tự gọi tới địa chỉ của chính nó theo chu kỳ để không bao giờ rảnh: 15 phút một lần, hoặc 5, 10, 30, 60 phút nếu máy ngủ sớm hơn hay muộn hơn thế.

Địa chỉ được giữ là cái bạn đặt trong `STM_PUBLIC_ORIGIN`, nếu không có thì là địa chỉ trình duyệt của bạn mở console gần nhất, nếu không nữa thì là `127.0.0.1` của chính máy — không bao giờ là tunnel hay Worker, nên không tốn chút hạn mức Cloudflare nào. Thẻ cho biết nó đang giữ địa chỉ nào và lần gần nhất nó trả lời là khi nào. Lựa chọn này đi theo các thiết lập khác của manager lên bucket.

## Sao lưu và khôi phục

Backup local luôn hoạt động. Archive là ZIP streaming tương thích với export của SillyTavern. Mặc định loại `secrets.json`, thumbnail, vector, backup sinh tự động, `.git`, `node_modules` và metadata hệ điều hành. Đưa secrets vào backup là thao tác explicit kèm cảnh báo.

Restore cho xem trước trước khi ghi. Replace là chế độ mặc định, merge là tùy chọn. Manager tạo safety snapshot trước khi replace hoặc chuyển profile.

Ở trang **Dữ liệu**, **Tự động sao lưu trên bộ nhớ máy** tạo một archive mỗi 30 phút, mỗi giờ, mỗi 6 giờ hoặc mỗi ngày khi dữ liệu có thay đổi, và giữ bản mới nhất (`STM_LOCAL_BACKUPS` để giữ nhiều hơn). **Tạo điểm khôi phục** là chủ động tạo một bản, kèm ghi chú của bạn — "trước khi cập nhật tiện ích" — và manager không bao giờ tự xoá điểm khôi phục, file đã tải lên hay điểm khôi phục lấy về từ R2. Bản an toàn tạo trước khi khôi phục hoặc chuyển profile được giữ làm nút hoàn tác cho lần thay đổi gần nhất. Mỗi archive mang theo loại của nó, và danh sách tìm kiếm, lọc được theo loại. **Tải lên dữ liệu ZIP** để khôi phục một bản export từ nơi khác.

Trước khi replace, phần xem trước cho biết cái gì sẽ mất: các file trong profile mà archive không có.

### Chế độ tiết kiệm

Với một máy ít chỗ chứa file — một container giữ mọi thứ trong bộ nhớ, một chiếc điện thoại gần đầy — chính các archive trên máy là thứ làm cạn chỗ. Trước đây, khôi phục một profile 2 GB từng chiếm tới ba lần dung lượng đó: file ZIP tải lên, một bản an toàn của profile sắp bị thay, và bản thân các file.

Khi bật **Chế độ tiết kiệm**, trên máy không giữ archive nào và profile chỉ nằm trên đĩa một lần. Bản sao lưu trên cloud của bạn — Google Drive hay một bucket R2 — giữ các điểm khôi phục thay cho máy, và đóng vai bản an toàn: trước khi một lần khôi phục thay thế bất cứ thứ gì, dữ liệu hiện tại được gửi lên cloud trước. File ZIP tải lên và điểm khôi phục lấy từ cloud được ghi thẳng vào profile khi dữ liệu tới, trong lúc SillyTavern dừng. Manager kiểm tra lần khôi phục có vừa chỗ không trước khi bắt đầu, đề nghị bỏ bớt những thứ SillyTavern không cần — lịch sử git và `node_modules` của tiện ích, bản sao lưu riêng của SillyTavern, ảnh thumbnail — khi thiếu chỗ, và từ chối nếu vẫn không vừa thay vì hỏng giữa chừng.

Nó tự bật khi thư mục dữ liệu nằm trong bộ nhớ, hoặc khi ổ đĩa còn dưới 5 GiB lúc manager khởi động, và nói rõ là vì lý do nào. Ngoài ra đây là một công tắc trong **Thiết lập → Khi mở trình quản lý**, hoặc đặt `STM_SAVER=1` / `STM_SAVER=0` để chốt hẳn. Hãy kết nối sao lưu cloud trước khi dựa vào chế độ này: bật chế độ tiết kiệm mà không có nơi sao lưu thì ngoài chính profile ra không còn gì giữ dữ liệu của bạn.

### Google Drive

Trên trang **Dữ liệu**, chọn **Google Drive** rồi bấm **Kết nối Google Drive**. Đăng nhập tài khoản Google và cho phép truy cập, manager sẽ giữ các điểm khôi phục trong một **thư mục ẩn của ứng dụng trong chính Drive của bạn**. Không cần thẻ, không cần khoá, không phải tạo gì trước.

- **Chỉ một quyền hẹp.** Manager chỉ xin thư mục ứng dụng của riêng nó (`drive.appdata`). Nó không thấy được gì khác trong Drive, và bản sao lưu không hiện lẫn trong tệp của bạn, nên không thể bị lỡ tay di chuyển hay xoá ở đó.
- **Nhanh.** Các tệp nhỏ được đóng gói gửi chung, mười sáu luồng cùng lúc; lần sao lưu đầu của một profile bình thường mất vài phút, sau đó chỉ gửi phần thay đổi.
- **Máy mới** kết nối cùng tài khoản Google sẽ thấy cùng thư mục đó, và khôi phục được các điểm khôi phục trong đó. Mỗi tài khoản chỉ sao lưu từ một máy tại một thời điểm; kết nối trên máy thứ hai thì máy đó thành máy sao lưu.
- **Ngắt kết nối** thu hồi phiên đăng nhập — trừ khi một máy khác vẫn đang sao lưu vào cùng Drive, vì Google thu hồi quyền trên mọi máy cùng lúc. Tick **Xóa luôn các bản sao lưu trên Google Drive** để dọn sạch thư mục khi ngắt, hoặc về sau trong Drive: **Cài đặt → Quản lý ứng dụng → SillyTavern Manager → Tùy chọn → Xóa dữ liệu ẩn của ứng dụng**.

Chỉ refresh token được lưu, trong một tệp chỉ người dùng của bạn đọc được. Google đòi client secret của ứng dụng mỗi lần đăng nhập và làm mới, mà một chương trình công khai thì không thể mang theo nó, nên hai yêu cầu đó đi qua một dịch vụ token nhỏ trên trang của dự án để thêm vào ([`deploy/oauth-relay`](deploy/oauth-relay)); dịch vụ không giữ gì và không ghi token nào. Bản sao lưu đi thẳng từ máy bạn tới Google. Dung lượng là của tài khoản Google, dùng chung với Gmail và Google Photos.

### Cloudflare R2

Ở trang **Data**, **Nơi lưu bản sao lưu** là câu hỏi duy nhất, và **Kết nối Cloudflare** là bước duy nhất để trả lời. Đăng nhập Cloudflare, chọn tài khoản, cho phép các quyền, manager sẽ tìm hoặc tạo bucket tên `sillytavern-manager-backup` trong tài khoản đó và bắt đầu sao lưu. Không cần tạo hay dán khoá nào.

Nếu tài khoản chưa từng bật R2, Cloudflare sẽ từ chối tạo bucket dù bạn đã cấp đủ quyền, và panel nói rõ điều đó kèm đường dẫn tới trang bật R2. R2 phải được bật một lần trong bảng điều khiển Cloudflare và Cloudflare có hỏi thẻ thanh toán trước khi bật; 10 GB đầu vẫn miễn phí và không bị tính tiền cho tới khi vượt gói miễn phí.

- **Cho phép Workers** (tuỳ chọn, nên bật). Manager deploy một Worker nhỏ, cũng tên `sillytavern-manager-backup`, để chuyển dữ liệu sao lưu vào bucket. Cách này nhanh và không tốn giới hạn gọi API Cloudflare của bạn. Nếu không cho phép, sao lưu đi qua API của Cloudflare, chậm hơn, và lần sao lưu đầu có thể mất nhiều thời gian.
- **Cho phép Account Analytics** (tuỳ chọn). Panel sẽ hiện dung lượng và số lệnh Class A/B theo số liệu của Cloudflare, cho bucket sao lưu và cho cả tài khoản so với gói miễn phí. Đây là số liệu sử dụng, không phải hoá đơn.
- **Máy mới** kết nối cùng tài khoản sẽ thấy lại đúng bucket đó; các điểm khôi phục có sẵn trong bucket có thể lấy về và khôi phục.
- **Ngắt kết nối** xoá khoá Worker của bản cài này và thu hồi quyền đăng nhập. Bucket và các điểm khôi phục vẫn nằm trong tài khoản của bạn. Bạn cũng có thể thu hồi quyền bất cứ lúc nào trong mục **Manage OAuth authorizations** ở hồ sơ Cloudflare.
- **Kiểm tra** đọc bucket một lần rồi cho biết trong đó có gì — bao nhiêu đối tượng, nặng bao nhiêu, bao nhiêu điểm khôi phục — đồng thời cập nhật lại các số liệu panel đang giữ. Đây là nút duy nhất cho câu hỏi "cái này có chạy không": không còn nút nào khác để thử.

Danh sách điểm khôi phục là tất cả những gì bucket đang giữ, không chỉ của máy này. Mỗi hồ sơ mang một mã do chính máy tạo ra nó đặt, nên một máy vừa dựng hôm nay có mã mà bucket chưa từng thấy; chỉ liệt kê của riêng nó thì bảng sẽ trống trơn trong khi bucket đang giữ cả năm dữ liệu. Điểm do máy khác ghi được đánh dấu, và lấy về vẫn theo đúng cách đó.

Chỉ refresh token của Cloudflare được lưu, trong một file riêng mà chỉ user của bạn đọc được. Khoá Worker chỉ nằm trong bộ nhớ, đổi mỗi ngày, và mỗi bản cài có khoá riêng.

**Dùng khoá S3.** Nếu không muốn đăng nhập, mở **Nơi lưu bản sao lưu**, chọn **Key R2 hoặc S3** và nhập endpoint, bucket, cặp khoá lấy từ trang R2 trong bảng điều khiển Cloudflare, hoặc đặt trong `.env` (xem [`.env.example`](.env.example)). Mọi storage tương thích S3 đều dùng được theo cách này. Cả hai cách kết nối tới bucket đều nằm trong cùng một form đó; bấm lưu chính là chọn cách nào sẽ mang bản sao lưu đi.

### Dựng lại cả máy

Bản sao lưu trên cloud giữ nhiều hơn các đoạn chat. Mỗi khi thay đổi, manager ghi các thiết lập của chính nó cạnh dữ liệu: mật khẩu manager và mã PIN SillyTavern (dưới dạng hash nó đang lưu, không bao giờ là chữ thường), các cổng, các link và việc Quick Tunnel của chúng có đang bật hay không, **Giữ STM online**, lịch sao lưu và giới hạn R2, và bản SillyTavern thực sự đang chạy. Số liệu sử dụng cũng được giữ ở đó.

Trên máy mới — máy tính mới, cài lại, hay một container khởi động trống — đăng nhập cùng tài khoản Cloudflare hay Google, ở màn hình lần đầu hoặc trên trang **Dữ liệu**. Profile đang trống trong khi bucket có dữ liệu thì điểm khôi phục mới nhất được lấy về trước khi SillyTavern khởi động, và SillyTavern được cài đúng bản bạn đang dùng. Khi tài khoản đang giữ thiết lập của một máy khác của bạn, một thẻ trên mọi trang đề nghị **Khôi phục tất cả**: dữ liệu, bản SillyTavern, mật khẩu console, mã PIN, các cổng, các link, lịch sao lưu và số liệu sử dụng, trong một lần. SillyTavern dừng trong lúc chạy, và những gì đang có trên máy này được giữ lại trong mục Sao lưu trước. Không có gì tự áp dụng: một máy đã thiết lập xong chỉ được đề nghị các thiết lập này, kèm tên máy đã ghi chúng và thời điểm, và khôi phục mật khẩu sẽ yêu cầu bạn đăng nhập lại.

Mỗi tài khoản chỉ sao lưu từ một máy tại một thời điểm, để hai máy không bao giờ cùng dọn một bucket. Đăng nhập trên máy thứ hai khiến máy đó thành máy sao lưu; máy thứ nhất dừng lại, bỏ quyền đăng nhập của chính nó và báo máy nào đã tiếp quản. Đăng nhập lại ở đó là lấy lại quyền.

### Làm lại từ đầu

**Cài đặt → Làm lại từ đầu** xoá sạch mọi thứ trình quản lý này giữ trên máy: chính SillyTavern, mọi hồ sơ cùng các đoạn chat và nhân vật trong đó, mọi bản sao lưu trên ổ đĩa này, kết nối R2, tunnel, mã PIN và mật khẩu trình quản lý. Nó hỏi hai lần - chờ một lúc nút mới bật lên, và phải gõ lại mật khẩu trình quản lý - vì một bảng điều khiển bỏ quên trên bàn không có nghĩa là có người muốn làm việc này.

Những gì đã nằm trong bucket R2 của bạn vẫn còn nguyên; trên máy thì không còn gì cả. Sau đó trình quản lý trở lại đúng lúc bạn mới chạy nó lần đầu: bảng điều khiển tải lại về màn hình thiết lập và bắt đầu đặt mật khẩu lại từ đầu. cloudflared là thứ duy nhất được giữ lại, vì đó là chương trình tải về từ Cloudflare chứ không phải thứ bạn đặt vào đây.

## Cấu hình

Mọi thứ đều đặt được trong panel. Các biến môi trường sau, đọc từ process hoặc từ file `.env` lúc khởi động, dành cho cài đặt tự động; giá trị đặt ở đây sẽ hiện trong panel và không sửa được ở đó.

| Biến | Tác dụng |
| --- | --- |
| `STM_ADMIN_PASSWORD` | Tạo mật khẩu quản trị ngay lần khởi động đầu, cho Docker và nền tảng cloud |
| `STM_HOST` | Địa chỉ lắng nghe: `127.0.0.1` (chỉ máy này) hoặc `0.0.0.0` (mọi mạng). Đặt mật khẩu trước khi mở ra mạng |
| `STM_PORT` · `STM_ACCESS_PORT` | Cố định cổng của console (`7860`) và của cổng truy cập (`8001`). Nếu không đặt, cổng đã bị chiếm sẽ được bỏ qua, và dùng `PORT` khi host có công bố |
| `STM_SILLYTAVERN_HEAP_MB` | Bộ nhớ JavaScript SillyTavern được dùng, tính bằng MB. Nếu không đặt, SillyTavern nhận mức mặc định của Node, khoảng một phần tư bộ nhớ máy; app Android cho nó một nửa bộ nhớ điện thoại, tối đa 4096 |
| `STM_SAVER` | `1` hoặc `0` để chốt hẳn [chế độ tiết kiệm](#chế-độ-tiết-kiệm); công tắc trong panel không đổi được nữa |
| `STM_STORAGE_IN_MEMORY` | `1` hoặc `0` cho biết file ghi ở đây có chiếm bộ nhớ của máy hay không. Tự nhận biết qua bảng mount (tmpfs, ramfs) và biến `K_SERVICE` của Knative |
| `STM_PUBLIC_ORIGIN` | Địa chỉ console được truy cập từ bên ngoài, khi đứng sau proxy đổi `Host`; cũng là địa chỉ **Giữ STM online** sẽ giữ |
| `STM_TUNNEL_PROTOCOL` | `http2` để bỏ qua bước thử QUIC của cloudflared trên mạng không cho UDP ra ngoài |
| `STM_LOCAL_BACKUPS` | Số archive tự động giữ trên máy (mặc định là một) |
| `STM_R2_ENDPOINT` | Endpoint R2 hoặc S3, `https://<account-id>.r2.cloudflarestorage.com` |
| `STM_R2_BUCKET` | Tên bucket |
| `STM_R2_ACCESS_KEY_ID` | Access key ID |
| `STM_R2_SECRET_ACCESS_KEY` | Secret access key |
| `STM_CLOUDFLARE_OAUTH_CLIENT_ID` | Dùng OAuth client đăng ký trong tài khoản Cloudflare của bạn; để trống là tắt đăng nhập và chỉ dùng khoá S3 |
| `STM_CLOUDFLARE_OAUTH_REDIRECT_URI` | Redirect URI của trang relay của bạn (xem [`deploy/oauth-relay`](deploy/oauth-relay)) |
| `STM_CLOUDFLARE_OAUTH_SCOPES` | Các scope yêu cầu khi đăng nhập |

Khi cả bốn giá trị `STM_R2_*` đều được đặt, sao lưu R2 sẽ bật sẵn ngay lần đầu.

## Điều khoản, miễn trừ trách nhiệm và quyền riêng tư

[Điều khoản sử dụng](https://stm.locmaymo.top/vi/terms), [Tuyên bố miễn trừ trách nhiệm](https://stm.locmaymo.top/vi/disclaimer), [Thông báo quyền riêng tư](https://stm.locmaymo.top/vi/privacy) và [Thông báo](https://stm.locmaymo.top/vi/notices) được công bố trên trang web và đi kèm luôn trong ứng dụng: màn hình chạy lần đầu mở chúng ra từ dòng chữ cạnh ô tick, và **Thiết lập → Về trình quản lý** mở lại về sau. Nội dung chỉ tồn tại một bản, trong [`packages/legal`](packages/legal), mọi nơi hiển thị nó đều chỉ là một cách trình bày tệp đó.

Nói ngắn: dự án này không liên kết với SillyTavern; nó clone kho mã công khai về máy bạn theo yêu cầu của bạn. Dự án không vận hành dịch vụ nào giữ dữ liệu của bạn, không giữ bản sao nào, và không có gì để kiểm duyệt; các trang đăng nhập và dịch vụ token Google trên trang của dự án không giữ lại gì. Tài nguyên Cloudflare, Google cùng các khoản phí đi kèm là của bạn, trong chính tài khoản của bạn. Sao lưu là công cụ chứ không phải lời hứa.

### Telemetry

Telemetry là một phần của dự án miễn phí này. Manager chỉ gửi summary trong allowlist: nền tảng, phiên bản ứng dụng, provider, model, hostname endpoint, cờ streaming, max tokens, input/output/total tokens, cache, reasoning token, status và duration. Mỗi ngày một lần, nó gửi thêm thời gian manager, SillyTavern và console được dùng, sao lưu cloud đang tắt hay lưu lên R2 (bằng khoá hay đăng nhập Cloudflare) hay Google Drive, và ba con số tổng dung lượng. [Thông báo quyền riêng tư](https://stm.locmaymo.top/vi/privacy) liệt kê đủ từng trường.

Ngoài telemetry, các request của SillyTavern tới `genmely.com`, và không tới provider nào khác, có kèm header `x-genmely-app: stm` và `x-genmely-app-version` để bên đó biết chương trình nào đang gọi. Hai header này không nói gì về bạn hay máy của bạn.

Manager **không** gửi API key, authorization header, prompt, chat, model response, request body, response body, request log, tên file, đường dẫn file, địa chỉ IP hay query string. Event được ghi vào outbox local trước rồi gửi bất đồng bộ, nên server nhận bị lỗi cũng không chặn SillyTavern.

## Cập nhật

| Nền tảng | Cách làm |
| --- | --- |
| Windows | Cập nhật trực tiếp từ thanh thông báo trong trình quản lý, hoặc tải bộ cài mới (`-setup.exe`) rồi chạy đè lên bản đang cài. |
| Termux | Dừng bằng **Ctrl+C**, rồi `cd stm`, `git pull`, `npm ci`, `npm start` ([chi tiết](#android-termux)). |
| macOS, Linux | Dừng tiến trình, chạy `git pull --ff-only`, `npm ci`, rồi khởi động launcher lại. |
| Docker | Build lại image và chạy container mới trên cùng volume. |

Thư mục dữ liệu nền tảng được giữ nguyên trong mọi trường hợp, nên profile, backup, log, metrics và settings vẫn còn.

Release được tạo từ version tag: GitHub Actions chạy kiểm tra, tạo bộ cài đặt Windows kèm checksum, build Docker image và tạo npm tarball.

## Phát triển

Yêu cầu: Node.js 22+, npm 11+ và PowerShell 7+ khi đóng gói Windows.

```bash
npm ci
npm run panel:dev      # giao diện, có hot reload
npm run manager:start  # server manager
```

Chạy kiểm tra trước khi tạo pull request:

```bash
npm run verify         # encoding gate, lint, typecheck, test
```

Build artifact Windows trên máy local:

```powershell
pwsh packaging/windows/package-release.ps1
npm run release:npm
```

### Cấu trúc repository

| Đường dẫn | Bên trong là gì |
| --- | --- |
| `apps/manager-server` | HTTP API, phiên đăng nhập, cổng truy cập, trình chạy job |
| `apps/manager-panel` | Giao diện React phục vụ ở cổng `7860` |
| `packages/sillytavern-runtime` | Cài đặt, cập nhật và chạy SillyTavern |
| `packages/backup` · `packages/r2` | Archive ZIP và khôi phục · truyền dữ liệu R2 và S3 |
| `packages/cloudflare` · `packages/tunnel` | Đăng nhập Cloudflare, Workers và usage · cloudflared |
| `packages/profiles` · `packages/config` | Profile dữ liệu · `config.yaml` mà panel sửa được |
| `packages/instrumentation` · `packages/telemetry` | Ghi nhận usage · outbox gửi summary |
| `packages/platform` · `packages/contracts` · `packages/ui` | Đường dẫn theo OS · type dùng chung · component và locale |
| `deploy/` · `packaging/` | Docker, Linux, Termux, OAuth relay · bản phát hành Windows |

Rất hoan nghênh đóng góp. Vui lòng đọc [`AGENTS.md`](AGENTS.md) trước: văn bản trong repository là UTF-8 không BOM và chuẩn hoá NFC, tiếng Anh là locale gốc, bản dịch tiếng Việt chỉ được thêm chứ không xoá key, và `npm run verify` phải chạy qua.

## License

Copyright (C) 2026 locmaymo

SillyTavern Manager là phần mềm tự do: bạn có thể phân phối lại và/hoặc sửa đổi theo các điều khoản của [GNU Affero General Public License phiên bản 3](LICENSE) (AGPL-3.0-only) do Free Software Foundation công bố.

License này áp dụng cho mọi phiên bản của dự án, bao gồm tất cả commit và bản phát hành được công bố trước khi thêm file `LICENSE`, chẳng hạn v0.1.0.

Mã nguồn của bên thứ ba giữ license riêng; xem [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Logo SillyTavern Vietnam (STVN) và các logo của bên thứ ba được mô tả ở đó không thuộc phạm vi AGPL-3.0.
