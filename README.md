<div align="center">

<img src="apps/manager-panel/public/brand-mark.png" alt="SillyTavern Manager" width="104" height="104">

# SillyTavern Manager

**One simple app that installs, runs, backs up, updates and shares [SillyTavern](https://github.com/SillyTavern/SillyTavern) — on Windows, Android, macOS, Linux, Docker and npm.**

[![Latest release](https://img.shields.io/github/v/release/locmaymo/stm?style=flat-square&label=release&color=2563eb)](https://github.com/locmaymo/stm/releases/latest)
[![npm](https://img.shields.io/npm/v/sillytavern-manager?style=flat-square&logo=npm&logoColor=white&color=cb3837)](https://www.npmjs.com/package/sillytavern-manager)
[![Verify](https://img.shields.io/github/actions/workflow/status/locmaymo/stm/verify.yml?branch=main&style=flat-square&label=verify)](https://github.com/locmaymo/stm/actions/workflows/verify.yml)
[![Release downloads](https://img.shields.io/github/downloads/locmaymo/stm/total?style=flat-square&label=downloads&color=16a34a)](https://github.com/locmaymo/stm/releases)
[![npm downloads](https://img.shields.io/npm/dm/sillytavern-manager?style=flat-square&label=npm%20downloads&color=16a34a)](https://www.npmjs.com/package/sillytavern-manager)
[![Node.js 22+](https://img.shields.io/badge/node-%E2%89%A5%2022-5FA04E?style=flat-square&logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![License AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-8b5cf6?style=flat-square)](LICENSE)

[Website](https://stm.locmaymo.top) ·
[Documentation](https://stm.locmaymo.top/docs) ·
[Download](https://github.com/locmaymo/stm/releases/latest) ·
[npm](https://www.npmjs.com/package/sillytavern-manager) ·
[Quick start](#quick-start) ·
[Screenshots](#screenshots) ·
[Backups](#backup-and-restore) ·
[How it works](#how-it-works) ·
[Tiếng Việt](README.vi.md)

<picture><source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/en/overview-dark.webp"><img src=".github/screenshots/en/overview-light.webp" alt="SillyTavern Manager Overview screen: SillyTavern running, Use on another device, Backups and Version" width="900"></picture>

</div>

---

## What it does

SillyTavern Manager (STM) handles the technical parts of SillyTavern for you — installing, starting, stopping, updating, backing up and opening it on other devices — across three screens: **Overview**, **Data**, and **Settings**. Secondary tasks open in small sheets so the main screen stays clean. Inside SillyTavern, one draggable STM button sits at the edge to bring you **Back to STM**.

### Back up to your own cloud

Connect **Google Drive** or **Cloudflare R2** once, and your chats, characters and settings are backed up automatically — only changed files are uploaded.

- **Google Drive** is the simplest way: sign in with your Google account, no card or keys needed, using your existing free 15 GB in a hidden app folder (`drive.appdata`).
- **Cloudflare R2** offers 10 GB free with one sign-in, and **S3 storage** keys work with any S3-compatible bucket under **Other places**.
- Sign in to the same storage on a new device anytime to bring over your chats, characters and settings.

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/en/f-cloud-dark.webp"><img src=".github/screenshots/en/f-cloud-light.webp" alt="Choosing where to back up: Google Drive, Cloudflare R2, or S3 storage" width="440"></picture></p>

### Restore and move between devices safely

Whether you restore a saved copy, upload a ZIP (**Import ZIP**), move from **Termux** on Android, or tap **Bring over** when another device has newer chats, STM shows a comparison of chats, characters and size before anything changes.

- Turn on **Also keep current chats** to merge instead of replacing.
- Restoring does not overwrite your current data blindly: STM keeps the previous copy aside so you can tap **Undo** if you change your mind.
- **Download ZIP** exports a SillyTavern-compatible archive whenever you want an offline copy.

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/en/f-restore-dark.webp"><img src=".github/screenshots/en/f-restore-light.webp" alt="Restore preview comparing current data and the selected copy, with Also keep current chats and Undo support" width="480"></picture></p>

### Use SillyTavern on other devices

Open **Use on another device** to reach SillyTavern from your phone, tablet or another computer, locked by a 6-digit **PIN**:

- **Same Wi-Fi** — local address and QR code for devices at home.
- **Tailscale** — a private address that never changes across your own devices anywhere (install Tailscale on both devices with the same account).
- **Public link** — a Cloudflare Tunnel link for any device with nothing to install; optionally connect Cloudflare for a **Fixed link** (`sillytavern.<you>.workers.dev`) that never changes.
- **Sign out all devices** revokes every active SillyTavern session at once.

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/en/f-link-dark.webp"><img src=".github/screenshots/en/f-link-light.webp" alt="Use on another device: Same Wi-Fi, Tailscale, Public link, Fixed link and PIN" width="480"></picture></p>

### Safe SillyTavern updates

Open **Version** to pick any official SillyTavern release from GitHub (or the Release / Staging branches).

- When disk space allows, STM prepares the new version beside the running one — **SillyTavern stays usable** until the quick switch.
- If the new version fails to start with your data, STM automatically rolls back to your previous version.

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/en/f-versions-dark.webp"><img src=".github/screenshots/en/f-versions-light.webp" alt="SillyTavern version sheet listing official releases" width="440"></picture></p>

### Reply notifications and chat bubbles

Turn on **Notify when AI finishes replying** to get an alert when a character finishes answering — on Android, Windows desktop, or a browser (including iPhone Home Screen). On Android 11 and later, replies can open as floating **chat bubbles** over other apps.

<p align="center"><img src=".github/promo/bubbles-en.webp" alt="Android chat bubbles floating over the home screen with character replies" width="340"></p>

### Free, open source, and private

- **Free forever** under the AGPL-3.0 license — no subscription, no account with this project.
- **Official SillyTavern** downloaded directly from GitHub without altering its files.
- **Nothing sent back to the project.** STM has no telemetry and runs no server that stores your chats, characters, prompts or API keys.

### Also included

| | |
| --- | --- |
| **Profiles** | Switch between separate SillyTavern data sets from **Data → Profile**, each with its own backups. |
| **Proxy** | Paste a proxy address (`ip:port`, `user:pass@ip:port`, `ip:port:user:pass`, or URL) in **Settings → Proxy** for SillyTavern's AI requests. |
| **`config.yaml` editor** | Edit SillyTavern's `config.yaml` directly in **Settings** with live syntax checking. |
| **Save memory** | Skips local backup archives on low-disk or in-memory hosts and trims regenerable files during restores when space is tight. |
| **Keep STM awake** | Periodically checks STM's own address so idle containers or power-saving modes do not put it to sleep. |
| **Live logs** | Filter **All**, **Errors**, **SillyTavern**, or **STM** logs in **Settings → Logs** and copy them in one click. |
| **Language & theme** | English and Vietnamese, light and dark theme, desktop and mobile layouts. |
| **Smart storage** | Automatically enables character lazy loading for very large libraries, and stages files on local disk when the data directory sits on slow network storage. |

## Quick start

| Platform | Start here |
| --- | --- |
| **Windows** | [Download the Windows app](#windows) — Node.js, npm, Git and `cloudflared` included |
| **Android** | [Install the Android app](#android) from the APK, or [run in Termux](#android-termux) |
| **macOS** | [Run from source](#macos) |
| **Linux / VPS** | [Run the Unix launcher](#linux-and-vps) |
| **Docker / hosted** | [Build and run the container](#docker-and-hosted-platforms) |
| **npm** | [Run with npx or global install](#npm) |

On the **Windows** and **Android** apps, STM opens directly without asking for a password. On **server, Docker, Linux, macOS, Termux, and npm** installs, the first visit asks you to **Set a password**. Next, press **Get started** to install the latest SillyTavern, or **I already have data** to connect Google Drive, import a ZIP, or move from Termux.

<details id="windows">
<summary><b>Windows — desktop app</b></summary>

1. Open the [latest GitHub release](https://github.com/locmaymo/stm/releases/latest) and download `SillyTavernManager-windows-x64-vX.Y.Z-setup.exe` (and its `.sha256` checksum to verify).
2. Run the installer. If Windows SmartScreen warns about an unrecognized app, click **More info** then **Run anyway**.
3. Open **SillyTavern Manager** from the Start Menu or Desktop shortcut.

The app opens straight into STM without asking for a password. Closing the window hides it to the system tray so SillyTavern and your links keep running, with desktop notifications when a character replies. Right-click the tray icon to open the manager, open SillyTavern, toggle **Start with Windows**, restart, or choose **Quit SillyTavern Manager** to shut everything down cleanly.

Node.js, npm, Git and `cloudflared` are bundled, with no administrator rights needed. App files (`%LOCALAPPDATA%\Programs\SillyTavernManager`) and user data (`%LOCALAPPDATA%\SillyTavernManager`) stay separate.

</details>

<details id="android">
<summary><b>Android — standalone app (APK)</b></summary>

Works on 64-bit Android 7+ phones with no Termux and no terminal commands.

1. Download `SillyTavernManager-android-arm64-v8a-vX.Y.Z.apk` from the [latest GitHub release](https://github.com/locmaymo/stm/releases/latest) and install it.
2. Open **ST Manager**. First launch unpacks the bundled runtime (Node.js, npm, Git and `cloudflared`) and asks for background and notification permissions so Android keeps SillyTavern alive with the screen off.
3. STM opens directly with no password prompt. Tap **Get started**, or **I already have data** to restore from Google Drive, a ZIP file, or **Termux** (Termux stays untouched).

To stop everything completely, tap **Stop** on the foreground notification. Data lives inside the app, so connect cloud backups before uninstalling.

</details>

<details id="android-termux">
<summary><b>Android — Termux</b></summary>

Install [Termux from F-Droid](https://f-droid.org/packages/com.termux/) (do not use the old Play Store build).

**1. Install (once):**

```bash
pkg update -y
pkg upgrade -y
pkg install -y git nodejs-lts
git clone https://github.com/locmaymo/stm.git
cd stm
npm ci
```

If Termux pauses to ask about config files with `(Y/I/N/O/D/Z) [default=N] ?`, press **Enter** each time to keep the default **N**.

<p align="center"><img src=".github/screenshots/termux/pkg-prompt.webp" width="340" alt="Termux config file prompt ending in (Y/I/N/O/D/Z) [default=N] ?"></p>

**2. Start:**

```bash
cd stm
npm start
```

Open `http://127.0.0.1:7860` in your browser. Press **Ctrl+C** in Termux to stop.

<p align="center"><img src=".github/screenshots/termux/start.webp" width="340" alt="Termux showing ST Manager local and Wi-Fi addresses"></p>

Data is stored at `$PREFIX/var/sillytavern-manager`. When you turn on a public link, STM automatically installs Termux's `cloudflared` (or uses `proot` if needed) over HTTP/2.

</details>

<details id="macos">
<summary><b>macOS — from source</b></summary>

Install Homebrew and Node.js 22+, then run:

```bash
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
brew install git node
git clone https://github.com/locmaymo/stm.git
cd stm
npm ci
node deploy/linux/launcher.mjs
```

Open `http://127.0.0.1:7860`. Press <kbd>Ctrl</kbd>+<kbd>C</kbd> to stop. Data lives under `~/.local/share/sillytavern-manager`.

</details>

<details id="linux-and-vps">
<summary><b>Linux and VPS</b></summary>

With Node.js 22+ and Git installed:

```bash
git clone https://github.com/locmaymo/stm.git
cd stm
npm ci
node deploy/linux/launcher.mjs
```

Data lives under `$XDG_DATA_HOME/sillytavern-manager` (or `~/.local/share/sillytavern-manager`). Keep port `7860` behind your firewall; share SillyTavern through **Use on another device** instead of exposing the manager port directly.

</details>

<details id="docker-and-hosted-platforms">
<summary><b>Docker and hosted platforms</b></summary>

Build and run with durable storage:

```bash
git clone https://github.com/locmaymo/stm.git
cd stm
docker build -f deploy/docker/Dockerfile -t sillytavern-manager .
docker run --rm -p 7860:7860 -v sillytavern-manager-data:/data -e STM_ADMIN_PASSWORD='choose-a-long-password' sillytavern-manager
```

Open `http://127.0.0.1:7860`. On a hosted container platform, expose port `7860`, set `STM_ADMIN_PASSWORD` as a secret, and mount durable storage at `/data`.

- **Ports:** listens on `PORT` when a host announces one, and steps over occupied default ports (`7860`, `8001`, `8002`) unless pinned with `STM_PORT` or `STM_ACCESS_PORT`.
- **Network:** switches `cloudflared` from QUIC to HTTP/2 automatically if outbound UDP is blocked (or set `STM_TUNNEL_PROTOCOL=http2`).
- **Ephemeral disks:** warns if `/data` is on temporary storage. With all four `STM_R2_*` variables set in the host environment, an empty profile restores the newest cloud recovery point automatically on startup.

</details>

<details id="npm">
<summary><b>npm</b></summary>

Requires Node.js 22+:

```bash
npx sillytavern-manager
```

Or install globally (`npm install --global sillytavern-manager` then `sillytavern-manager`). Windows users should prefer the desktop installer (`-setup.exe`), which bundles Node.js, Git and `cloudflared`.

</details>

### Passwords, PINs, and password reset

- **Windows & Android apps:** Open directly with no manager password. If you later enable **Settings → Open STM remotely** or want browser access, set a password in **Settings → Password** (you can remove it again from the app).
- **Server / Docker / Linux / macOS / Termux / npm:** Protected by the manager password set on first visit (6–256 characters).
- **SillyTavern PIN:** Set a 6-digit **PIN** in **Use on another device** to lock SillyTavern for other devices. Changing the PIN or tapping **Sign out all devices** signs out every connected device.
- **Forgot your manager password?** Reset it from the server without losing chats or settings:
  1. On the sign-in screen, choose **Forgot password?**. STM writes a one-time code to the server logs; enter it with a new password; **or**
  2. Set `STM_RESET_PASSWORD` to a new password (6–256 characters) and restart STM; **or**
  3. Create `state/reset-password.txt` inside your STM data directory with the new password on a single line, and restart STM (the file is deleted automatically once applied).

## Screenshots

All screenshots follow your system theme (light or dark).

<table>
<tr>
<td width="50%" valign="top"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/en/data-dark.webp"><img src=".github/screenshots/en/data-light.webp" alt="Data screen with cloud backup, Import/Download ZIP and saved copies"></picture></td>
<td width="50%" valign="top"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/en/settings-dark.webp"><img src=".github/screenshots/en/settings-light.webp" alt="Settings screen for SillyTavern and STM"></picture></td>
</tr>
<tr>
<td><b>Data</b> — cloud backup, ZIP import/export, profiles and saved copies.</td>
<td><b>Settings</b> — SillyTavern version, proxy, <code>config.yaml</code>, remote STM and security.</td>
</tr>
<tr>
<td valign="top"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/en/sign-in-dark.webp"><img src=".github/screenshots/en/sign-in-light.webp" alt="STM sign-in screen for server and browser access"></picture></td>
<td valign="top"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/en/f-logs-dark.webp"><img src=".github/screenshots/en/f-logs-light.webp" alt="Live Logs screen with All, Errors, SillyTavern and STM filters"></picture></td>
</tr>
<tr>
<td><b>Sign in</b> — password gate for server, Docker, npm and remote browser access.</td>
<td><b>Logs</b> — filterable live logs for SillyTavern and STM.</td>
</tr>
</table>

<table>
<tr>
<td width="33%" valign="top"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/en/overview-mobile-dark.webp"><img src=".github/screenshots/en/overview-mobile-light.webp" alt="Overview screen on mobile"></picture></td>
<td width="33%" valign="top"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/en/data-mobile-dark.webp"><img src=".github/screenshots/en/data-mobile-light.webp" alt="Data screen on mobile"></picture></td>
<td width="33%" valign="top"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/en/settings-mobile-dark.webp"><img src=".github/screenshots/en/settings-mobile-light.webp" alt="Settings screen on mobile"></picture></td>
</tr>
<tr><td colspan="3" align="center"><b>On mobile</b> — the same three screens with bottom navigation.</td></tr>
</table>

## Backup and restore

STM creates automatic local backups when data changes (keeping the newest copy by default; set `STM_LOCAL_BACKUPS` to keep more) and exports or imports SillyTavern-compatible ZIP files anytime. Restoring a saved copy or tapping **Bring over** for another device stages the files and keeps your previous data on disk so **Undo** in **Data → Saved copies** switches straight back (kept up to 7 days).

- **Google Drive:** Click **Connect Google Drive** on **Data**. STM requests only its hidden app folder (`drive.appdata`), stores only a user-readable refresh token locally, and uploads directly to Google. Disconnecting can optionally **Also delete backups on Google Drive**.
- **Cloudflare R2 & S3:** Click **Other places → Cloudflare R2** (creates/reuses `sillytavern-manager-backup`, requires enabling free R2 once in Cloudflare's dashboard) or **S3 storage** for any S3-compatible bucket with access keys.

### Save memory

<a id="saver-mode"></a>

On low-disk machines (under 5 GiB free at startup) or containers that keep files in RAM, **Settings → Save memory** turns on automatically (or lock it with `STM_SAVER=1` / `STM_SAVER=0`). It skips local ZIP copies, uses your cloud backup as the safety copy before restores, streams incoming data straight into the profile, and offers **Skip extra files** (thumbnails, caches, extension git history) when space is tight.

### Start over

**Settings → Start over** erases all local STM data on this device — SillyTavern, profiles, local backups, connections, PIN and password — while leaving backups in Google Drive or Cloudflare R2 untouched.

## How it works

STM uses three ports; SillyTavern itself stays on `127.0.0.1` and is never exposed directly:

```mermaid
flowchart LR
  subgraph machine["Your machine"]
    M["STM Panel :7860"]
    G["Access Gateway :8001"]
    S["SillyTavern :8002 · localhost"]
    M --> S
    G --> S
  end
  A["Same Wi-Fi / Tailscale"] -- PIN --> G
  B["Public link / Fixed link"] -- Tunnel + PIN --> G
  C["Remote STM (optional)"] -- Password --> M
```

| Port | Service | Who can reach it |
| --- | --- | --- |
| `7860` | STM panel | This device (and remotely only when **Open STM remotely** is on with a password) |
| `8001` | Access gateway | **Same Wi-Fi**, **Tailscale**, or **Public link**, after entering the 6-digit **PIN** |
| `8002` | SillyTavern | Localhost only |

**Data directories** (separate from the app folder): Windows `%LOCALAPPDATA%\SillyTavernManager` · macOS/Linux `$XDG_DATA_HOME/sillytavern-manager` or `~/.local/share/sillytavern-manager` · Termux `$PREFIX/var/sillytavern-manager` · Docker `/data`.

**Fixed links & Keep STM awake:** Connecting Cloudflare deploys small Workers (`sillytavern.<you>.workers.dev` and `stm.<you>.workers.dev`) that follow your tunnel URL and fall back to the direct tunnel address if daily free Worker quota runs low. **Settings → Keep STM awake** periodically checks STM's own address (never through Cloudflare Workers) so idle hosts do not put it to sleep.

## Configuration

Everything can be set in the UI. For unattended or server installs, these environment variables are read at startup from the environment or `.env` (see [`.env.example`](.env.example)):

| Variable | Purpose |
| --- | --- |
| `STM_ADMIN_PASSWORD` | Sets the initial manager password on first start |
| `STM_RESET_PASSWORD` | Resets a forgotten manager password on startup and signs out existing sessions |
| `STM_HOST` | Bind address (`127.0.0.1` locally; `0.0.0.0` in Docker/containers) |
| `STM_PORT` · `STM_ACCESS_PORT` | Pin the panel port (`7860`) and access gateway port (`8001`) |
| `STM_SILLYTAVERN_HEAP_MB` | Memory limit (MB) for SillyTavern's Node process (Android defaults to half of RAM, up to 4096 MB) |
| `STM_SAVER` | `1` or `0` locks [Save memory](#saver-mode) |
| `STM_STORAGE_IN_MEMORY` | `1` or `0` overrides in-memory filesystem detection (`tmpfs`/`ramfs`) |
| `STM_PUBLIC_ORIGIN` | External URL behind a reverse proxy that rewrites `Host` |
| `STM_TUNNEL_PROTOCOL` | `http2` skips QUIC probing on networks that block outbound UDP |
| `STM_LOCAL_BACKUPS` | Number of automatic local backups to keep (default `1`, max `50`) |
| `STM_R2_ENDPOINT` · `STM_R2_BUCKET` · `STM_R2_ACCESS_KEY_ID` · `STM_R2_SECRET_ACCESS_KEY` | S3/R2 bucket settings; setting all four enables backups automatically on first start |
| `STM_CLOUDFLARE_OAUTH_CLIENT_ID` · `STM_CLOUDFLARE_OAUTH_REDIRECT_URI` · `STM_CLOUDFLARE_OAUTH_SCOPES` | Custom Cloudflare OAuth client (empty client ID disables Cloudflare sign-in) |
| `STM_GOOGLE_CLIENT_ID` · `STM_GOOGLE_BROKER_URL` · `STM_GOOGLE_REDIRECT_URI` | Custom Google OAuth client and token broker (empty client ID disables Google Drive sign-in) |

## Updating

| Platform | How to update |
| --- | --- |
| **Windows / Android app** | Tap **Update** on **Overview**, or install the latest release from [GitHub Releases](https://github.com/locmaymo/stm/releases/latest) over the existing app. |
| **Termux** | Stop with **Ctrl+C**, then run `cd stm && git pull && npm ci && npm start`. |
| **macOS / Linux** | Stop the process, then run `git pull --ff-only`, `npm ci`, and start the launcher again. |
| **Docker** | Rebuild the image and start a new container with the same `/data` volume. |
| **npm** | Run `npx sillytavern-manager@latest` or `npm install --global sillytavern-manager@latest`. |

## Terms and privacy

See the [Terms of Use](https://stm.locmaymo.top/terms), [Disclaimer](https://stm.locmaymo.top/disclaimer), [Privacy Notice](https://stm.locmaymo.top/privacy) and [Notices](https://stm.locmaymo.top/notices) (also bundled offline in **Settings → About and terms** and [`packages/legal`](packages/legal)).

STM is not affiliated with SillyTavern. It sends no telemetry and stores none of your data. When you connect Google Drive, OAuth code exchange and token refresh pass through the project's stateless token broker ([`deploy/oauth-relay`](deploy/oauth-relay)), which keeps and logs no tokens; backup files go directly from your device to Google.

## Development

Requirements: Node.js 22+, npm 11+ (plus PowerShell 7+ / .NET SDK for Windows builds, JDK 17 / Android SDK for Android builds).

```bash
npm ci
npm run panel:dev      # panel with hot reload
npm run manager:start  # manager server
npm run verify         # encoding gate, secret gate, lint, typecheck, tests
```

### Repository layout

| Path | Contents |
| --- | --- |
| `apps/manager-server` | HTTP API, sessions, access gateway, job runner |
| `apps/manager-panel` | React panel served at port `7860` |
| `apps/site` | Static project website (`stm.locmaymo.top`) |
| `packages/sillytavern-runtime` | Installing, safe updating and running SillyTavern |
| `packages/backup` · `packages/r2` | ZIP archives, atomic swap restores & undo · Google Drive, R2 and S3 backups |
| `packages/cloudflare` · `packages/tunnel` | Cloudflare OAuth, Workers and usage · `cloudflared` |
| `packages/profiles` · `packages/config` | Data profiles & local vault · `config.yaml` editing |
| `packages/instrumentation` · `packages/legal` | Reply observer for notifications · Terms, Disclaimer, Privacy and Notices |
| `packages/platform` · `packages/contracts` · `packages/ui` | Per-OS paths & Tailscale detection · shared types · English and Vietnamese locales |
| `deploy/` · `packaging/` | Docker, Linux, Termux, OAuth relay · Windows, Android, npm and release notes |

Read [`AGENTS.md`](AGENTS.md) before opening a pull request: files must be UTF-8 without BOM and NFC-normalized, English is the canonical locale, and `npm run verify` must pass.

## License

Copyright (C) 2026 locmaymo. SillyTavern Manager is free software under the [GNU Affero General Public License version 3](LICENSE) (`AGPL-3.0-only`), applying to every version including releases published before `LICENSE` was added. Third-party dependencies keep their own licenses ([THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)). The SillyTavern Vietnam (STVN) logo and third-party marks described there are not covered by the AGPL-3.0.
