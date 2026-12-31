<div align="center">

<img src="apps/manager-panel/public/brand-mark.png" alt="SillyTavern Manager" width="104" height="104">

# SillyTavern Manager

**Một ứng dụng gọn nhẹ để cài đặt, chạy, sao lưu, cập nhật và chia sẻ [SillyTavern](https://github.com/SillyTavern/SillyTavern) — trên Windows, Android, macOS, Linux, Docker và npm.**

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
[Sao lưu](#sao-lưu-và-khôi-phục) ·
[Cách hoạt động](#cách-hoạt-động) ·
[English](README.md)

<picture><source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/vi/overview-dark.webp"><img src=".github/screenshots/vi/overview-light.webp" alt="Màn hình Tổng quan của SillyTavern Manager: SillyTavern đang chạy, Dùng ở máy khác, Sao lưu và Phiên bản" width="900"></picture>

</div>

---

## Manager làm được gì

SillyTavern Manager (STM) lo hết phần kỹ thuật của SillyTavern cho bạn — cài đặt, chạy, dừng, cập nhật, sao lưu và mở trên các thiết bị khác — gói gọn trong ba màn hình: **Tổng quan**, **Dữ liệu**, và **Thiết lập**. Mọi việc phụ mở trong bảng nhỏ để màn hình chính luôn gọn. Khi mở SillyTavern trong STM, chỉ có một nút tròn kéo thả được ở mép màn hình để bấm **Về STM**.

### Sao lưu lên đám mây của bạn

Nối **Google Drive** hoặc **Cloudflare R2** một lần, chat, nhân vật và cài đặt của bạn sẽ tự sao lưu — chỉ gửi những phần thay đổi.

- **Google Drive** là cách đơn giản nhất: đăng nhập tài khoản Google của bạn, không cần thẻ hay khoá, dùng sẵn 15 GB miễn phí trong thư mục ẩn của ứng dụng (`drive.appdata`).
- **Cloudflare R2** có sẵn 10 GB miễn phí chỉ với một lần đăng nhập, và **Kho S3** dùng được với mọi kho tương thích S3 trong mục **Nơi khác**.
- Đăng nhập cùng kho lưu trữ trên máy mới bất cứ lúc nào để mang về chat, nhân vật và cài đặt.

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/vi/f-cloud-dark.webp"><img src=".github/screenshots/vi/f-cloud-light.webp" alt="Bảng chọn nơi sao lưu: Google Drive, Cloudflare R2 hoặc Kho S3" width="440"></picture></p>

### Khôi phục và chuyển máy an toàn

Khi bạn khôi phục một bản đã lưu, tải lên tệp ZIP (**Nhập ZIP**), chuyển từ **Termux** trên Android, hay bấm **Lấy về** khi máy khác có chat mới hơn, STM luôn hiện bảng so sánh số chat, nhân vật và dung lượng trước khi thay đổi gì.

- Bật **Giữ thêm chat đang có** để gộp hai bên mà không mất tin nhắn.
- Khôi phục không ghi đè mất bản cũ: STM giữ lại dữ liệu trước đó để bạn bấm **Hoàn tác** nếu đổi ý.
- **Tải ZIP về** giúp bạn xuất tệp sao lưu tương thích SillyTavern bất cứ lúc nào.

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/vi/f-restore-dark.webp"><img src=".github/screenshots/vi/f-restore-light.webp" alt="Bảng xem trước khi khôi phục: so sánh dữ liệu đang có và bản sắp dùng, tuỳ chọn Giữ thêm chat đang có" width="480"></picture></p>

### Dùng SillyTavern ở máy khác

Mở mục **Dùng ở máy khác** để vào SillyTavern từ điện thoại, máy tính bảng hay máy tính khác, khoá bằng **Mã PIN** 6 số:

- **Cùng Wi-Fi** — địa chỉ nội bộ kèm mã QR cho các máy trong nhà.
- **Tailscale** — địa chỉ riêng tư không bao giờ đổi giữa các máy của bạn ở bất cứ đâu (cài Tailscale trên cả hai máy với cùng tài khoản).
- **Link công khai** — mở qua Cloudflare Tunnel cho máy lạ không cần cài gì; có thể nối thêm Cloudflare để tạo **Link cố định** (`sillytavern.<bạn>.workers.dev`) không đổi địa chỉ.
- **Đăng xuất mọi máy** đăng xuất tất cả thiết bị đang vào SillyTavern chỉ với một cú bấm.

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/vi/f-link-dark.webp"><img src=".github/screenshots/vi/f-link-light.webp" alt="Mục Dùng ở máy khác: Cùng Wi-Fi, Tailscale, Link công khai, Link cố định và Mã PIN" width="480"></picture></p>

### Cập nhật SillyTavern an toàn

Mở mục **Phiên bản** để chọn bất kỳ bản phát hành chính thức nào từ GitHub của SillyTavern (hoặc nhánh ổn định / bản thử nghiệm).

- Khi ổ đĩa đủ chỗ, STM chuẩn bị bản mới bên cạnh bản đang chạy — **SillyTavern vẫn dùng được** cho tới lúc chuyển sang bản mới.
- Nếu bản mới không mở được với dữ liệu của bạn, STM tự động quay về bản cũ.

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/vi/f-versions-dark.webp"><img src=".github/screenshots/vi/f-versions-light.webp" alt="Bảng chọn phiên bản SillyTavern từ các bản phát hành chính thức" width="440"></picture></p>

### Thông báo trả lời và bong bóng chat

Bật **Báo khi AI trả lời xong** để nhận thông báo ngay khi nhân vật trả lời xong — trên Android, máy tính Windows, hoặc trình duyệt (kể cả iPhone khi thêm vào Màn hình chính). Trên Android 11 trở lên, tin nhắn còn có thể nổi thành **bong bóng chat** trên các ứng dụng khác.

<p align="center"><img src=".github/promo/bubbles-vi.webp" alt="Bong bóng chat trên Android hiện trên màn hình chính khi nhân vật trả lời" width="340"></p>

### Miễn phí, mã nguồn mở và riêng tư

- **Miễn phí trọn đời** theo giấy phép AGPL-3.0 — không thuê bao, không cần tạo tài khoản với dự án.
- **SillyTavern chính chủ** tải thẳng từ GitHub, không sửa tệp của SillyTavern.
- **Không gửi gì về cho dự án.** STM không thu thập số liệu sử dụng và không có máy chủ nào lưu chat, nhân vật, prompt hay khoá API của bạn.

### Các tiện ích khác

| | |
| --- | --- |
| **Hồ sơ** | Tạo và chuyển nhiều bộ dữ liệu SillyTavern riêng biệt từ **Dữ liệu → Hồ sơ**, mỗi hồ sơ có bản sao lưu riêng. |
| **Proxy** | Dán địa chỉ proxy (`ip:port`, `user:pass@ip:port`, `ip:port:user:pass` hay URL) trong **Thiết lập → Proxy** cho yêu cầu AI của SillyTavern. |
| **Sửa `config.yaml`** | Mở và sửa trực tiếp tệp `config.yaml` của SillyTavern trong **Thiết lập**, có kiểm tra lỗi cú pháp ngay khi gõ. |
| **Tiết kiệm bộ nhớ** | Bỏ qua bản sao phụ trên máy khi thiếu dung lượng hoặc chạy trong RAM, và cho phép bỏ tệp rác khi khôi phục. |
| **Giữ STM luôn thức** | Tự giữ kết nối đều đặn tới địa chỉ của chính mình để máy chủ hoặc chế độ tiết kiệm pin không cho ứng dụng ngủ. |
| **Nhật ký trực tiếp** | Xem và lọc nhật ký (**Tất cả**, **Lỗi**, **SillyTavern**, **STM**) trong **Thiết lập → Nhật ký**, chép hết chỉ với một nút. |
| **Ngôn ngữ & giao diện** | Tiếng Việt và tiếng Anh, giao diện sáng và tối, tự thích nghi máy tính lẫn điện thoại. |
| **Tối ưu lưu trữ** | Tự bật tải nhân vật khi cần (lazy load) cho thư viện lớn, và tự chạy từ ổ đĩa cục bộ khi thư mục dữ liệu nằm trên ổ mạng chậm. |

## Bắt đầu nhanh

| Nền tảng | Bắt đầu tại đây |
| --- | --- |
| **Windows** | [Tải ứng dụng Windows](#windows) — đã kèm sẵn Node.js, npm, Git và `cloudflared` |
| **Android** | [Cài ứng dụng Android](#android) từ tệp APK, hoặc [chạy trên Termux](#android-termux) |
| **macOS** | [Cài từ mã nguồn](#macos) |
| **Linux / VPS** | [Chạy launcher Unix](#linux-và-vps) |
| **Docker / cloud** | [Build và chạy container](#docker-và-nền-tảng-cloud) |
| **npm** | [Chạy bằng npx hoặc cài global](#npm) |

Trên ứng dụng **Windows** và **Android**, STM mở thẳng vào giao diện mà **không hỏi mật khẩu**. Trên bản **máy chủ, Docker, Linux, macOS, Termux và npm**, lần mở đầu sẽ yêu cầu bạn **Đặt mật khẩu**. Sau đó bấm **Bắt đầu** để cài bản SillyTavern mới nhất, hoặc **Tôi đã có dữ liệu** để nối Google Drive, nhập tệp ZIP hay chuyển từ Termux.

<details id="windows">
<summary><b>Windows — ứng dụng máy tính</b></summary>

1. Mở [bản phát hành GitHub mới nhất](https://github.com/locmaymo/stm/releases/latest) và tải `SillyTavernManager-windows-x64-vX.Y.Z-setup.exe` (kèm tệp `.sha256` để kiểm tra mã kiểm tổng).
2. Chạy bộ cài đặt. Nếu Windows SmartScreen cảnh báo ứng dụng lạ, bấm **More info** rồi bấm **Run anyway**.
3. Mở **SillyTavern Manager** từ Start Menu hoặc lối tắt ngoài Desktop.

Ứng dụng mở thẳng vào STM mà không hỏi mật khẩu. Đóng cửa sổ sẽ thu xuống khay hệ thống để SillyTavern và các link vẫn chạy nền, kèm thông báo khi nhân vật trả lời. Bấm chuột phải biểu tượng ở khay hệ thống để mở trình quản lý, mở SillyTavern, bật **Khởi động cùng Windows**, khởi động lại, hoặc bấm **Thoát SillyTavern Manager** để tắt sạch mọi tiến trình.

Node.js, npm, Git và `cloudflared` đều đã gói sẵn, không cần quyền quản trị viên. Thư mục ứng dụng (`%LOCALAPPDATA%\Programs\SillyTavernManager`) và thư mục dữ liệu (`%LOCALAPPDATA%\SillyTavernManager`) tách riêng.

</details>

<details id="android">
<summary><b>Android — ứng dụng cài trực tiếp (APK)</b></summary>

Chạy trên điện thoại Android 64-bit từ Android 7 trở lên, không cần Termux và không phải gõ lệnh.

1. Tải `SillyTavernManager-android-arm64-v8a-vX.Y.Z.apk` từ [bản phát hành GitHub mới nhất](https://github.com/locmaymo/stm/releases/latest) rồi cài đặt.
2. Mở **ST Manager**. Lần chạy đầu sẽ giải nén bộ chạy tích hợp (Node.js, npm, Git và `cloudflared`) và xin quyền chạy nền / thông báo để Android không tắt SillyTavern khi khoá màn hình.
3. STM mở thẳng không hỏi mật khẩu. Bấm **Bắt đầu**, hoặc **Tôi đã có dữ liệu** để lấy từ Google Drive, tệp ZIP hay **Termux** (bản trong Termux giữ nguyên).

Muốn dừng hẳn mọi thứ, bấm **Dừng** trên thanh thông báo đang chạy. Dữ liệu nằm trong ứng dụng, nên hãy nối sao lưu đám mây trước khi gỡ cài đặt.

</details>

<details id="android-termux">
<summary><b>Android — Termux</b></summary>

Cài [Termux từ F-Droid](https://f-droid.org/packages/com.termux/) (không dùng bản cũ trên Play Store).

**1. Cài đặt (một lần):**

```bash
pkg update -y
pkg upgrade -y
pkg install -y git nodejs-lts
git clone https://github.com/locmaymo/stm.git
cd stm
npm ci
```

Nếu Termux dừng hỏi về tệp cấu hình với dòng `(Y/I/N/O/D/Z) [default=N] ?`, cứ bấm **Enter** mỗi lần để giữ mặc định **N**.

<p align="center"><img src=".github/screenshots/termux/pkg-prompt.webp" width="340" alt="Termux hỏi về tệp cấu hình với dòng kết thúc (Y/I/N/O/D/Z) [default=N] ?"></p>

**2. Chạy:**

```bash
cd stm
npm start
```

Mở `http://127.0.0.1:7860` trong trình duyệt. Bấm **Ctrl+C** trong Termux để dừng.

<p align="center"><img src=".github/screenshots/termux/start.webp" width="340" alt="Termux hiển thị địa chỉ ST Manager trên điện thoại và trên Wi-Fi"></p>

Dữ liệu nằm tại `$PREFIX/var/sillytavern-manager`. Khi bật link công khai, STM tự cài bản `cloudflared` của Termux (hoặc chạy qua `proot` nếu cần) bằng giao thức HTTP/2.

</details>

<details id="macos">
<summary><b>macOS — cài từ mã nguồn</b></summary>

Cài Homebrew và Node.js 22+, sau đó chạy:

```bash
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
brew install git node
git clone https://github.com/locmaymo/stm.git
cd stm
npm ci
node deploy/linux/launcher.mjs
```

Mở `http://127.0.0.1:7860`. Bấm <kbd>Ctrl</kbd>+<kbd>C</kbd> để dừng. Dữ liệu nằm tại `~/.local/share/sillytavern-manager`.

</details>

<details id="linux-và-vps">
<summary><b>Linux và VPS</b></summary>

Máy cần Node.js 22+ và Git:

```bash
git clone https://github.com/locmaymo/stm.git
cd stm
npm ci
node deploy/linux/launcher.mjs
```

Dữ liệu lưu tại `$XDG_DATA_HOME/sillytavern-manager` (hoặc `~/.local/share/sillytavern-manager`). Giữ cổng `7860` sau tường lửa; hãy chia sẻ SillyTavern qua mục **Dùng ở máy khác** thay vì mở thẳng cổng quản trị ra mạng.

</details>

<details id="docker-và-nền-tảng-cloud">
<summary><b>Docker và nền tảng cloud</b></summary>

Build và chạy kèm volume bền vững:

```bash
git clone https://github.com/locmaymo/stm.git
cd stm
docker build -f deploy/docker/Dockerfile -t sillytavern-manager .
docker run --rm -p 7860:7860 -v sillytavern-manager-data:/data -e STM_ADMIN_PASSWORD='chon-mat-khau-dai' sillytavern-manager
```

Mở `http://127.0.0.1:7860`. Trên nền tảng container, mở cổng `7860`, đặt `STM_ADMIN_PASSWORD` trong biến bí mật và mount lưu trữ bền vững vào `/data`.

- **Cổng:** tự lắng nghe theo `PORT` nếu hạ tầng công bố, và tự dời khỏi các cổng mặc định bị chiếm (`7860`, `8001`, `8002`) trừ khi cố định bằng `STM_PORT` hoặc `STM_ACCESS_PORT`.
- **Mạng:** tự chuyển `cloudflared` từ QUIC sang HTTP/2 nếu mạng chặn UDP ra ngoài (hoặc đặt `STM_TUNNEL_PROTOCOL=http2`).
- **Ổ đĩa tạm:** cảnh báo nếu `/data` nằm trên ổ tạm. Nếu đặt sẵn cả bốn biến `STM_R2_*` trong biến môi trường, hồ sơ trống sẽ tự khôi phục bản sao lưu đám mây mới nhất khi khởi động.

</details>

<details id="npm">
<summary><b>npm</b></summary>

Cần Node.js 22+:

```bash
npx sillytavern-manager
```

Hoặc cài global (`npm install --global sillytavern-manager` rồi chạy `sillytavern-manager`). Người dùng Windows nên chọn bộ cài đặt máy tính (`-setup.exe`) vì đã có sẵn Node.js, Git và `cloudflared`.

</details>

### Mật khẩu, mã PIN và đặt lại mật khẩu

- **Ứng dụng Windows & Android:** Mở thẳng không cần mật khẩu quản trị. Nếu về sau bạn bật **Thiết lập → Mở STM từ xa** hoặc muốn vào từ trình duyệt, hãy đặt mật khẩu trong **Thiết lập → Mật khẩu** (bạn có thể bấm **Bỏ mật khẩu** lại từ trong app).
- **Máy chủ / Docker / Linux / macOS / Termux / npm:** Bảo vệ bằng mật khẩu quản trị đặt ở lần mở đầu (6–256 ký tự).
- **Mã PIN SillyTavern:** Đặt **Mã PIN** 6 số trong **Dùng ở máy khác** để khoá SillyTavern khi mở từ thiết bị khác. Đổi mã PIN hoặc bấm **Đăng xuất mọi máy** sẽ đăng xuất toàn bộ thiết bị đang vào.
- **Quên mật khẩu quản trị?** Đặt lại ngay từ máy chủ mà không mất chat hay cài đặt:
  1. Ở màn đăng nhập, bấm **Quên mật khẩu?**. STM ghi một mã dùng một lần vào logs của máy chủ, bạn nhập mã đó cùng mật khẩu mới; **hoặc**
  2. Đặt biến môi trường `STM_RESET_PASSWORD` thành mật khẩu mới (6–256 ký tự) rồi khởi động lại STM; **hoặc**
  3. Tạo tệp `state/reset-password.txt` trong thư mục dữ liệu STM chứa mật khẩu mới trên một dòng duy nhất, rồi khởi động lại STM (tệp tự xoá sau khi áp dụng).

## Ảnh màn hình

Mọi ảnh đều tự đổi theo giao diện sáng hoặc tối của máy bạn.

<table>
<tr>
<td width="50%" valign="top"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/vi/data-dark.webp"><img src=".github/screenshots/vi/data-light.webp" alt="Màn hình Dữ liệu với sao lưu đám mây, Nhập/Tải ZIP và Bản đã lưu"></picture></td>
<td width="50%" valign="top"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/vi/settings-dark.webp"><img src=".github/screenshots/vi/settings-light.webp" alt="Màn hình Thiết lập cho SillyTavern và STM"></picture></td>
</tr>
<tr>
<td><b>Dữ liệu</b> — sao lưu đám mây, nhập/xuất ZIP, hồ sơ và danh sách bản đã lưu.</td>
<td><b>Thiết lập</b> — phiên bản SillyTavern, proxy, <code>config.yaml</code>, mở STM từ xa và bảo mật.</td>
</tr>
<tr>
<td valign="top"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/vi/sign-in-dark.webp"><img src=".github/screenshots/vi/sign-in-light.webp" alt="Màn hình đăng nhập STM cho bản máy chủ và trình duyệt"></picture></td>
<td valign="top"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/vi/f-logs-dark.webp"><img src=".github/screenshots/vi/f-logs-light.webp" alt="Màn hình Nhật ký trực tiếp với bộ lọc Tất cả, Lỗi, SillyTavern và STM"></picture></td>
</tr>
<tr>
<td><b>Đăng nhập</b> — màn hình mật khẩu cho bản máy chủ, Docker, npm và truy cập từ xa.</td>
<td><b>Nhật ký</b> — dòng nhật ký trực tiếp lọc được cho SillyTavern và STM.</td>
</tr>
</table>

<table>
<tr>
<td width="33%" valign="top"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/vi/overview-mobile-dark.webp"><img src=".github/screenshots/vi/overview-mobile-light.webp" alt="Màn hình Tổng quan trên điện thoại"></picture></td>
<td width="33%" valign="top"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/vi/data-mobile-dark.webp"><img src=".github/screenshots/vi/data-mobile-light.webp" alt="Màn hình Dữ liệu trên điện thoại"></picture></td>
<td width="33%" valign="top"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/vi/settings-mobile-dark.webp"><img src=".github/screenshots/vi/settings-mobile-light.webp" alt="Màn hình Thiết lập trên điện thoại"></picture></td>
</tr>
<tr><td colspan="3" align="center"><b>Trên điện thoại</b> — cùng ba màn hình đó với thanh chuyển mục ở phía dưới.</td></tr>
</table>

## Sao lưu và khôi phục

STM tự tạo bản sao lưu trên máy khi dữ liệu thay đổi (mặc định giữ 1 bản mới nhất; đặt `STM_LOCAL_BACKUPS` để giữ nhiều hơn) và xuất hoặc nhập tệp ZIP tương thích SillyTavern bất cứ lúc nào. Khi khôi phục một bản đã lưu hoặc bấm **Lấy về** từ máy khác, STM chuẩn bị dữ liệu mới rồi giữ lại bản trước đó trên đĩa để nút **Hoàn tác** trong **Dữ liệu → Bản đã lưu** trả lại như cũ (giữ tối đa 7 ngày).

- **Google Drive:** Bấm **Nối Google Drive** ở mục **Dữ liệu**. STM chỉ xin quyền thư mục ẩn của riêng ứng dụng (`drive.appdata`), chỉ lưu refresh token trên máy (chỉ người dùng của bạn đọc được), và tải tệp thẳng lên Google. Khi ngắt kết nối, bạn có thể chọn **Xoá luôn bản sao trên Google Drive**.
- **Cloudflare R2 & S3:** Chọn **Nơi khác → Cloudflare R2** (tạo hoặc dùng lại bucket `sillytavern-manager-backup`, cần bật R2 miễn phí một lần trên trang Cloudflare) hoặc **Kho S3** cho mọi kho tương thích S3 bằng khoá truy cập.

### Tiết kiệm bộ nhớ

<a id="chế-độ-tiết-kiệm"></a>

Trên máy còn ít chỗ trống (dưới 5 GiB lúc khởi động) hoặc container lưu tệp trong RAM, **Thiết lập → Tiết kiệm bộ nhớ** tự động bật (hoặc chốt cố định bằng `STM_SAVER=1` / `STM_SAVER=0`). Chế độ này bỏ qua bản sao ZIP phụ trên máy, dùng bản sao đám mây làm bản an toàn trước khi khôi phục, ghi thẳng dữ liệu vào hồ sơ và đề nghị **Bỏ tệp rác** (ảnh thu nhỏ, bộ nhớ đệm, lịch sử git của tiện ích) khi thiếu dung lượng.

### Làm lại từ đầu

**Thiết lập → Làm lại từ đầu** xoá sạch mọi dữ liệu cục bộ của STM trên máy này — SillyTavern, hồ sơ, bản sao lưu trên máy, kết nối, mã PIN và mật khẩu — trong khi bản sao lưu trên Google Drive hay Cloudflare R2 vẫn giữ nguyên.

## Cách hoạt động

STM dùng ba cổng; bản thân SillyTavern luôn chạy ở `127.0.0.1` và không bao giờ mở thẳng ra ngoài:

```mermaid
flowchart LR
  subgraph machine["Máy của bạn"]
    M["Bảng điều khiển STM :7860"]
    G["Cổng truy cập :8001"]
    S["SillyTavern :8002 · localhost"]
    M --> S
    G --> S
  end
  A["Cùng Wi-Fi / Tailscale"] -- Mã PIN --> G
  B["Link công khai / Link cố định"] -- Tunnel + Mã PIN --> G
  C["Mở STM từ xa (tuỳ chọn)"] -- Mật khẩu --> M
```

| Cổng | Thành phần | Ai vào được |
| --- | --- | --- |
| `7860` | Bảng điều khiển STM | Máy này (và bạn từ xa chỉ khi bật **Mở STM từ xa** kèm mật khẩu) |
| `8001` | Cổng truy cập | **Cùng Wi-Fi**, **Tailscale**, hoặc **Link công khai**, sau khi nhập **Mã PIN** 6 số |
| `8002` | SillyTavern | Chỉ localhost trên máy này |

**Thư mục dữ liệu** (tách khỏi thư mục ứng dụng): Windows `%LOCALAPPDATA%\SillyTavernManager` · macOS/Linux `$XDG_DATA_HOME/sillytavern-manager` hoặc `~/.local/share/sillytavern-manager` · Termux `$PREFIX/var/sillytavern-manager` · Docker `/data`.

**Link cố định & Giữ STM luôn thức:** Khi nối Cloudflare, STM tạo Worker nhỏ (`sillytavern.<bạn>.workers.dev` và `stm.<bạn>.workers.dev`) tự bám theo địa chỉ tunnel và tự quay về link tunnel trực tiếp nếu gần hết hạn mức Worker miễn phí trong ngày. **Thiết lập → Giữ STM luôn thức** định kỳ gọi tới địa chỉ của chính mình (không đi qua Cloudflare Worker) để máy chủ không ngủ khi rảnh.

## Cấu hình

Mọi thứ đều chỉnh được trong giao diện. Với cài đặt tự động hoặc máy chủ, STM đọc các biến môi trường sau từ tiến trình hoặc tệp `.env` lúc khởi động (xem [`.env.example`](.env.example)):

| Biến | Tác dụng |
| --- | --- |
| `STM_ADMIN_PASSWORD` | Tạo mật khẩu quản trị ngay lần khởi động đầu |
| `STM_RESET_PASSWORD` | Đặt lại mật khẩu quản trị khi quên và đăng xuất mọi phiên cũ |
| `STM_HOST` | Địa chỉ lắng nghe (`127.0.0.1` trên máy cá nhân; `0.0.0.0` trong Docker/container) |
| `STM_PORT` · `STM_ACCESS_PORT` | Cố định cổng bảng điều khiển (`7860`) và cổng truy cập (`8001`) |
| `STM_SILLYTAVERN_HEAP_MB` | Giới hạn RAM (MB) cho tiến trình Node của SillyTavern (Android mặc định dùng nửa RAM, tối đa 4096 MB) |
| `STM_SAVER` | `1` hoặc `0` chốt cố định [Tiết kiệm bộ nhớ](#chế-độ-tiết-kiệm) |
| `STM_STORAGE_IN_MEMORY` | `1` hoặc `0` ghi đè tự nhận biết ổ lưu trong RAM (`tmpfs`/`ramfs`) |
| `STM_PUBLIC_ORIGIN` | Địa chỉ công khai khi đứng sau reverse proxy đổi header `Host` |
| `STM_TUNNEL_PROTOCOL` | `http2` bỏ qua bước thử QUIC trên mạng chặn UDP ra ngoài |
| `STM_LOCAL_BACKUPS` | Số bản sao lưu tự động giữ trên máy (mặc định `1`, tối đa `50`) |
| `STM_R2_ENDPOINT` · `STM_R2_BUCKET` · `STM_R2_ACCESS_KEY_ID` · `STM_R2_SECRET_ACCESS_KEY` | Cấu hình kho S3/R2; đặt đủ cả bốn sẽ bật sao lưu tự động ngay lần đầu |
| `STM_CLOUDFLARE_OAUTH_CLIENT_ID` · `STM_CLOUDFLARE_OAUTH_REDIRECT_URI` · `STM_CLOUDFLARE_OAUTH_SCOPES` | OAuth client Cloudflare riêng (để trống client ID sẽ tắt đăng nhập Cloudflare) |
| `STM_GOOGLE_CLIENT_ID` · `STM_GOOGLE_BROKER_URL` · `STM_GOOGLE_REDIRECT_URI` | OAuth client và token broker Google riêng (để trống client ID sẽ tắt đăng nhập Google Drive) |

## Cập nhật

| Nền tảng | Cách cập nhật |
| --- | --- |
| **Ứng dụng Windows / Android** | Bấm **Cập nhật** ở trang **Tổng quan**, hoặc tải bản mới nhất từ [GitHub Releases](https://github.com/locmaymo/stm/releases/latest) cài đè lên bản cũ. |
| **Termux** | Dừng bằng **Ctrl+C**, rồi chạy `cd stm && git pull && npm ci && npm start`. |
| **macOS / Linux** | Dừng tiến trình, chạy `git pull --ff-only`, `npm ci`, rồi khởi động lại launcher. |
| **Docker** | Build lại image và chạy container mới với cùng volume `/data`. |
| **npm** | Chạy `npx sillytavern-manager@latest` hoặc `npm install --global sillytavern-manager@latest`. |

## Điều khoản và quyền riêng tư

Xem [Điều khoản sử dụng](https://stm.locmaymo.top/vi/terms), [Miễn trừ trách nhiệm](https://stm.locmaymo.top/vi/disclaimer), [Thông báo quyền riêng tư](https://stm.locmaymo.top/vi/privacy) và [Thông báo](https://stm.locmaymo.top/vi/notices) (cũng có sẵn ngoại tuyến trong **Thiết lập → Giới thiệu và điều khoản** và [`packages/legal`](packages/legal)).

STM không liên kết với SillyTavern. Ứng dụng không thu thập số liệu ẩn danh và không lưu dữ liệu của bạn. Khi bạn nối Google Drive, chỉ bước đổi mã đăng nhập và làm mới token đi qua dịch vụ token không lưu trạng thái của dự án ([`deploy/oauth-relay`](deploy/oauth-relay)), không giữ và không ghi log token; tệp sao lưu đi thẳng từ máy bạn tới Google.

## Phát triển

Yêu cầu: Node.js 22+, npm 11+ (cùng PowerShell 7+ / .NET SDK để đóng gói Windows, JDK 17 / Android SDK để đóng gói Android).

```bash
npm ci
npm run panel:dev      # giao diện, có hot reload
npm run manager:start  # server manager
npm run verify         # encoding gate, secret gate, lint, typecheck, test
```

### Cấu trúc repository

| Đường dẫn | Bên trong là gì |
| --- | --- |
| `apps/manager-server` | HTTP API, phiên đăng nhập, cổng truy cập, trình chạy tác vụ |
| `apps/manager-panel` | Giao diện React phục vụ ở cổng `7860` |
| `apps/site` | Trang web tĩnh của dự án (`stm.locmaymo.top`) |
| `packages/sillytavern-runtime` | Cài đặt, cập nhật an toàn và chạy SillyTavern |
| `packages/backup` · `packages/r2` | Tệp ZIP, khôi phục tráo đổi & hoàn tác · sao lưu Google Drive, R2 và S3 |
| `packages/cloudflare` · `packages/tunnel` | Đăng nhập Cloudflare, Workers và mức dùng · `cloudflared` |
| `packages/profiles` · `packages/config` | Hồ sơ dữ liệu & kho cục bộ · chỉnh sửa `config.yaml` |
| `packages/instrumentation` · `packages/legal` | Theo dõi trả lời cho thông báo · Điều khoản, Miễn trừ, Quyền riêng tư và Thông báo |
| `packages/platform` · `packages/contracts` · `packages/ui` | Đường dẫn theo OS & nhận biết Tailscale · kiểu dùng chung · bản dịch tiếng Anh và tiếng Việt |
| `deploy/` · `packaging/` | Docker, Linux, Termux, OAuth relay · bản đóng gói Windows, Android, npm và ghi chú phát hành |

Vui lòng đọc [`AGENTS.md`](AGENTS.md) trước khi gửi pull request: tệp văn bản phải là UTF-8 không BOM, chuẩn hoá NFC, tiếng Anh là locale gốc, và `npm run verify` phải chạy qua.

## License

Copyright (C) 2026 locmaymo. SillyTavern Manager là phần mềm tự do theo giấy phép [GNU Affero General Public License phiên bản 3](LICENSE) (`AGPL-3.0-only`), áp dụng cho mọi phiên bản kể cả các bản phát hành trước khi tệp `LICENSE` được thêm vào. Mã nguồn bên thứ ba giữ giấy phép riêng ([THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)). Logo SillyTavern Vietnam (STVN) và các biểu tượng bên thứ ba mô tả trong đó không thuộc phạm vi AGPL-3.0.
