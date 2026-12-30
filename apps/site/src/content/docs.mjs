import { ISSUES, RELEASES, REPOSITORY, UPSTREAM } from './strings.mjs';

/**
 * The documentation, in both languages.
 *
 * Written as blocks rather than markup so both languages keep the exact same
 * shape. Commands live in `snippets.mjs` and are referenced by name.
 */

const p = (...items) => items.map((body) => ({ type: 'p', body }));
const code = (snippet, caption) => ({ type: 'code', snippet, ...(caption ? { caption } : {}) });
const note = (tone, body) => ({ type: 'note', tone, body });

export const docs = {
  en: {
    title: 'Documentation',
    description: 'Install, run, share, back up and troubleshoot SillyTavern Manager on Windows, Android, macOS, Linux, Docker and npm.',
    heading: 'Documentation',
    lede: 'How to install, use and back up SillyTavern Manager. Start with your device; technical options are at the bottom.',
    tocLabel: 'On this page',
    sections: [
      {
        id: 'start',
        icon: 'info',
        title: 'Before you begin',
        blocks: [
          ...p(
            `SillyTavern Manager (STM) installs, runs, shares and backs up [SillyTavern](${UPSTREAM}) on your own device or server. It is an independent project; SillyTavern is always downloaded straight from its official GitHub repository.`,
            'You need a machine you control, about 2 GB of free disk space for SillyTavern and its dependencies, and an internet connection for the first install. After that, STM runs offline except for cloud backups and the AI providers SillyTavern talks to.',
          ),
          {
            type: 'table',
            columns: ['Platform', 'What you need', 'Guide'],
            rows: [
              ['Windows 10 or 11', 'Nothing. Node.js, npm and Git are bundled.', '[Windows](#windows)'],
              ['Android 7+ (app)', 'Nothing. Install the APK.', '[Android app](#android)'],
              ['Android 7+ (Termux)', 'Termux from F-Droid', '[Termux](#termux)'],
              ['macOS 13+', 'Homebrew and Node.js 22+', '[macOS](#macos)'],
              ['Linux or VPS', 'Node.js 22+ and git', '[Linux](#linux)'],
              ['Docker', 'Docker and a volume for `/data`', '[Docker](#docker)'],
              ['Any Node 22+ host', 'npm 11+', '[npm](#npm)'],
            ],
          },
          note('info', 'STM uses three ports: `7860` for STM, `8002` for SillyTavern and `8001` for the access gateway. If a port is busy, see [Troubleshooting](#trouble).'),
        ],
      },
      {
        id: 'install',
        icon: 'download',
        title: 'Installing',
        blocks: p('The Windows and Android apps open straight into STM with no password needed. Browser, server, Docker and npm installs ask you to set a password once.'),
        subsections: [
          {
            id: 'windows',
            title: 'Windows',
            blocks: [
              {
                type: 'steps',
                items: [
                  `Press **Download** on [the home page](/), or download \`SillyTavernManager-windows-x64-vX.Y.Z-setup.exe\` from the [latest release](${RELEASES}).`,
                  'Run the installer. If Windows SmartScreen warns about an unrecognized app, click **More info** and **Run anyway**.',
                  'Finish setup. It installs into `%LOCALAPPDATA%\\Programs\\SillyTavernManager` without administrator rights and creates Start Menu and Desktop shortcuts.',
                  'Open **SillyTavern Manager**. It opens straight into STM without asking for a password.',
                ],
              },
              ...p(
                'Closing the window hides STM to the system tray so SillyTavern, backups and remote links keep running, and desktop notifications alert you when a character replies. Right-click the tray icon to open STM, open SillyTavern, open it in your browser, start with Windows, or quit cleanly.',
                'To update, tap **Update** on the notice in Overview or run the new installer over the old one. Your data stays untouched.',
              ),
              note('good', 'Your data lives in `%LOCALAPPDATA%\\SillyTavernManager`, separate from the app folder, so updating never touches profiles, backups or settings.'),
              note('warn', 'Release builds are not code-signed, so SmartScreen warnings are expected. You can verify the installer against the `.sha256` file on the release page.'),
            ],
          },
          {
            id: 'android',
            title: 'Android: the app',
            blocks: [
              ...p('The easiest way on a phone. Everything SillyTavern needs is inside one app — no Termux and no commands. Works on 64-bit Android 7 or newer.'),
              {
                type: 'steps',
                items: [
                  `Open [the home page](/) on your phone and tap **Download for Android**, or download \`SillyTavernManager-android-arm64-v8a-vX.Y.Z.apk\` from the [latest release](${RELEASES}).`,
                  'Open the APK. Allow your browser to install apps when asked, then tap **Install**. If Play Protect flags it because it is not on the Play Store, choose **Install anyway**.',
                  'Open **ST Manager**. The first launch unpacks the bundled runtime (about a minute).',
                  'Allow notifications on Android 13+ so STM can stay running in the background.',
                  'STM opens straight away without asking for a password. Tap **Get started** to install SillyTavern, or **I already have data** to bring in existing data.',
                ],
              },
              ...p(
                'STM keeps running when you leave the app so SillyTavern stays reachable. Tap **Stop** on its notification to shut it down.',
                'To update, tap **Update** on the notice in Overview or install the new APK over the old one. Your data stays untouched.',
              ),
              { type: 'step', id: 'android-from-termux', title: 'Moving over from Termux' },
              ...p(
                'On first run, tap **I already have data** and choose **Termux**. Android’s folder picker opens: open its menu, choose **Termux**, tap **Use this folder**, then **Allow**. STM copies your chats, characters and settings in while leaving Termux untouched, and keeps your previous data so you can undo.',
              ),
              { type: 'step', id: 'android-bubbles', title: 'Chat bubbles' },
              ...p('On Android 11 and later, character replies can appear as floating chat bubbles over other apps so you can reply without switching. Turn **Notify when AI finishes replying** on or off in **Settings**. If bubbles are turned off in Android settings, Settings shows a button to open them.'),
              note('warn', 'Uninstalling the app deletes local data inside it. Connect [Google Drive](#google-drive) or [Cloudflare R2](#cloudflare) so your chats stay safe.'),
            ],
          },
          {
            id: 'termux',
            title: 'Android: Termux',
            blocks: [
              ...p(
                'Prefer Termux? Install [Termux from F-Droid](https://f-droid.org/packages/com.termux/). **Do not use the old Play Store build**: its package manager no longer works.',
                'Run these commands once:',
              ),
              code('termuxInstall'),
              ...p('During the first update, Termux may ask `(Y/I/N/O/D/Z) [default=N] ?` about settings files. Press **Enter** each time to keep the safe default (**N**) until the `$` prompt returns.'),
              {
                type: 'photo',
                name: 'pkg-prompt',
                alt: 'Termux asking about bash.bashrc and profile during the first update, each ending in (Y/I/N/O/D/Z) [default=N] ?',
                caption: 'Press Enter at each settings prompt.',
              },
              { type: 'step', id: 'android-start', title: 'Start STM' },
              code('termuxStart'),
              ...p('When the address box appears, open `http://127.0.0.1:7860` in your browser. The second address is for other devices on the same Wi-Fi.'),
              {
                type: 'photo',
                name: 'start',
                alt: 'Termux after npm start: the ST Manager box with the address on this phone and on this Wi-Fi',
                caption: 'Leave Termux open while using SillyTavern; press **Ctrl+C** to stop.',
              },
              { type: 'step', id: 'android-update', title: 'Update STM' },
              ...p('Stop with **Ctrl+C**, then run:'),
              code('termuxUpdate'),
              note('good', 'Termux stores data at `$PREFIX/var/sillytavern-manager`, outside the repository, so `git pull` never touches it.'),
            ],
          },
          {
            id: 'macos',
            title: 'macOS',
            blocks: [
              ...p('Paste into Terminal (skip the first line if Homebrew is already installed):'),
              code('macosInstall'),
              ...p('Open `http://127.0.0.1:7860`. Stop with **Ctrl+C**, and start again later with:'),
              code('macosStart'),
              note('info', 'Data lives in `~/.local/share/sillytavern-manager`. Works natively on Apple Silicon and Intel Macs.'),
            ],
          },
          {
            id: 'linux',
            title: 'Linux and VPS',
            blocks: [
              ...p('With Node.js 22+ and git installed:'),
              code('linuxInstall'),
              ...p(
                'Data lives in `$XDG_DATA_HOME/sillytavern-manager` (or `~/.local/share/sillytavern-manager`).',
                'To start automatically after reboot, save `/etc/systemd/system/sillytavern-manager@.service`:',
              ),
              code('linuxService'),
              code('linuxServiceEnable'),
              note('warn', 'Keep port `7860` behind your firewall. Share SillyTavern through **Use on another device** rather than exposing port `7860` directly.'),
            ],
          },
          {
            id: 'docker',
            title: 'Docker and container hosts',
            blocks: [
              ...p('Build the image and run it with durable storage at `/data`:'),
              code('dockerBuild'),
              code('dockerRun'),
              ...p(
                'Open `http://127.0.0.1:7860`. On a container host, expose port `7860`, mount persistent storage at `/data`, and pass `STM_ADMIN_PASSWORD` as a secret.',
              ),
              note('warn', 'Never put passwords in a Dockerfile or git. `STM_ADMIN_PASSWORD` is read once on first start to create the password without a browser.'),
            ],
          },
          {
            id: 'npm',
            title: 'npm',
            blocks: [
              ...p('With Node.js 22 or newer:'),
              code('npmRun'),
              ...p('Or install globally:'),
              code('npmGlobal'),
              note('info', 'On Windows, prefer the desktop installer (`-setup.exe`), which bundles Node.js and runs without a password.'),
            ],
          },
        ],
      },
      {
        id: 'first-run',
        icon: 'lock',
        title: 'First run and passwords',
        blocks: [
          ...p(
            '**Windows and Android apps** open straight into STM without asking for a password. Tap **Get started** to install the latest SillyTavern (which opens on its own when ready), or **I already have data** to bring in chats from **Google Drive**, a **ZIP file**, or **Termux** (Android). You only need an STM password if you later turn on **Open STM remotely** in Settings, and you can remove it again from the app.',
            '**Server, Docker, npm and browser installs** ask you to set an STM password (6 to 256 characters) on the first screen before installing SillyTavern.',
          ),
          { type: 'shot', name: 'sign-in', alt: 'The sign-in screen for browser and server installations of STM' },
          note('warn', 'Your STM password and your SillyTavern **PIN** are separate. The STM password opens STM in a browser; the 6-digit PIN opens SillyTavern from other devices.'),
          { type: 'step', id: 'reset-password', title: 'Forgot your STM password?' },
          ...p('On a server, Docker or npm install, you can reset the password directly from the machine running STM. Your chats and settings stay untouched, and all existing browser sessions are signed out:'),
          {
            type: 'list',
            items: [
              '**Environment variable:** set `STM_RESET_PASSWORD` to a new password (6 to 256 characters) and restart STM. STM remembers the applied reset so leaving the variable set will not overwrite a password you change later.',
              '**Reset file:** write the new password as a single line in `state/reset-password.txt` inside your STM data directory and restart STM. STM applies the new password and deletes the file automatically.',
            ],
          },
        ],
      },
      {
        id: 'daily',
        icon: 'terminal',
        title: 'Using STM day to day',
        blocks: [
          ...p(
            'STM has three screens: **Overview**, **Data** and **Settings**. Everything else opens in a sheet.',
            'On **Overview**, press **Open SillyTavern**, **Start** or **Stop**. Below it are three quick rows: **Use on another device**, **Backups** and **Version**. Timely notices (such as a newer copy on another device or an STM update) appear at the top when needed.',
            '**Open SillyTavern** shows SillyTavern full-screen inside STM, already signed in, with a single draggable STM button (**Back to STM**) so you can switch back without reloading your chat.',
          ),
          { type: 'shot', name: 'overview', alt: 'The Overview screen showing SillyTavern running, Open SillyTavern, Stop, and rows for Use on another device, Backups and Version' },
          ...p(
            '**Updating or switching SillyTavern:** tap **Version** on Overview (or in Settings) to pick any official release or branch. When disk space allows, STM prepares the new version alongside the running one so SillyTavern stays usable, takes a safety copy, pauses briefly to switch, and automatically goes back to your previous version if the new one fails to start with your data.',
            '**Logs:** open **Settings → Logs** (or **View logs** if SillyTavern stops with an error). Filter by **All**, **Errors**, **SillyTavern** or **STM**, load older lines, or tap **Copy all**.',
          ),
          { type: 'shot', name: 'f-logs', alt: 'The Logs screen with filter buttons for All, Errors, SillyTavern and STM' },
          note('info', 'Closing a browser tab does not stop SillyTavern. STM keeps running until you stop it in the app, tray icon, terminal or service.'),
        ],
      },
      {
        id: 'share',
        icon: 'shield',
        title: 'Use on another device',
        blocks: [
          ...p('SillyTavern itself stays on `127.0.0.1`. Other devices connect through the **access gateway** on port `8001`, locked by a 6-digit **PIN**. They reach only SillyTavern, never STM.'),
          { type: 'ports', caption: 'Same Wi-Fi, Tailscale and Public link all pass through the PIN-locked access gateway to SillyTavern.' },
          ...p('Open **Overview → Use on another device** and pick any combination of three ways:'),
          {
            type: 'list',
            items: [
              '**Same Wi-Fi:** fastest option for devices at home. Nothing leaves your local network.',
              '**Tailscale:** a private address that never changes and works anywhere. Install Tailscale on both devices and sign in to the same account.',
              '**Public link:** a Cloudflare Quick Tunnel (`trycloudflare.com`) that opens on any device with nothing to install; the link changes each time you turn it on. Connect a free Cloudflare account to add a **Fixed link** (`workers.dev`) that never changes — useful for bookmarks, iPhone Home Screen and browser notifications, though slightly slower because of the extra hop.',
            ],
          },
          {
            type: 'steps',
            items: [
              'Tap **PIN** to set a 6-digit code (trivially guessable PINs are rejected, or tap **Random PIN**). Turning on any sharing switch prompts for a PIN automatically if none is set.',
              'Turn on **Same Wi-Fi**, **Tailscale**, or **Public link**.',
              'Copy the address or scan the QR code on your other device, then enter the PIN once.',
            ],
          },
          note('warn', 'After five wrong PIN attempts, that address is locked out with increasing cooldowns (plus a global ceiling across addresses). Changing the PIN or tapping **Sign out all devices** signs out every other device immediately.'),
          note('good', 'Anyone with the link and PIN can open SillyTavern only — they cannot reach STM settings, backups or logs.'),
        ],
      },
      {
        id: 'backups',
        icon: 'archive',
        title: 'Backups and restores',
        blocks: [
          ...p('The **Data** screen holds your cloud backup, ZIP import and export, profiles and **Saved copies**. **Google Drive** and **Cloudflare R2** are both first-class options; Google Drive is the simplest to set up.'),
          { type: 'shot', name: 'data', alt: 'The Data screen showing cloud backup status, Import ZIP, Download ZIP and Saved copies' },
        ],
        subsections: [
          {
            id: 'google-drive',
            title: 'Google Drive (simplest)',
            blocks: [
              ...p(
                'On **Data**, tap **Connect Google Drive** and sign in. STM stores recovery points in a **hidden app folder (`drive.appdata`)** in your own Google Drive, separate from your personal files. STM cannot see or touch anything else in your Drive.',
                'Space comes from your Google account (15 GB free, shared with Gmail and Photos). After the first backup, only changed files are uploaded.',
                'Tap the destination card and press **Disconnect** to stop auto-backups on this device. Your copies remain in Drive unless you switch on **Also delete backups on Google Drive** (available when no other device uses it). You can also revoke access at `myaccount.google.com/permissions` or clear hidden data in Google Drive under **Settings → Manage apps**.',
              ),
              note('info', 'Because Google requires the app’s client secret at sign-in and token refresh, those two token requests pass through a small token service on this site, which stores and logs nothing. Backup files go straight from your device to Google Drive.'),
            ],
          },
          {
            id: 'cloudflare',
            title: 'Cloudflare R2 and S3 storage',
            blocks: [
              ...p(
                'Equal to Google Drive and gives you a separate 10 GB free tier. On **Data**, tap **Other places → Cloudflare R2** (or **Connect Cloudflare R2**), sign in, and STM creates a `sillytavern-manager-backup` bucket (and an optional Worker for faster transfers) inside your own Cloudflare account.',
                'Prefer manual keys or another S3-compatible host? Choose **Other places → S3 storage** and enter the endpoint, bucket, access key and secret key.',
                'Tapping **Disconnect** stops backups on this device while leaving your bucket and files intact.',
              ),
              note('info', 'Only a refresh token is saved locally in a file readable by your user alone. Backups upload straight from your device to your bucket.'),
              note('warn', 'Cloudflare charges for R2 usage above its free tier. Set limits and billing alerts in your Cloudflare dashboard.'),
            ],
          },
          {
            id: 'local-backups',
            title: 'ZIP files and local copies',
            blocks: [
              ...p(
                '**Download ZIP** creates a SillyTavern-compatible ZIP (leaving out thumbnails, caches, vectors, `.git` and `node_modules`). **Import ZIP** accepts ZIPs from STM or SillyTavern.',
                'Outside **Save memory** mode, STM also keeps automatic local backup copies on disk (`STM_LOCAL_BACKUPS` controls how many automatic copies to keep, 1 by default).',
              ),
            ],
          },
          {
            id: 'restore',
            title: 'Restoring and undo',
            blocks: [
              {
                type: 'steps',
                items: [
                  'Tap any entry in **Saved copies**, tap **Bring over** when another device has newer chats, or choose **Import ZIP**.',
                  'Check the preview: STM compares **Now** and **This copy** (chats, characters, size) and warns about any files that would be removed.',
                  'Optional: turn on **Also keep current chats** to merge instead of replacing — no messages are lost, and a chat edited on both devices becomes two chats.',
                  'Tap **Use this copy**. STM keeps your previous data aside so you can tap **Undo** if you change your mind.',
                ],
              },
              { type: 'shot', name: 'f-restore', alt: 'The restore preview sheet comparing current data and the selected copy, with Also keep current chats and Use this copy' },
              note('good', 'Restoring or bringing over a copy from another device never destroys your previous copy without a way back: tap **Undo** in the confirmation toast or at the top of **Saved copies** (or backed up to cloud first when Save memory is on).'),
            ],
          },
          {
            id: 'saver',
            title: 'Save memory',
            blocks: [
              ...p(
                'On devices with less than 5 GiB of free disk space at startup, or container hosts that keep files in memory, **Save memory** turns on automatically. STM skips local backup copies and writes restores straight into place.',
                'If a restore is still too large, the preview sheet offers **Skip extra files** (thumbnails, caches and extension history) while keeping your chats, characters and settings. Toggle it in **Settings → Save memory** or lock it with `STM_SAVER=1` / `STM_SAVER=0`.',
              ),
              note('warn', 'Connect Google Drive or Cloudflare R2 before relying on Save memory, since no local backup copy is kept on the device.'),
            ],
          },
          {
            id: 'machine',
            title: 'Using multiple devices',
            blocks: [
              ...p(
                'Connect the same Google Drive or Cloudflare R2 account on each device. Each device backs up its own changes automatically — and pushes changes quickly after a reply, when switching away, or when closing.',
                'When another device has newer chats, a notice on **Overview** offers **Bring over** with the full comparison preview and **Undo** safety net. On a brand-new device with an empty profile, STM restores the newest copy automatically and installs the SillyTavern version you were running.',
              ),
            ],
          },
        ],
      },
      {
        id: 'profiles',
        icon: 'layers',
        title: 'Profiles',
        blocks: [
          ...p('A profile is a separate set of SillyTavern characters, chats and settings. Tap **Profile** at the top of **Data** to create a **New profile** or switch between profiles.'),
        ],
      },
      {
        id: 'notifications',
        icon: 'bell',
        title: 'Reply notifications',
        blocks: [
          ...p(
            'STM can notify you when an AI character finishes replying so you can switch apps or lock your screen while waiting. Turn on **Notify when AI finishes replying** in **Settings**.',
          ),
          { type: 'step', id: 'reply-notifications', title: 'How it works on each device' },
          {
            type: 'list',
            items: [
              '**Android app:** native notifications and [chat bubbles](#android-bubbles) (Android 11+).',
              '**Windows app:** native desktop notifications with character avatars while STM runs in the system tray.',
              '**Browsers and iPhone/iPad:** open SillyTavern through an HTTPS link (such as the **Fixed link**). On iPhone and iPad, add SillyTavern to the Home Screen from Safari’s Share menu first. You can also toggle notifications or hide message previews from SillyTavern’s wand menu (**Reply notifications**).',
            ],
          },
          note('info', 'Browser push notifications are encrypted on your machine before going to your browser’s push service, and subscriptions are cleared whenever you change the PIN or sign out all devices.'),
        ],
      },
      {
        id: 'settings',
        icon: 'sliders',
        title: 'Settings',
        blocks: [
          ...p('The **Settings** screen is grouped into three sections:'),
          { type: 'shot', name: 'settings', alt: 'The Settings screen showing SillyTavern, STM and Other groups' },
          {
            type: 'table',
            columns: ['Group', 'What you can change'],
            rows: [
              ['**SillyTavern**', '**Version** (switch releases), **Start when STM opens**, **Proxy** (paste http, https, socks4 or socks5 in any format), and **config.yaml** (edit all advanced SillyTavern options with live syntax checks). STM also enables lazy character loading automatically for large profiles.'],
              ['**STM**', '**Notify when AI finishes replying**, **Light theme**, **Language** (English / Tiếng Việt), **Open STM remotely** (opens a remote STM link; requires a password), **Password** (change, or remove on Windows/Android apps), **Sign out**, **Save memory**, and **Keep STM awake** (shown on remote servers so idle hosts do not put STM to sleep).'],
              ['**Other**', '**Logs**, **Cloudflare → Disconnect** (when connected for fixed links only), **About and terms**, and **Start over** (erases local data on this device; cloud backups stay safe).'],
            ],
          },
          note('warn', 'Editing `config.yaml` directly checks YAML syntax before saving, but an invalid SillyTavern setting can still stop SillyTavern from starting. Check **Logs** if that happens.'),
        ],
      },
      {
        id: 'update',
        icon: 'download',
        title: 'Updating',
        blocks: [
          {
            type: 'table',
            columns: ['Platform', 'How to update STM'],
            rows: [
              ['Windows', 'Tap **Update** on the notice in Overview, or run the new `-setup.exe` installer over the existing one.'],
              ['Android app', 'Tap **Update** on the notice in Overview, or install the new APK over the old one.'],
              ['Termux', 'Stop with **Ctrl+C**, then run `cd stm`, `git pull`, `npm ci`, `npm start`.'],
              ['macOS, Linux', 'Stop STM, run `git pull --ff-only`, `npm ci`, and start again.'],
              ['Docker', 'Rebuild the image and start a new container with the same `/data` volume.'],
              ['npm', 'Run `npm install --global sillytavern-manager@latest` or `npx sillytavern-manager`.'],
            ],
          },
          code('sourceUpdate', 'From a source checkout, with STM stopped'),
          ...p('SillyTavern itself updates from **Overview → Version**: STM prepares the new version alongside the running one and automatically reverts if startup fails.'),
          note('good', 'Your data directory is always separate from the app directory. Updating STM never removes profiles, backups, logs or settings.'),
        ],
      },
      {
        id: 'env',
        icon: 'server',
        title: 'Environment variables',
        blocks: [
          ...p('For servers, Docker and unattended setups. Read at startup from the environment or `.env`.'),
          {
            type: 'table',
            columns: ['Variable', 'What it does'],
            rows: [
              ['`STM_ADMIN_PASSWORD`', 'Creates the STM password on first start without a browser'],
              ['`STM_RESET_PASSWORD`', 'Resets a forgotten STM password at startup and ends all sessions (applied once per value; alternative: `state/reset-password.txt`)'],
              ['`STM_HOST`', 'Bind address (`127.0.0.1` by default; `0.0.0.0` in Docker/containers)'],
              ['`STM_DATA_DIR`', 'Directory for profiles, backups, state and logs'],
              ['`STM_PORT` · `STM_ACCESS_PORT`', 'Pin the STM port (`7860`) or access gateway port (`8001`). Unset, STM uses `PORT` if provided or steps over busy ports'],
              ['`STM_SAVER`', '`1` or `0` locks [Save memory](#saver)'],
              ['`STM_STORAGE_IN_MEMORY`', '`1` or `0` says whether files live in memory (auto-detected from `/proc/mounts` and `K_SERVICE`)'],
              ['`STM_PUBLIC_ORIGIN`', 'External URL behind a reverse proxy; also used by **Keep STM awake**'],
              ['`STM_TUNNEL_PROTOCOL`', '`http2` skips QUIC on networks blocking UDP'],
              ['`STM_OPEN_BROWSER`', '`0` stops STM from opening a browser at start'],
              ['`STM_LOCAL_BACKUPS`', 'Number of automatic local ZIP copies to keep (default `1`)'],
              ['`STM_CLOUDFLARED_PATH`', 'Path to a custom `cloudflared` binary'],
              ['`STM_R2_ENDPOINT` · `STM_R2_BUCKET` · `STM_R2_ACCESS_KEY_ID` · `STM_R2_SECRET_ACCESS_KEY`', 'S3/R2 keys set via environment; with all four set, cloud backups start enabled'],
              ['`STM_CLOUDFLARE_OAUTH_CLIENT_ID` · `STM_GOOGLE_CLIENT_ID`', 'Use your own OAuth client ID, or set empty to turn off OAuth sign-in'],
            ],
          },
        ],
      },
      {
        id: 'trouble',
        icon: 'warn',
        title: 'When something goes wrong',
        blocks: [
          ...p('Check **Settings → Logs** first (filter by **Errors** or **SillyTavern**). Most errors are explained there directly.'),
          {
            type: 'table',
            columns: ['Problem', 'Common cause and fix'],
            rows: [
              ['STM will not open', 'Port `7860` is held by another program or STM stopped. Check the terminal/tray and the port.'],
              ['Install fails during `npm ci`', 'No internet, blocked proxy, or low disk space. Read the error in **Logs**.'],
              ['SillyTavern fails to start', 'Usually a bad `config.yaml` edit or out-of-memory error. Open **Settings → config.yaml** or **Logs** to check.'],
              ['Public link will not open', '`cloudflared` is missing or UDP is blocked (try `STM_TUNNEL_PROTOCOL=http2`). **Same Wi-Fi** and **Tailscale** still work.'],
              ['Another device cannot connect', 'Sharing switch is off, devices are on different networks, or Tailscale is not signed into the same account on both devices.'],
              ['PIN locked out', 'Five wrong tries trigger a cooldown for that address. Wait briefly, or change the PIN in **Use on another device**.'],
              ['Forgot STM password', 'Use `STM_RESET_PASSWORD` or `state/reset-password.txt` on the host; see [Forgot your STM password?](#reset-password).'],
            ],
          },
          code('portCheck', 'Check what holds a port on Linux, macOS or Termux'),
          code('portCheckWindows', 'Check on Windows'),
          ...p(`Still stuck? Open an issue at [${ISSUES.replace('https://', '')}](${ISSUES}) with your platform, the STM version from **Settings → About and terms**, and the relevant lines from **Logs** (remove API keys and links first).`),
        ],
      },
      {
        id: 'privacy-brief',
        icon: 'lock',
        title: 'Privacy, briefly',
        blocks: [
          ...p(
            'STM has no user account, keeps no copy of your data, and sends no telemetry or usage data back to the project. Your chats, characters, prompts, settings, backups and API keys stay on your devices and in your own Google Drive or Cloudflare account if you connect one.',
            'If you connect Google Drive, OAuth token exchange passes through a small token service on this site to attach the client secret; it stores and logs nothing, and backup files go straight to Google Drive.',
            'Read the full [Privacy Notice](/privacy), [Terms of Use](/terms) and [Disclaimer](/disclaimer), or inspect the AGPL-3.0 source at [' + REPOSITORY.replace('https://', '') + '](' + REPOSITORY + ').',
          ),
        ],
      },
    ],
  },
  vi: {
    title: 'Tài liệu hướng dẫn',
    description: 'Cài đặt, chạy, chia sẻ, sao lưu và xử lý sự cố SillyTavern Manager trên Windows, Android, macOS, Linux, Docker và npm.',
    heading: 'Tài liệu hướng dẫn',
    lede: 'Cách cài đặt, dùng và sao lưu SillyTavern Manager. Hãy bắt đầu từ mục cho thiết bị của bạn; phần kỹ thuật nằm ở cuối trang.',
    tocLabel: 'Trong trang này',
    sections: [
      {
        id: 'start',
        icon: 'info',
        title: 'Trước khi bắt đầu',
        blocks: [
          ...p(
            `SillyTavern Manager (STM) giúp bạn cài đặt, chạy, chia sẻ và sao lưu [SillyTavern](${UPSTREAM}) ngay trên máy hoặc máy chủ của chính bạn. Đây là dự án độc lập; SillyTavern luôn được tải thẳng từ GitHub chính thức của nó.`,
            'Bạn cần một máy do bạn kiểm soát, khoảng 2 GB dung lượng trống cho SillyTavern cùng các gói phụ thuộc, và kết nối mạng cho lần cài đầu tiên. Sau đó STM chạy được ngoại tuyến, trừ phần sao lưu đám mây và nhà cung cấp AI mà SillyTavern gọi tới.',
          ),
          {
            type: 'table',
            columns: ['Nền tảng', 'Cần chuẩn bị', 'Hướng dẫn'],
            rows: [
              ['Windows 10 hoặc 11', 'Không cần gì. Node.js, npm và Git đã có sẵn.', '[Windows](#windows)'],
              ['Android 7+ (ứng dụng)', 'Không cần gì. Cài tệp APK.', '[Ứng dụng Android](#android)'],
              ['Android 7+ (Termux)', 'Termux từ F-Droid', '[Termux](#termux)'],
              ['macOS 13+', 'Homebrew và Node.js 22+', '[macOS](#macos)'],
              ['Linux hoặc VPS', 'Node.js 22+ và git', '[Linux](#linux)'],
              ['Docker', 'Docker và một volume gắn vào `/data`', '[Docker](#docker)'],
              ['Máy có sẵn Node 22+', 'npm 11+', '[npm](#npm)'],
            ],
          },
          note('info', 'STM dùng ba cổng: `7860` cho STM, `8002` cho SillyTavern và `8001` cho cổng truy cập. Nếu cổng bị chiếm, xem mục [Khi có trục trặc](#trouble).'),
        ],
      },
      {
        id: 'install',
        icon: 'download',
        title: 'Cài đặt',
        blocks: p('App Windows và app Android mở thẳng vào STM, không hỏi mật khẩu. Bản chạy trên trình duyệt, máy chủ, Docker hay npm sẽ hỏi bạn đặt mật khẩu một lần.'),
        subsections: [
          {
            id: 'windows',
            title: 'Windows',
            blocks: [
              {
                type: 'steps',
                items: [
                  `Bấm **Tải cho Windows** ở [trang chủ](/), hoặc tải \`SillyTavernManager-windows-x64-vX.Y.Z-setup.exe\` từ [bản phát hành mới nhất](${RELEASES}).`,
                  'Chạy bộ cài. Nếu Windows SmartScreen cảnh báo ứng dụng lạ, bấm **More info** rồi bấm **Run anyway**.',
                  'Hoàn tất cài đặt. Bộ cài chép vào `%LOCALAPPDATA%\\Programs\\SillyTavernManager`, không đòi quyền quản trị viên và tự tạo lối tắt ở Start Menu và Desktop.',
                  'Mở **SillyTavern Manager**. App mở thẳng vào STM mà không hỏi mật khẩu.',
                ],
              },
              ...p(
                'Khi đóng cửa sổ, app thu gọn xuống khay hệ thống để SillyTavern, sao lưu và các link vẫn chạy nền, đồng thời thông báo trên màn hình khi nhân vật trả lời xong. Bấm chuột phải biểu tượng ở khay hệ thống để mở lại STM, mở SillyTavern, mở trong trình duyệt, bật khởi động cùng Windows hoặc thoát hẳn.',
                'Khi có bản mới, bấm **Cập nhật** trên thông báo ở Tổng quan hoặc chạy bộ cài mới đè lên bản cũ. Dữ liệu vẫn giữ nguyên.',
              ),
              note('good', 'Dữ liệu nằm ở `%LOCALAPPDATA%\\SillyTavernManager`, tách riêng với thư mục ứng dụng nên cập nhật không bao giờ đụng tới hồ sơ, bản sao lưu hay cài đặt.'),
              note('warn', 'Bản phát hành không ký mã nên cảnh báo SmartScreen là bình thường. Bạn có thể kiểm tra tệp `.sha256` kèm theo trên trang phát hành.'),
            ],
          },
          {
            id: 'android',
            title: 'Android: ứng dụng',
            blocks: [
              ...p('Cách dễ nhất trên điện thoại. Mọi thứ SillyTavern cần đều gói sẵn trong một app — không cần Termux, không phải gõ lệnh. Chạy trên điện thoại Android 64-bit từ Android 7 trở lên.'),
              {
                type: 'steps',
                items: [
                  `Mở [trang chủ](/) trên điện thoại và bấm **Tải cho Android**, hoặc tải \`SillyTavernManager-android-arm64-v8a-vX.Y.Z.apk\` từ [bản phát hành mới nhất](${RELEASES}).`,
                  'Mở tệp APK. Cho phép trình duyệt cài ứng dụng khi được hỏi rồi bấm **Cài đặt**. Nếu Play Protect cảnh báo vì app không ở trên Play Store, chọn **Vẫn cài đặt**.',
                  'Mở **ST Manager**. Lần mở đầu giải nén môi trường chạy sẵn (mất khoảng một phút).',
                  'Trên Android 13 trở lên, cho phép thông báo để STM chạy nền ổn định.',
                  'App mở thẳng vào STM mà không hỏi mật khẩu. Bấm **Bắt đầu** để cài SillyTavern, hoặc **Tôi đã có dữ liệu** nếu bạn muốn chuyển dữ liệu sẵn có vào.',
                ],
              },
              ...p(
                'STM vẫn chạy nền khi bạn chuyển sang app khác để SillyTavern luôn sẵn sàng. Muốn tắt hẳn, bấm **Dừng** trên thanh thông báo của app.',
                'Khi có bản mới, bấm **Cập nhật** trên thông báo ở Tổng quan hoặc cài tệp APK mới đè lên bản cũ. Dữ liệu vẫn giữ nguyên.',
              ),
              { type: 'step', id: 'android-from-termux', title: 'Chuyển sang từ Termux' },
              ...p(
                'Ở màn hình đầu tiên, bấm **Tôi đã có dữ liệu** rồi chọn **Termux**. Trình chọn thư mục của Android sẽ mở: mở menu, chọn **Termux**, bấm **Sử dụng thư mục này** rồi **Cho phép**. STM chép chat, nhân vật và cài đặt sang, giữ nguyên bản trong Termux và giữ lại bản cũ để hoàn tác.',
              ),
              { type: 'step', id: 'android-bubbles', title: 'Bong bóng chat' },
              ...p('Trên Android 11 trở lên, tin trả lời của nhân vật có thể nổi thành bong bóng chat trên các ứng dụng khác để bạn trả lời ngay. Bật hoặc tắt **Báo khi AI trả lời xong** trong **Thiết lập**. Nếu bong bóng đang tắt trong cài đặt Android, màn hình Thiết lập sẽ có nút mở nhanh phần cài đặt đó.'),
              note('warn', 'Gỡ ứng dụng sẽ xoá dữ liệu lưu trong máy. Hãy nối [Google Drive](#google-drive) hoặc [Cloudflare R2](#cloudflare) để giữ chat an toàn.'),
            ],
          },
          {
            id: 'termux',
            title: 'Android: Termux',
            blocks: [
              ...p(
                'Muốn chạy trong Termux? Hãy cài [Termux từ F-Droid](https://f-droid.org/packages/com.termux/). **Không dùng bản cũ trên Play Store**: trình quản lý gói của bản đó không còn hoạt động.',
                'Chạy các lệnh sau một lần:',
              ),
              code('termuxInstall'),
              ...p('Trong lần cập nhật đầu, Termux có thể dừng hỏi `(Y/I/N/O/D/Z) [default=N] ?` về tệp cấu hình. Cứ bấm **Enter** mỗi lần để giữ mặc định an toàn (**N**) cho đến khi dấu nhắc `$` hiện lại.'),
              {
                type: 'photo',
                name: 'pkg-prompt',
                alt: 'Termux hỏi về bash.bashrc và profile trong lần cập nhật đầu, mỗi câu kết thúc bằng (Y/I/N/O/D/Z) [default=N] ?',
                caption: 'Bấm Enter ở mỗi câu hỏi cấu hình.',
              },
              { type: 'step', id: 'android-start', title: 'Bật STM' },
              code('termuxStart'),
              ...p('Khi khung địa chỉ hiện ra, mở `http://127.0.0.1:7860` trên trình duyệt. Địa chỉ thứ hai dành cho các máy khác chung Wi-Fi.'),
              {
                type: 'photo',
                name: 'start',
                alt: 'Termux sau lệnh npm start: khung ST Manager với địa chỉ trên điện thoại này và trên Wi-Fi này',
                caption: 'Giữ Termux mở khi dùng SillyTavern; bấm **Ctrl+C** để dừng.',
              },
              { type: 'step', id: 'android-update', title: 'Cập nhật STM' },
              ...p('Dừng bằng **Ctrl+C**, rồi chạy:'),
              code('termuxUpdate'),
              note('good', 'Termux lưu dữ liệu tại `$PREFIX/var/sillytavern-manager`, nằm ngoài thư mục mã nguồn nên `git pull` không đụng tới.'),
            ],
          },
          {
            id: 'macos',
            title: 'macOS',
            blocks: [
              ...p('Dán vào Terminal (bỏ dòng đầu nếu đã có Homebrew):'),
              code('macosInstall'),
              ...p('Mở `http://127.0.0.1:7860`. Dừng bằng **Ctrl+C**, lần sau chạy lại bằng:'),
              code('macosStart'),
              note('info', 'Dữ liệu nằm tại `~/.local/share/sillytavern-manager`. Chạy trực tiếp trên cả Mac chip Apple và Intel.'),
            ],
          },
          {
            id: 'linux',
            title: 'Linux và VPS',
            blocks: [
              ...p('Khi đã có Node.js 22+ và git:'),
              code('linuxInstall'),
              ...p(
                'Dữ liệu nằm ở `$XDG_DATA_HOME/sillytavern-manager` (hoặc `~/.local/share/sillytavern-manager`).',
                'Muốn tự chạy sau khi khởi động lại máy, lưu tệp `/etc/systemd/system/sillytavern-manager@.service`:',
              ),
              code('linuxService'),
              code('linuxServiceEnable'),
              note('warn', 'Giữ cổng `7860` sau tường lửa. Hãy chia sẻ SillyTavern qua mục **Dùng ở máy khác** thay vì mở thẳng cổng `7860` ra ngoài.'),
            ],
          },
          {
            id: 'docker',
            title: 'Docker và máy chủ container',
            blocks: [
              ...p('Dựng image và chạy kèm volume bền tại `/data`:'),
              code('dockerBuild'),
              code('dockerRun'),
              ...p(
                'Mở `http://127.0.0.1:7860`. Trên máy chủ container, mở cổng `7860`, gắn lưu trữ bền vào `/data` và truyền `STM_ADMIN_PASSWORD` qua biến bí mật.',
              ),
              note('warn', 'Không ghi mật khẩu vào Dockerfile hay commit lên git. `STM_ADMIN_PASSWORD` chỉ đọc một lần ở lần chạy đầu để tạo mật khẩu không cần trình duyệt.'),
            ],
          },
          {
            id: 'npm',
            title: 'npm',
            blocks: [
              ...p('Trên máy đã cài Node.js 22 trở lên:'),
              code('npmRun'),
              ...p('Hoặc cài toàn cục:'),
              code('npmGlobal'),
              note('info', 'Trên Windows, nên dùng bộ cài đặt (`-setup.exe`) vì đã có sẵn Node.js và mở dùng thẳng không hỏi mật khẩu.'),
            ],
          },
        ],
      },
      {
        id: 'first-run',
        icon: 'lock',
        title: 'Lần chạy đầu và mật khẩu',
        blocks: [
          ...p(
            '**Trên app Windows và Android**, STM mở thẳng mà không hỏi mật khẩu. Bạn chỉ cần bấm **Bắt đầu** để cài SillyTavern mới nhất (xong sẽ tự mở), hoặc bấm **Tôi đã có dữ liệu** để lấy dữ liệu từ **Google Drive**, **Tệp ZIP** hay **Termux** (Android). Bạn chỉ cần đặt mật khẩu STM nếu về sau bật **Mở STM từ xa** trong Thiết lập, và có thể bỏ mật khẩu lại từ app.',
            '**Trên máy chủ, Docker, npm và trình duyệt**, màn hình đầu tiên yêu cầu bạn đặt mật khẩu STM (từ 6 đến 256 ký tự) trước khi cài SillyTavern.',
          ),
          { type: 'shot', name: 'sign-in', alt: 'Màn hình đăng nhập STM trên bản trình duyệt và máy chủ' },
          note('warn', 'Mật khẩu STM và **Mã PIN** của SillyTavern là hai thứ riêng biệt. Mật khẩu STM dùng để mở STM từ trình duyệt; mã PIN 6 số dùng để máy khác vào SillyTavern.'),
          { type: 'step', id: 'reset-password', title: 'Quên mật khẩu STM?' },
          ...p('Trên bản máy chủ, Docker hay npm, bạn đặt lại mật khẩu trực tiếp từ chính máy chủ đang chạy STM. Chat và cài đặt giữ nguyên, còn mọi phiên đăng nhập cũ sẽ tự đăng xuất:'),
          {
            type: 'list',
            items: [
              '**Dùng biến môi trường:** đặt `STM_RESET_PASSWORD` bằng mật khẩu mới (6 đến 256 ký tự) rồi khởi động lại STM. STM nhớ lần đặt lại đó nên nếu bạn quên xoá biến môi trường, mật khẩu đổi về sau vẫn không bị ghi đè.',
              '**Dùng tệp đặt lại:** ghi mật khẩu mới vào đúng một dòng trong tệp `state/reset-password.txt` bên trong thư mục dữ liệu STM rồi khởi động lại. STM áp dụng mật khẩu mới và tự xoá tệp này.',
            ],
          },
        ],
      },
      {
        id: 'daily',
        icon: 'terminal',
        title: 'Dùng hằng ngày',
        blocks: [
          ...p(
            'STM chỉ có ba màn hình: **Tổng quan**, **Dữ liệu** và **Thiết lập**. Mọi việc phụ đều mở trong bảng nhỏ.',
            'Ở **Tổng quan**, bạn bấm **Mở SillyTavern**, **Chạy** hoặc **Dừng**. Bên dưới là ba mục chính: **Dùng ở máy khác**, **Sao lưu** và **Phiên bản**. Khi có thông báo quan trọng (như máy khác có bản mới hơn hoặc có bản STM mới), thẻ thông báo sẽ hiện ở trên cùng.',
            '**Mở SillyTavern** mở SillyTavern toàn màn hình ngay trong STM, đã đăng nhập sẵn, kèm một nút tròn kéo đi được (**Về STM**) để quay lại mà không làm tải lại đoạn chat.',
          ),
          { type: 'shot', name: 'overview', alt: 'Màn hình Tổng quan với trạng thái SillyTavern đang chạy, nút Mở SillyTavern, Dừng và các mục Dùng ở máy khác, Sao lưu, Phiên bản' },
          ...p(
            '**Cập nhật hoặc đổi phiên bản SillyTavern:** bấm **Phiên bản** ở Tổng quan (hoặc trong Thiết lập) để chọn bản phát hành hay nhánh chính thức bất kỳ. Khi ổ đĩa đủ chỗ, STM chuẩn bị sẵn bản mới bên cạnh bản đang chạy để SillyTavern vẫn dùng được, chép bản an toàn, dừng ngắn để chuyển, và tự quay về bản cũ nếu bản mới không khởi động được với dữ liệu của bạn.',
            '**Nhật ký:** mở **Thiết lập → Nhật ký** (hoặc bấm **Xem nhật ký** khi có lỗi). Bạn có thể lọc **Tất cả**, **Lỗi**, **SillyTavern**, **STM**, bấm **Xem cũ hơn** hoặc **Chép hết**.',
          ),
          { type: 'shot', name: 'f-logs', alt: 'Màn hình Nhật ký với các bộ lọc Tất cả, Lỗi, SillyTavern và STM' },
          note('info', 'Đóng thẻ trình duyệt không làm dừng SillyTavern. STM vẫn chạy cho đến khi bạn dừng trong app, khay hệ thống, dòng lệnh hoặc dịch vụ.'),
        ],
      },
      {
        id: 'share',
        icon: 'shield',
        title: 'Dùng ở máy khác',
        blocks: [
          ...p('Bản thân SillyTavern luôn chỉ lắng nghe nội bộ (`127.0.0.1`). Máy khác kết nối qua **cổng truy cập** ở cổng `8001` và phải nhập **Mã PIN** 6 số. Họ chỉ mở được SillyTavern, không vào được STM.'),
          { type: 'ports', caption: 'Cùng Wi-Fi, Tailscale và Link công khai đều đi qua cổng truy cập khoá bằng mã PIN tới SillyTavern.' },
          ...p('Vào **Tổng quan → Dùng ở máy khác** và bật một hoặc nhiều cách sau:'),
          {
            type: 'list',
            items: [
              '**Cùng Wi-Fi:** nhanh nhất cho máy trong nhà, không có gì rời khỏi mạng nội bộ.',
              '**Tailscale:** địa chỉ riêng tư, không bao giờ đổi và dùng được ở bất cứ đâu. Cài Tailscale trên cả hai máy rồi đăng nhập cùng một tài khoản.',
              '**Link công khai:** dùng Cloudflare Quick Tunnel (`trycloudflare.com`), máy lạ không cần cài gì; link đổi mỗi lần bật lại. Nối tài khoản Cloudflare miễn phí để có thêm **Link cố định** (`workers.dev`) không bao giờ đổi — tiện để thêm vào Màn hình chính iPhone và nhận thông báo trình duyệt, dù chậm hơn một chút vì đi thêm một chặng.',
            ],
          },
          {
            type: 'steps',
            items: [
              'Bấm **Mã PIN** để đặt mã 6 số (mã quá dễ đoán sẽ bị từ chối, hoặc bấm **Tạo mã ngẫu nhiên**). Nếu chưa đặt, bật bất kỳ công tắc chia sẻ nào cũng sẽ hỏi đặt mã PIN trước.',
              'Bật **Cùng Wi-Fi**, **Tailscale**, hoặc **Link công khai**.',
              'Chép địa chỉ hoặc quét mã QR trên máy kia rồi nhập mã PIN một lần.',
            ],
          },
          note('warn', 'Nhập sai mã PIN 5 lần liên tiếp sẽ tạm khoá địa chỉ đó với thời gian chờ tăng dần (kèm ngưỡng chống thử sai diện rộng). Đổi mã PIN hoặc bấm **Đăng xuất mọi máy** sẽ đăng xuất mọi máy khác ngay lập tức.'),
          note('good', 'Người có link và mã PIN chỉ vào được SillyTavern — không thể chạm tới thiết lập, sao lưu hay nhật ký của STM.'),
        ],
      },
      {
        id: 'backups',
        icon: 'archive',
        title: 'Sao lưu và khôi phục',
        blocks: [
          ...p('Trang **Dữ liệu** quản lý sao lưu đám mây, nhập/tải tệp ZIP, hồ sơ và **Bản đã lưu**. **Google Drive** và **Cloudflare R2** đều được hỗ trợ ngang nhau; trong đó Google Drive là cách đơn giản nhất.'),
          { type: 'shot', name: 'data', alt: 'Màn hình Dữ liệu với trạng thái sao lưu đám mây, nút Nhập ZIP, Tải ZIP về và Bản đã lưu' },
        ],
        subsections: [
          {
            id: 'google-drive',
            title: 'Google Drive (đơn giản nhất)',
            blocks: [
              ...p(
                'Trên trang **Dữ liệu**, bấm **Nối Google Drive** rồi đăng nhập. STM lưu bản sao trong **thư mục ẩn riêng của ứng dụng (`drive.appdata`)** trên chính Drive của bạn, tách biệt với tệp cá nhân. STM không thấy và không đụng tới tệp nào khác trên Drive.',
                'Dung lượng lấy từ tài khoản Google của bạn (15 GB miễn phí, dùng chung với Gmail và Google Ảnh). Sau lần đầu, STM chỉ gửi các tệp có thay đổi.',
                'Bấm vào tên nơi lưu rồi chọn **Ngắt** để dừng tự sao lưu trên máy này. Các bản sao vẫn còn trên Drive trừ khi bạn bật **Xoá luôn bản sao trên Google Drive** (chỉ hiện khi không có máy nào khác dùng chung). Bạn cũng có thể tự gỡ quyền tại `myaccount.google.com/permissions` hoặc xoá dữ liệu ẩn trong Google Drive ở **Cài đặt → Quản lý ứng dụng**.',
              ),
              note('info', 'Vì Google yêu cầu mã bí mật của ứng dụng khi đăng nhập và làm mới phiên, hai bước lấy token đó đi qua dịch vụ nhỏ trên trang web này và không bị lưu hay ghi nhật ký. Các tệp sao lưu đi thẳng từ máy bạn lên Google Drive.'),
            ],
          },
          {
            id: 'cloudflare',
            title: 'Cloudflare R2 và kho S3',
            blocks: [
              ...p(
                'Ngang hàng với Google Drive và có gói 10 GB miễn phí riêng. Trên trang **Dữ liệu**, bấm **Nơi khác → Cloudflare R2** (hoặc **Nối Cloudflare R2**), đăng nhập một lần là STM tự tạo kho `sillytavern-manager-backup` (và tuỳ chọn một Worker để truyền nhanh hơn) trong chính tài khoản Cloudflare của bạn.',
                'Muốn nhập khoá thủ công hoặc dùng dịch vụ chuẩn S3 khác? Chọn **Nơi khác → Kho S3** rồi điền địa chỉ kho, tên kho, Access key và Secret key.',
                'Bấm **Ngắt** sẽ dừng sao lưu trên máy này và giữ nguyên kho cùng các bản sao trên đám mây.',
              ),
              note('info', 'Chỉ refresh token được lưu trên máy trong tệp chỉ tài khoản hệ thống của bạn đọc được. Bản sao lưu đi thẳng từ máy bạn lên kho của bạn.'),
              note('warn', 'Vượt hạn mức miễn phí của R2 thì Cloudflare sẽ tính phí. Hãy tự đặt giới hạn và cảnh báo trong bảng điều khiển Cloudflare.'),
            ],
          },
          {
            id: 'local-backups',
            title: 'Tệp ZIP và bản sao trên máy',
            blocks: [
              ...p(
                '**Tải ZIP về** xuất ra tệp ZIP tương thích trực tiếp với SillyTavern (bỏ qua ảnh thu nhỏ, bộ nhớ đệm, vector, `.git` và `node_modules`). **Nhập ZIP** đọc được cả tệp ZIP từ STM lẫn SillyTavern.',
                'Khi không bật **Tiết kiệm bộ nhớ**, STM cũng tự giữ bản sao lưu cục bộ trên ổ đĩa (biến `STM_LOCAL_BACKUPS` chỉnh số bản tự động giữ lại, mặc định là 1).',
              ),
            ],
          },
          {
            id: 'restore',
            title: 'Khôi phục và hoàn tác',
            blocks: [
              {
                type: 'steps',
                items: [
                  'Chọn một mục trong **Bản đã lưu**, bấm **Lấy về** khi máy khác có chat mới hơn, hoặc bấm **Nhập ZIP**.',
                  'Xem bảng so sánh **Đang có** và **Bản này** (số chat, nhân vật, dung lượng) cùng cảnh báo các tệp sẽ bị bỏ đi.',
                  'Tuỳ chọn: bật **Giữ thêm chat đang có** để gộp thay vì thay thế — không mất tin nhắn nào, đoạn chat được sửa ở cả hai máy sẽ thành hai đoạn chat.',
                  'Bấm **Dùng bản này**. STM giữ lại bản cũ của bạn để bạn bấm **Hoàn tác** bất cứ lúc nào nếu đổi ý.',
                ],
              },
              { type: 'shot', name: 'f-restore', alt: 'Bảng xem trước khi khôi phục so sánh Đang có và Bản này, có công tắc Giữ thêm chat đang có và nút Dùng bản này' },
              note('good', 'Khôi phục hay lấy bản từ máy khác không xoá mất đường lui: bạn luôn có nút **Hoàn tác** ngay ở thông báo xác nhận và đầu danh sách **Bản đã lưu** (hoặc tự sao lưu lên đám mây trước khi bật Tiết kiệm bộ nhớ).'),
            ],
          },
          {
            id: 'saver',
            title: 'Tiết kiệm bộ nhớ',
            blocks: [
              ...p(
                'Trên máy còn dưới 5 GiB dung lượng trống lúc khởi động, hoặc máy chủ container giữ tệp trong bộ nhớ, **Tiết kiệm bộ nhớ** sẽ tự bật. STM không giữ bản sao phụ trên máy và ghi bản khôi phục thẳng vào chỗ.',
                'Nếu máy vẫn thiếu chỗ, bảng xem trước sẽ hiện tuỳ chọn **Bỏ tệp rác** (ảnh thu nhỏ, bộ nhớ đệm, tệp phụ) mà vẫn giữ đủ chat, nhân vật và cài đặt. Có thể bật tắt ở **Thiết lập → Tiết kiệm bộ nhớ**, hoặc chốt bằng `STM_SAVER=1` / `STM_SAVER=0`.',
              ),
              note('warn', 'Hãy nối Google Drive hoặc Cloudflare R2 trước khi dựa vào Tiết kiệm bộ nhớ, vì máy sẽ không giữ bản sao cục bộ.'),
            ],
          },
          {
            id: 'machine',
            title: 'Dùng nhiều thiết bị',
            blocks: [
              ...p(
                'Nối cùng một tài khoản Google Drive hoặc Cloudflare R2 trên các thiết bị của bạn. Mỗi máy tự sao lưu phần thay đổi của mình — và đẩy lên nhanh sau khi AI trả lời xong, lúc ẩn app hoặc lúc đóng STM.',
                'Khi một máy khác có chat mới hơn, thông báo ở **Tổng quan** sẽ hiện nút **Lấy về** kèm bảng so sánh và nút **Hoàn tác**. Trên máy mới chưa có dữ liệu, STM tự lấy bản sao mới nhất về và cài đúng phiên bản SillyTavern bạn đang dùng.',
              ),
            ],
          },
        ],
      },
      {
        id: 'profiles',
        icon: 'layers',
        title: 'Hồ sơ',
        blocks: [
          ...p('Mỗi hồ sơ là một bộ nhân vật, đoạn chat và cài đặt SillyTavern tách biệt. Bấm nút **Hồ sơ** ở đầu trang **Dữ liệu** để tạo **Hồ sơ mới** hoặc chuyển qua lại giữa các hồ sơ.'),
        ],
      },
      {
        id: 'notifications',
        icon: 'bell',
        title: 'Thông báo khi AI trả lời',
        blocks: [
          ...p(
            'STM có thể báo khi nhân vật AI trả lời xong để bạn thoải mái chuyển ứng dụng hoặc khoá màn hình trong lúc chờ. Bật **Báo khi AI trả lời xong** trong **Thiết lập**.',
          ),
          { type: 'step', id: 'reply-notifications', title: 'Hoạt động trên từng thiết bị' },
          {
            type: 'list',
            items: [
              '**Ứng dụng Android:** thông báo hệ thống và [bong bóng chat](#android-bubbles) (Android 11 trở lên).',
              '**Ứng dụng Windows:** thông báo trên màn hình kèm ảnh nhân vật khi STM chạy ở khay hệ thống.',
              '**Trình duyệt và iPhone/iPad:** mở SillyTavern qua link HTTPS (như **Link cố định**). Trên iPhone và iPad, hãy thêm SillyTavern vào Màn hình chính từ nút Chia sẻ của Safari trước. Bạn cũng có thể bật tắt thông báo hoặc ẩn nội dung xem trước trong menu cây đũa phép của SillyTavern (**Thông báo trả lời**).',
            ],
          },
          note('info', 'Thông báo đẩy trình duyệt được mã hoá ngay trên máy bạn trước khi qua dịch vụ đẩy của trình duyệt, và mọi đăng ký sẽ bị xoá khi bạn đổi mã PIN hoặc đăng xuất mọi máy.'),
        ],
      },
      {
        id: 'settings',
        icon: 'sliders',
        title: 'Thiết lập',
        blocks: [
          ...p('Màn hình **Thiết lập** chia gọn thành ba nhóm:'),
          { type: 'shot', name: 'settings', alt: 'Màn hình Thiết lập với ba nhóm SillyTavern, STM và Khác' },
          {
            type: 'table',
            columns: ['Nhóm', 'Các mục bên trong'],
            rows: [
              ['**SillyTavern**', '**Phiên bản** (đổi bản SillyTavern), **Tự chạy khi mở STM**, **Proxy** (dán địa chỉ http, https, socks4 hay socks5 ở bất kỳ dạng nào), và **config.yaml** (mở sửa mọi tuỳ chọn sâu của SillyTavern kèm kiểm tra cú pháp). STM cũng tự bật tải thẻ nhân vật theo nhu cầu cho hồ sơ nhiều nhân vật.'],
              ['**STM**', '**Báo khi AI trả lời xong**, **Giao diện sáng**, **Ngôn ngữ** (Tiếng Việt / English), **Mở STM từ xa** (tạo link quản lý từ xa; cần đặt mật khẩu), **Mật khẩu** (đổi, hoặc bỏ trên app Windows/Android), **Đăng xuất**, **Tiết kiệm bộ nhớ**, và **Giữ STM luôn thức** (hiện trên máy chủ từ xa để máy không ngủ khi tạm nghỉ).'],
              ['**Khác**', '**Nhật ký**, **Cloudflare → Ngắt** (chỉ hiện khi nối Cloudflare riêng cho link cố định), **Giới thiệu và điều khoản**, và **Làm lại từ đầu** (xoá sạch dữ liệu trên máy này; bản sao trên đám mây vẫn còn).'],
            ],
          },
          note('warn', 'Khi sửa trực tiếp `config.yaml`, STM kiểm tra cú pháp YAML trước khi lưu, nhưng giá trị cấu hình sai vẫn có thể khiến SillyTavern không khởi động được. Xem **Nhật ký** nếu gặp lỗi.'),
        ],
      },
      {
        id: 'update',
        icon: 'download',
        title: 'Cập nhật',
        blocks: [
          {
            type: 'table',
            columns: ['Nền tảng', 'Cách cập nhật STM'],
            rows: [
              ['Windows', 'Bấm **Cập nhật** trên thông báo ở Tổng quan, hoặc chạy bộ cài `-setup.exe` mới đè lên bản cũ.'],
              ['Ứng dụng Android', 'Bấm **Cập nhật** trên thông báo ở Tổng quan, hoặc cài tệp APK mới đè lên bản cũ.'],
              ['Termux', 'Dừng bằng **Ctrl+C**, rồi chạy `cd stm`, `git pull`, `npm ci`, `npm start`.'],
              ['macOS, Linux', 'Dừng STM, chạy `git pull --ff-only`, `npm ci`, rồi khởi động lại.'],
              ['Docker', 'Dựng lại image và chạy container mới gắn cùng volume `/data`.'],
              ['npm', 'Chạy `npm install --global sillytavern-manager@latest` hoặc `npx sillytavern-manager`.'],
            ],
          },
          code('sourceUpdate', 'Từ bản clone mã nguồn, khi STM đã dừng'),
          ...p('Bản thân SillyTavern cập nhật từ **Tổng quan → Phiên bản**: STM chuẩn bị sẵn bản mới bên cạnh bản đang chạy và tự quay về bản cũ nếu khởi động lỗi.'),
          note('good', 'Thư mục dữ liệu luôn tách riêng khỏi thư mục ứng dụng. Cập nhật STM không bao giờ làm mất hồ sơ, bản sao lưu, nhật ký hay cài đặt.'),
        ],
      },
      {
        id: 'env',
        icon: 'server',
        title: 'Biến môi trường',
        blocks: [
          ...p('Dành cho máy chủ, Docker và cài đặt tự động. Đọc lúc khởi động từ biến môi trường hoặc tệp `.env`.'),
          {
            type: 'table',
            columns: ['Biến', 'Tác dụng'],
            rows: [
              ['`STM_ADMIN_PASSWORD`', 'Tạo mật khẩu STM ở lần chạy đầu mà không cần mở trình duyệt'],
              ['`STM_RESET_PASSWORD`', 'Đặt lại mật khẩu STM khi quên lúc khởi động và đăng xuất mọi phiên (chỉ áp dụng một lần cho mỗi giá trị; cách khác: `state/reset-password.txt`)'],
              ['`STM_HOST`', 'Địa chỉ lắng nghe (`127.0.0.1` mặc định; `0.0.0.0` trong Docker/container)'],
              ['`STM_DATA_DIR`', 'Thư mục lưu hồ sơ, bản sao lưu, trạng thái và nhật ký'],
              ['`STM_PORT` · `STM_ACCESS_PORT`', 'Ghim cổng STM (`7860`) hoặc cổng truy cập (`8001`). Nếu để trống, STM dùng `PORT` nếu máy chủ cấp hoặc tự né cổng đang bận'],
              ['`STM_SAVER`', '`1` hoặc `0` để chốt hẳn [Tiết kiệm bộ nhớ](#saver)'],
              ['`STM_STORAGE_IN_MEMORY`', '`1` hoặc `0` báo tệp có nằm trong bộ nhớ hay không (tự nhận biết qua `/proc/mounts` và `K_SERVICE`)'],
              ['`STM_PUBLIC_ORIGIN`', 'Địa chỉ bên ngoài khi đứng sau reverse proxy; cũng là địa chỉ **Giữ STM luôn thức** sử dụng'],
              ['`STM_TUNNEL_PROTOCOL`', '`http2` bỏ qua QUIC trên mạng chặn UDP'],
              ['`STM_OPEN_BROWSER`', '`0` tắt tự mở trình duyệt lúc khởi động'],
              ['`STM_LOCAL_BACKUPS`', 'Số bản ZIP tự động giữ trên máy (mặc định `1`)'],
              ['`STM_CLOUDFLARED_PATH`', 'Đường dẫn tệp `cloudflared` tự chọn'],
              ['`STM_R2_ENDPOINT` · `STM_R2_BUCKET` · `STM_R2_ACCESS_KEY_ID` · `STM_R2_SECRET_ACCESS_KEY`', 'Khoá S3/R2 đặt qua biến môi trường; đủ cả 4 thì sao lưu đám mây tự bật sẵn'],
              ['`STM_CLOUDFLARE_OAUTH_CLIENT_ID` · `STM_GOOGLE_CLIENT_ID`', 'Dùng OAuth client riêng của bạn, hoặc để trống để tắt đăng nhập OAuth'],
            ],
          },
        ],
      },
      {
        id: 'trouble',
        icon: 'warn',
        title: 'Khi có trục trặc',
        blocks: [
          ...p('Hãy xem **Thiết lập → Nhật ký** trước (lọc theo **Lỗi** hoặc **SillyTavern**). Phần lớn nguyên nhân đều được ghi trực tiếp ở đó.'),
          {
            type: 'table',
            columns: ['Vấn đề', 'Nguyên nhân thường gặp và cách xử lý'],
            rows: [
              ['Không mở được STM', 'Cổng `7860` đang bị chương trình khác chiếm hoặc STM đã dừng. Kiểm tra cửa sổ dòng lệnh/khay hệ thống và cổng.'],
              ['Cài đặt lỗi lúc `npm ci`', 'Mất mạng, proxy chặn hoặc đầy ổ đĩa. Xem chi tiết lỗi trong **Nhật ký**.'],
              ['SillyTavern không khởi động được', 'Thường do sửa sai `config.yaml` hoặc thiếu bộ nhớ. Mở **Thiết lập → config.yaml** hoặc xem **Nhật ký**.'],
              ['Không mở được Link công khai', 'Thiếu `cloudflared` hoặc mạng chặn UDP (thử `STM_TUNNEL_PROTOCOL=http2`). **Cùng Wi-Fi** và **Tailscale** vẫn hoạt động bình thường.'],
              ['Máy khác không vào được', 'Chưa bật công tắc chia sẻ, hai máy khác mạng, hoặc Tailscale chưa đăng nhập cùng một tài khoản trên cả hai máy.'],
              ['Bị khoá mã PIN', 'Nhập sai 5 lần sẽ tạm khoá địa chỉ đó. Đợi hết thời gian chờ, hoặc đổi mã PIN trong **Dùng ở máy khác**.'],
              ['Quên mật khẩu STM', 'Dùng `STM_RESET_PASSWORD` hoặc tệp `state/reset-password.txt` trên máy chủ; xem [Quên mật khẩu STM?](#reset-password).'],
            ],
          },
          code('portCheck', 'Kiểm tra tiến trình đang giữ cổng trên Linux, macOS hoặc Termux'),
          code('portCheckWindows', 'Kiểm tra trên Windows'),
          ...p(`Vẫn chưa xử lý được? Mở issue tại [${ISSUES.replace('https://', '')}](${ISSUES}) kèm nền tảng đang dùng, phiên bản trong **Thiết lập → Giới thiệu và điều khoản**, và các dòng liên quan từ **Nhật ký** (nhớ xoá API key và link riêng trước khi gửi).`),
        ],
      },
      {
        id: 'privacy-brief',
        icon: 'lock',
        title: 'Quyền riêng tư, nói ngắn',
        blocks: [
          ...p(
            'STM không có tài khoản người dùng, không giữ bản sao dữ liệu nào của bạn, và không thu thập hay gửi bất kỳ số liệu sử dụng nào về cho dự án. Chat, nhân vật, prompt, cài đặt, bản sao lưu và API key nằm hoàn toàn trên thiết bị của bạn và trong Google Drive hoặc tài khoản Cloudflare của chính bạn nếu bạn kết nối.',
            'Nếu bạn nối Google Drive, bước đổi token OAuth đi qua dịch vụ nhỏ trên trang web này để gắn mã bí mật của ứng dụng; dịch vụ không lưu và không ghi nhật ký gì, còn tệp sao lưu đi thẳng tới Google Drive.',
            'Xem đầy đủ [Thông báo quyền riêng tư](/privacy), [Điều khoản sử dụng](/terms) và [Miễn trừ trách nhiệm](/disclaimer), hoặc đọc mã nguồn AGPL-3.0 tại [' + REPOSITORY.replace('https://', '') + '](' + REPOSITORY + ').',
          ),
        ],
      },
    ],
  },
};
