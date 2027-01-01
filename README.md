<div align="center">
  <img src="assets/discord-phoenix-icon.png" alt="Discord Phoenix" width="88" />
  <h1>Discord Phoenix Patcher</h1>
  <p><strong>Tải, vá và tự động cập nhật Discord Phoenix trên Desktop (Windows, macOS, Linux) và Android.</strong></p>
  <p>
    <a href="docs/Discord-Phoenix-Patcher-Gioi-Thieu.pdf"><strong>📄 PDF Tiếng Việt (6 trang A4)</strong></a>
    ·
    <a href="docs/Discord-Phoenix-Patcher-Overview-EN.pdf"><strong>📄 English PDF (6 pages A4)</strong></a>
    ·
    <a href="https://discord-phoenix-patcher.vendicated.workers.dev/">Website trực tuyến</a>
    ·
    <a href="https://github.com/Vendicated/DiscordPhoenixPatcher">Repo gốc</a>
  </p>
</div>

<p align="center">
  <img src="assets/docs/hero-phoenix.jpg" alt="Minh hoạ Discord Phoenix" width="100%" />
</p>

> Cẩm nang tổng quan về công cụ tải, vá và tự động cập nhật **Discord Phoenix** (client thế hệ mới do Discord phát triển, hiện đang giới hạn truy cập) — kèm sơ đồ cấu trúc kỹ thuật và so sánh với **Discord thường (Electron)**.

---

## 1. Discord Phoenix Patcher là gì?

**Discord Phoenix Patcher** là công cụ mã nguồn mở tải trực tiếp các bản build **Discord Phoenix** từ máy chủ chính thức của Discord, rồi áp dụng các bản vá nhị phân ngay trên thiết bị của bạn để dùng ổn định trên **Desktop** và **Android**.

Có 3 cách sử dụng:

| Cách dùng                   | Mô tả                                                                                                                                                                                                                         |
| :-------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Website trực tiếp**       | Chạy ngay trên trình duyệt tại [discord-phoenix-patcher.vendicated.workers.dev](https://discord-phoenix-patcher.vendicated.workers.dev/). Xuất nhanh ZIP Desktop hoặc APK Android (app-only, không kèm launcher tự cập nhật). |
| **CLI trên máy (Node 26+)** | Lựa chọn khuyến nghị: build nhanh, hỗ trợ offline (`--input full.distro`) và đóng gói kèm launcher SEA tự động cập nhật có kiểm chứng.                                                                                        |
| **GitHub Releases**         | Workflow tự động kiểm tra bản mới mỗi ngày qua [`.github/workflows/release.yml`](.github/workflows/release.yml), đóng gói 6 cấu hình Desktop và ký cố định Android APK để cập nhật trực tiếp qua **Obtainium**.               |

### Kiến trúc: Discord thường (Electron) vs Discord Phoenix (Rust + GPU)

<p align="center">
  <img src="assets/docs/compare-engines.jpg" alt="So sánh engine Electron và Native GPU" width="100%" />
</p>

```mermaid
flowchart LR
  subgraph E["Discord thường · Electron Desktop"]
    direction TB
    E1["Giao diện Web (React / JS / CSS DOM)"] --> E2["Chromium (Blink / V8) + Node.js Runtime"]
    E2 --> E3["Electron Main · GPU Helper · Audio/Video"]
    E3 --> E4["Hệ điều hành (RAM / CPU nền cao hơn)"]
  end

  subgraph P["Discord Phoenix · Rust + GPU (qua Patcher)"]
    direction TB
    P1["Giao diện Native tăng tốc GPU (GPUI / Rust)"] --> P2["Rust Core & Native Modules (+ CEF phụ nếu cần)"]
    P2 --> P3["Lớp vá Patcher: Gỡ Gate · Tắt Expiry · Mở Experiments"]
    P3 --> P4["Hệ điều hành (nhẹ hơn, mượt hơn)"]
  end
```

> **Lưu ý về kiến trúc:** Giao diện chính của Phoenix được viết lại theo hướng native tăng tốc GPU thay vì chạy toàn bộ trên Electron như Discord thường. Tuy nhiên, gói macOS vẫn đính kèm `Chromium Embedded Framework.framework` (CEF) cho một số thành phần phụ/webview khi cần.

---

## 2. So sánh Discord Phoenix (qua Patcher) với Discord thường

| Tiêu chí                    | Discord thường (Electron)                                                         | Discord Phoenix (qua Patcher)                                                                      |
| :-------------------------- | :-------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------- |
| **Kiến trúc lõi**           | Electron (Chromium + Node.js) đóng gói toàn bộ giao diện như một trình duyệt web. | Client native viết bằng Rust với render tăng tốc GPU (nhẹ hơn; CEF vẫn đi kèm cho thành phần phụ). |
| **Tài nguyên RAM / CPU**    | Tiêu thụ cao hơn khi mở nhiều server, GIF động, voice/video kéo dài.              | Tối ưu hơn đáng kể ở trạng thái chờ và khi chuyển đổi nhiều kênh liên tục.                         |
| **Độ mượt giao diện**       | Có thể khựng nhẹ trên server lớn hoặc danh sách emoji dày đặc.                    | Animation, cuộn tin nhắn và thao tác chuyển màn hình phản hồi tức thì hơn.                         |
| **Quyền truy cập**          | Công khai cho mọi tài khoản Discord.                                              | Bản gốc bị khóa theo tài khoản; Patcher **gỡ bỏ access gate** để dùng sớm.                         |
| **Thời hạn bản build**      | Không giới hạn thời gian chạy cục bộ.                                             | Bản Development gốc có bộ đếm hết hạn 14 ngày; Patcher **đã vô hiệu hóa**.                         |
| **Panel Experiments**       | Bị ẩn đối với người dùng thông thường.                                            | **Mở sẵn** trong Settings (tắt bằng `--no-experiments` hoặc bỏ chọn trên web).                     |
| **Cài song song (Android)** | Package cố định, khó cài tách biệt nhiều bản.                                     | Tùy biến package name (vd: `com.discord.phoenix`) để **cài song song** với Discord gốc.            |
| **Cơ chế cập nhật**         | Trình tự cập nhật chính thức từ Discord.                                          | Desktop CLI: **SEA Auto-Updater** có rollback; Android: cập nhật đè qua **Obtainium**.             |
| **Độ ổn định**              | Cao — kênh phát hành ổn định chính thức.                                          | Thử nghiệm — nhánh Development/Alpha có thể gặp lỗi vặt hoặc thay đổi đột ngột.                    |

---

## 3. Bốn nhóm bản vá kỹ thuật cốt lõi

Toàn bộ quá trình vá được thực hiện cục bộ trên binary tải từ máy chủ chính thức của Discord, không dùng proxy hay chỉnh sửa giao thức phía server.

1. **Gỡ Access Gate** ([`src/native/host.ts`](src/native/host.ts), [`src/android/dex.ts`](src/android/dex.ts))
    - Vá các cờ kiểm tra quyền truy cập Phoenix trong bảng cấu hình host nhị phân (`2026-11` đến `2027-03-phoenix-app-access` và biến thể `-desktop`).
    - Trên Android vá thêm lớp `PhoenixLaunch` trong DEX, giữ nguyên độ dài lệnh để không lệch nhánh nhảy.
2. **Vô hiệu hóa Build Expiry Timer** ([`src/desktop/expiry.ts`](src/desktop/expiry.ts))
    - Định vị hai nhánh kiểm tra thời hạn (14 ngày / cảnh báo 7 ngày) và ép đi theo nhánh `disabled`.
    - Hỗ trợ đầy đủ **ELF** (Linux), **PE** (Windows) và **Mach-O** (macOS) trên cả **x64** và **ARM64**.
3. **Mở sẵn panel Experiments** ([`src/desktop/experiments/settings.ts`](src/desktop/experiments/settings.ts))
    - Nhận diện jump table chứa `DESKTOP_EXPERIMENTS`, `Build Overrides` và `Developer Options` để bật hiển thị trong Settings.
    - Có script riêng [`scripts/patchExperimentSettings.ts`](scripts/patchExperimentSettings.ts) cho người đã có quyền Phoenix sẵn.
4. **Đổi nhận diện, giữ nguyên danh tính app** ([`src/desktop/brand.ts`](src/desktop/brand.ts))
    - Cập nhật tên hiển thị và icon thành **Discord Phoenix**, tắt stock updater gốc (`app-update.yml`, `delta_manifest.json`).
    - Giữ nguyên `CFBundleIdentifier`, tên executable gốc và `StartupWMClass` để không làm mất dữ liệu tài khoản.

> **Strict Mode:** Khác với bản ZIP thủ công (`--no-updater` chỉ cảnh báo nếu patch phụ lỗi), các bản managed desktop bắt buộc cả **Access Gate** lẫn **Build Expiry** phải vá thành công và vượt qua bước kiểm tra toàn vẹn trước khi kích hoạt.

---

## 4. Cấu trúc Desktop & Luồng Auto-Updater

Bản build Desktop CLI mặc định đi kèm launcher độc lập **SEA (Single Executable Application)** — không cần cài Node.js sau khi build.

```mermaid
flowchart LR
  S1["1. Manifest<br/>updates.discord.com"] --> S2["2. Tải & SHA-256<br/>full.distro"]
  S2 --> S3["3. Xác minh gốc<br/>Team ID / Authenticode"]
  S3 --> S4["4. Áp dụng bản vá<br/>Gate · Expiry · Experiments"]
  S4 --> S5["5. Branding Phoenix<br/>& tắt stock updater"]
  S5 --> S6["6. Ký lại & giữ quyền<br/>com.apple.security.*"]
  S6 --> S7["7. Xuất bản nguyên tử<br/>versions/&lt;id&gt; → active/"]
  S7 --> S8["8. Chạy & Rollback<br/>Crash &lt;10s → bản cũ"]
```

_Nếu mất mạng, sai SHA-256 hoặc chữ ký gốc không khớp → Hủy cập nhật và giữ nguyên bản đang hoạt động._

### Cấu trúc thư mục Managed & chuỗi quyền TCC trên macOS

```text
Discord Phoenix/
├── Discord Phoenix            # Launcher SEA (mở app từ đây)
├── updater.json               # Lưu Team ID / Identity ký
├── current.json               # Con trỏ bản current / previous
├── current.previous.json      # Bản dự phòng phục hồi
├── rejected.json              # Ghim bỏ qua bản lỗi
├── leases/                    # Khóa chống ghi đè khi đang chạy
├── updater.log                # Log xoay vòng (1 MB)
├── versions/<id>/             # Các bản build bất biến
└── active/Discord Phoenix.app # Đường dẫn chạy ổn định (macOS)
```

```mermaid
flowchart TB
  W["1. Outer Wrapper (/Applications/Discord Phoenix.app)<br/>macOS tccd kiểm tra quyền tại đây — cần UsageDescription + audio-input / camera"] --> L["2. SEA Launcher (~/Library/.../Discord Phoenix)<br/>Kiểm tra cập nhật, tạo lease & khởi chạy app bên trong"]
  L --> I["3. Inner App (active/Discord Phoenix.app)<br/>darwin.ts tự giữ com.apple.security.* trên app & helper"]
```

Đường dẫn mặc định khi chạy Node CLI:

- **macOS:** `~/Applications/Discord Phoenix`
- **Windows:** `%LOCALAPPDATA%\DiscordPhoenix`
- **Linux:** `${XDG_DATA_HOME:-~/.local/share}/discord-phoenix`

---

## 5. Hệ sinh thái đa nền tảng & Android (Obtainium)

<p align="center">
  <img src="assets/docs/ecosystem-devices.jpg" alt="Hệ sinh thái đa nền tảng" width="100%" />
</p>

```mermaid
flowchart LR
  A["4 Split APKs<br/>base · arch · density · lang"] --> B["Vá Native & DEX<br/>liblibdiscord_wasm_host.so / libapp.so<br/>+ PhoenixLaunch"]
  B --> C["Gộp tài nguyên<br/>editManifest() · mergeResources()<br/>com.discord.phoenix"]
  C --> D["Ký cố định<br/>ANDROID_SIGNING_KEY"]
  D --> E["GitHub Release<br/>android-&lt;version&gt; → Obtainium"]
```

### Ma trận hỗ trợ nền tảng

| Nền tảng / Kiến trúc            | Gói phát hành       | Auto-Updater | Ghi chú xác minh & ký                                                                 |
| :------------------------------ | :------------------ | :----------- | :------------------------------------------------------------------------------------ |
| macOS · Apple Silicon (`arm64`) | `.zip` (managed)    | Có (SEA)     | Xác minh Team ID `53Q6R32WPB`, giữ entitlements `com.apple.security.*`.               |
| macOS · Intel (`x64`)           | `.zip` (managed)    | Có (SEA)     | Giống macOS arm64; mặc định ký ad-hoc `-` trong CI.                                   |
| Linux · `x64` & `arm64`         | `.tar.gz` (managed) | Có (SEA)     | Xác minh qua HTTPS Discord + SHA-256 manifest + toàn vẹn file.                        |
| Windows · `x64`                 | `.zip` (managed)    | Có điều kiện | Dùng updater khi cấu hình thumbprint Authenticode; ngược lại fallback `--no-updater`. |
| Windows · `arm64`               | `.zip` (manual)     | Thủ công     | Luôn dùng `--no-updater` cho đến khi hoàn tất cổng kiểm thử SEA native.               |
| Android · `arm64_v8a`           | `.apk` (đã gộp)     | Obtainium    | Gói `com.discord.phoenix` (`xxhdpi`, `en`); đã fix lỗi đăng xuất Discord 361.4+.      |

> **Sửa lỗi đăng xuất trên Android 361.4 / 361.5+:** Rich Presence đi qua dịch vụ RPC tích hợp sẵn của Phoenix. Patcher không còn chép session token vào cache RPC cũ, khắc phục lỗi bị đăng xuất khi mở lại app ([issue #72](https://github.com/Vendicated/DiscordPhoenixPatcher/issues/72)).

---

## 6. Hướng dẫn bắt đầu nhanh

Cần cài **Node.js 26 trở lên**, sau đó chạy trong thư mục mã nguồn:

### Desktop (mặc định có Auto-Updater & Experiments)

```sh
node scripts/patchDesktop.ts
# Mở file chạy "Discord Phoenix" (hoặc "Discord Phoenix.exe") ở thư mục đầu ra.
# Bỏ Experiments: thêm --no-experiments | Xuất ZIP: --output phoenix.zip
```

Quản lý cập nhật và khôi phục:

```sh
node scripts/updateDesktop.ts --check       # Chỉ kiểm tra manifest, không tải hay mở app
node scripts/updateDesktop.ts --no-launch   # Tải & cài đặt bản mới nhưng không mở app
node scripts/updateDesktop.ts --rollback    # Quay lại và ghim bản hoạt động trước đó
```

Import bản đã patch sẵn:

```sh
node scripts/updateDesktop.ts --import "/path/to/existing/app" --import-version 2.0.102043 --trust-existing
```

Vá offline từ file `full.distro` có sẵn:

```sh
node scripts/patchDesktop.ts --input full.distro --sha256 sha256-... --output discord-phoenix --no-updater
```

### Android APK & Obtainium

```sh
node scripts/patchAndroid.ts \
  --architecture arm64_v8a \
  --density xxhdpi \
  --language en \
  --package com.discord.phoenix \
  --output phoenix.apk
```

Để tự động cập nhật trên Android, thêm `https://github.com/SmithWinter/DiscordPhoenixPatcher` vào **Obtainium** và lọc tệp theo regex: `Discord-Phoenix-android-.*\.apk`.

### Chỉ bật Experiments

```sh
node scripts/patchExperimentSettings.ts ./DiscordPhoenix.AppImage ./output
```

### Biến môi trường xác minh & ký ứng dụng

| Nền tảng    | Biến môi trường                                                                  | Mục đích                                                                                             |
| :---------- | :------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------- |
| **macOS**   | `PHOENIX_DISCORD_TEAM_ID`<br/>`PHOENIX_CODESIGN_IDENTITY`                        | Team ID tin cậy của Discord khi xác minh; chứng chỉ dùng để ký lại sau khi vá (mặc định `-` ad-hoc). |
| **Windows** | `PHOENIX_DISCORD_CERTIFICATE_THUMBPRINT`<br/>`PHOENIX_SIGNTOOL_CERTIFICATE_NAME` | Thumbprint Authenticode của Discord; chứng chỉ từ kho người dùng để ký bản đã vá.                    |
| **Android** | `ANDROID_SIGNING_KEY` (GitHub Secret)                                            | Nội dung JSON của `cli-signing-key.json` để giữ chữ ký cố định qua mọi bản phát hành.                |

### Chạy website cục bộ

```sh
pnpm dev
```

---

## 7. Lưu ý & hạn chế

- **Không phải sản phẩm chính thức của Discord:** Đây là công cụ cộng đồng; hãy cân nhắc rủi ro khi dùng nhánh Development/Alpha trên tài khoản chính.
- **Bản ZIP từ website không có Auto-Updater:** Muốn tự động cập nhật và rollback, hãy build bằng CLI hoặc tải từ GitHub Releases.
- **Quyền Micro & Camera trên macOS:** Nếu bọc thêm app wrapper bên ngoài bundle quản lý, wrapper đó phải khai báo đủ `NSMicrophoneUsageDescription`, `NSCameraUsageDescription` và entitlements `com.apple.security.device.audio-input` / `com.apple.security.device.camera`.
- **Windows ARM64:** Hiện vẫn ở chế độ cập nhật thủ công (`--no-updater`).

---

## English

> Full 6-page A4 guide with illustrations and vector architecture diagrams: **[Discord-Phoenix-Patcher-Overview-EN.pdf](docs/Discord-Phoenix-Patcher-Overview-EN.pdf)**

**Discord Phoenix Patcher** downloads official **Discord Phoenix** builds (Discord's GPU-accelerated native Rust client) from Discord's servers and patches them locally for **Desktop** (Windows, macOS, Linux) and **Android**:

- **Removes the account access gate** ([`src/native/host.ts`](src/native/host.ts), [`src/android/dex.ts`](src/android/dex.ts)) and **disables the 14-day local build expiry timer** ([`src/desktop/expiry.ts`](src/desktop/expiry.ts)).
- **Enables Experiments in Settings** by default (skip with `--no-experiments`), while preserving bundle IDs and user data ([`src/desktop/brand.ts`](src/desktop/brand.ts)).
- **Self-contained SEA Auto-Updater** on Desktop CLI (macOS `arm64`/`x64`, Linux `x64`/`arm64`, Windows `x64` when Authenticode thumbprint is set) with publisher verification, `com.apple.security.*` entitlement preservation, atomic activation, and `--rollback`.
- **Android APK & Obtainium:** merges split APKs under a custom package name (`com.discord.phoenix`), fixes the 361.4+ restart logout bug, and publishes signed releases for in-place Obtainium updates (filter: `Discord-Phoenix-android-.*\.apk`).

### Quick Start

Requires **Node.js 26+**:

```sh
# Desktop (with Auto-Updater & Experiments)
node scripts/patchDesktop.ts

# Check / update / rollback
node scripts/updateDesktop.ts --check
node scripts/updateDesktop.ts --no-launch
node scripts/updateDesktop.ts --rollback

# Android APK
node scripts/patchAndroid.ts \
  --architecture arm64_v8a \
  --density xxhdpi \
  --language en \
  --package com.discord.phoenix \
  --output phoenix.apk
```

> Browser ZIP downloads are app-only (no auto-updater). On macOS, if wrapped inside an outer launcher `.app`, that wrapper must declare `NSMicrophoneUsageDescription`, `NSCameraUsageDescription`, and `audio-input`/`camera` entitlements. Windows ARM64 is currently manual-only (`--no-updater`).
