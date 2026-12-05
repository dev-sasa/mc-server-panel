# Changelog

[Deutsch](CHANGELOG.de.md) · **English**

All notable changes to this project are listed here. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [1.0.5] – 2026-11-29

### Fixed
- The console showed "Average time per tick …" lines again and again. The answer to `tick query` is a multi-line message, and only its first line carries a timestamp, so the other lines were not recognized and hidden.
- **Mods and plugins that were not installed through the panel** (uploaded yourself, or part of an imported server) are now recognized: the panel identifies them by checksum on Modrinth and, for other files, by the ID inside the jar. The search shows them as "installed", the update check covers them, and "Install" replaces the existing file instead of saying it already exists.
- Linking a Minecraft name ("My account", user management) always said "Mojang is currently unreachable", because the request header was missing after the module split.
- Saving `server.properties` in the panel failed with "propsCacheT is not defined".
- The progress display of the server upload stayed at 0 % after the transfer.
- **Large uploads stopped after five minutes** (for example at 66% of a 2.3 GB backup): Node.js ends a request after 300 seconds by default. The panel now lifts this limit for receiving data (`MCPANEL_REQUEST_TIMEOUT_MS` sets it again).
- The "System RAM" tile showed almost "full" on Linux because the file cache counted as used. It now uses the truly available memory (`MemAvailable`, like the "available" column of `free -h`).
- The console filled up every 30 seconds with "Unknown or incomplete command" and "tps<--[HERE]" when the server does not know `tps` (for example Fabric with a new Minecraft). Newer versions write command responses to the log with the prefix "System chat:", which the detection did not understand. The panel now switches to `tick query` and hides the responses. If the format is not recognized at all, it stops asking after three attempts.

### Added
- **Live map:** New page "Live map" with the whole world as a map and players in real time. The panel installs BlueMap with one click (Modrinth), asks for the one-time permission to download the Minecraft textures, and shows the map inside the panel. It is served through the panel (`/map/`) for logged-in users only, so the map port does not have to be opened. An already installed Dynmap is detected as well. `MCPANEL_MAP_PORT` changes the port the map software listens on (BlueMap 8100, Dynmap 8123).
- "Made by Sasa" on the login page and in the side menu, linking to sasa-dev.de.
- **Upload a server ("first upload"):** On the "Install" page you upload a complete server as `.zip`, `.tar.gz` or `.tgz`. The panel verifies the archive (no unsafe paths or symlinks), extracts it in the background, uses a single root folder as the server folder automatically, detects start file, software and version and asks whether to apply them. An existing server folder is kept as `server.before-import`.

### Changed
- **Players page:** The four lists (Online, Whitelist, Operators, Banned) are now arranged in a 2×2 grid instead of three narrow columns; on small screens they stack.
- **Faster, resumable uploads:** "Upload backup" and "Upload server" now split the file into 16 MB blocks and send four at a time in parallel. Failed blocks are retried automatically, and an interrupted upload resumes where it stopped when you select the same file again. The check afterwards runs in the background and shows a percentage (also while extracting a server). Speed gains appear when a single connection is the bottleneck (for example Cloudflare or a long route); the line itself remains the limit.
- **Large backups:** Restoring now runs in the background on the server. The page shows a progress display with elapsed time and polls the status instead of holding a single long request open, which often dropped for several GB ("Failed to fetch"). You can close the window or reload the page and the status stays visible. The contents list of large archives is also read in the background. Backups and server start are blocked while it runs.
- **Backups from other panels** (for example with UUID names, where the files are directly in the archive instead of in a `server` folder) can be uploaded and restored fully or partly. Foreign archives are checked for unsafe paths and symlinks first; the old state is kept as `server.before-restore`.
- Backup uploads are faster after the transfer: the panel checks the archive in one pass instead of three and renames the file instead of copying it. The check also no longer fails on archives with an extremely large number of files.
- Errors when uploading a backup now stay visible as a red notice until you close it, instead of disappearing after a few seconds. For dropped connections and files that are too large (web server limit) the notice names the likely cause.

## [1.0.4] – 2026-11-29

### Added
- **Upload backups:** The Backups page has an "Upload backup" button (`.tar.gz`/`.tgz`, with progress). The archive is verified (valid, no unsafe paths or symlinks) and appears as `upload-…` in the list; it can be restored like any backup. Requires the permission "Download, delete and restore backups".

### Changed
- The Docker image now contains Java 25 (instead of 21), because Minecraft 26.x requires it. For older versions another Java can be chosen with a build argument. The guide now states which Minecraft version needs which Java.

## [1.0.3] – 2026-11-24

### Added
- **Notification center:** A bell with a counter next to the changelog button shows the messages you received in the panel, even if you were not signed in at the time (crash, backup, server online …). With "Mark all read" and "Clear", stored in `notifications.json` (the latest 100 per user).

### Changed
- The sidebar now ends with a profile card showing avatar, name and role. Clicking it opens a small menu with "My account", the light/dark theme switch and "Sign out".
- On short windows only the sidebar menu scrolls; the profile always stays visible at the bottom.

## [1.0.2] – 2026-11-23

### Added
- `CHANGELOG`, `SECURITY` and `CONTRIBUTING` are now available in English (default) and German (`*.de.md`). The Changelog page in the panel shows the language of the interface.
- The changelog has a button with the version number at the top right.
- Screenshots for both languages (`docs/screenshots/de/` and `en/`).

### Changed
- The language is now only switched under "My account → Language" (and on the sign-in page). The toggle in the header bar is gone; the header shows the changelog button and the status in consistent pills.
- The "Changelog" menu item in the sidebar is gone; open the page via the button at the top right.
- The English interface texts were reviewed page by page and completed.
- `.claude/` (local tool settings) is now in `.gitignore`.

## [1.0.1] – 2026-11-23

### Added
- The documentation is now bilingual: `README.md` and `INSTALLATION.md` are in English (the default on GitHub), and the German versions are named `README.de.md` and `INSTALLATION.de.md`.
- **Retroactive player statistics:** New view "All players & statistics" with playtime, deaths and mob kills (from the world's statistics files, so it also covers the time before the panel), last seen, first visit and joins (from logs and player data, plus a memory file `playerlog.json`). Clicking a player shows details and the **ban history** with reasons, drawn from current bans, logs and the panel's activity log.
- **Import an existing server:** On the "Install" page, "Check server folder" detects the start file, server software and Minecraft version (including Forge and NeoForge via the arguments file) and applies them on request.
- The uptime is shown next to "Running" in the status display (seconds always two digits). Mods can be filtered by "runs on the server" or "client only", and every result has an "Open on Modrinth" button. The player selection in the logs shows avatars.
- **Direct messages (DMs)** on Discord: With a bot token (Panel → Notifications), every user can choose under "My account" to receive notifications privately, including a test message. The token is never displayed.
- Language switch as a "DE | EN" toggle (on the sign-in page and under "My account"). The "Logs" menu item is now in the "Server" group.
- **Logs page:** read and search all log files (current, compressed, crash reports), with filters by player, type, level and date, highlighting of matches and download. New permission "Search server logs" (moderators have it).
- **My account** as its own page: Minecraft account, Discord ID (with password), password, 2FA, "Sign out everywhere" and **personal notifications** (notice in the panel, browser notification, selectable per event).
- **Panel page revised:** sections as tabs (Server, Automation & backups, Notifications, Sign-in), short descriptions and a marker for unsaved changes.
- **Two-factor sign-in** (TOTP, RFC 6238) with an authenticator app, QR code and eight recovery codes. Admins can reset it for users. Sign-in via Discord remains without a second factor.
- **Mods and plugins:** search Modrinth and install with one click (including required dependencies, SHA-512 verification, update check, removal). New page `/mods`.
- **TPS and MSPT** on the dashboard (Paper family via `tps`/`mspt`, Vanilla and Fabric via `tick query`). The uptime is now in the card header, and the system RAM is shown on the RAM tile.
- The **player list** is reconciled with `list` every 90 seconds so that nobody is missing or stuck. The responses to the automatic queries do not appear in the console.
- **Discord notifications** via webhook (online, stopped, crash, backup, lag, players joining and leaving) with a test button.
- Backups: **free-space check** before saving, **archive verification** afterwards (corrupt backups are discarded), display of free storage, a button to check again, and an **optional copy** to another folder or to another machine via rsync/SSH.
- File manager: **upload with progress** and **drag & drop**, **multi-select** (delete, download as `.tar.gz`), **extract archives** (`.zip`, `.tar.gz`, `.tgz`, `.tar`; unsafe archives with paths pointing outside or symlinks are rejected) and a filter.
- **German and English** (toggle at the top right and on the sign-in page).
- **Docker:** `Dockerfile` and `docker-compose.yml` (panel and Java 21 in one image). **`install.sh`** sets up the panel as a systemd service.
- **Automated tests** (`npm test`, around 50 tests) and a CI stage that runs them, plus a Docker build.
- Environment variables `MCPANEL_DATA` (data folder), `MCPANEL_TRUST_PROXY`, `MCPANEL_COOKIE_SECURE`, `DISCORD_WEBHOOK_URL`.
- **Custom roles with individual permissions** (eleven permissions, for example control server, files, settings, activity log). Admins create, edit and delete roles and assign them to users. Anyone who may manage users can only assign roles and edit users whose permissions they hold themselves.

### Changed
- The source code is split into modules (`lib/` and `routes/`); behavior stays the same. The split is backed by the new tests.
- **Security:** The session cookie gets the `Secure` flag over HTTPS. The sign-in lockout counts per real visitor address (`X-Forwarded-For`, only from trusted proxies, default `loopback`) instead of per proxy address. The redirect URI for Discord follows the same protection.
- When reading a missing file, the file manager reports "not found" (404) instead of a server error.
- Menu, pages and buttons follow the individual permissions instead of three levels.
- Backups: Besides the interval there are now **fixed times** (for example daily at 04:00).
- Backups: Folders and files can be **excluded** from the backup (default: `logs`, `crash-reports`, `cache`).
- Restore: **everything** or a **selection** of folders and files can be restored. The previous state of the selected entries is kept in `server.before-restore`; on an error it is rolled back automatically.
- A scheduled restart waits until a running backup has finished.

## [1.0.0] – 2026-11-23

First published version.

### Added
- Dashboard with status, player heads, CPU and RAM graphs, live console with filter and search, sending commands, start/stop/restart/kill.
- Installation of Paper, Purpur, Folia, Fabric, Forge, NeoForge and Vanilla.
- `server.properties` as a grouped list with switches and explanations.
- File manager with text editor, upload and download.
- Player management (whitelist, OP, kick, ban) with Mojang verification; detection of Bedrock players (Geyser/Floodgate), whitelist via `/fwhitelist`.
- Backups: manual and automatic, download and restore.
- Automation: restart after a crash, scheduled daily restart with chat warning, backup schedule.
- Users with roles (Admin, Moderator, Viewer), a protected main user, Minecraft avatar and Discord login.
- Log of all actions for admins (without IP addresses).
- Light and dark design, collapsible side menu, mobile view.
- Dev mode with a simulated Minecraft server (`npm run dev`).
- Guide for installation on a Linux server (`INSTALLATION.md`).

[1.0.5]: https://github.com/dev-sasa/mc-server-panel/releases/tag/v1.0.5
[1.0.4]: https://github.com/dev-sasa/mc-server-panel/releases/tag/v1.0.4
[1.0.3]: https://github.com/dev-sasa/mc-server-panel/releases/tag/v1.0.3
[1.0.2]: https://github.com/dev-sasa/mc-server-panel/releases/tag/v1.0.2
[1.0.1]: https://github.com/dev-sasa/mc-server-panel/releases/tag/v1.0.1
[1.0.0]: https://github.com/dev-sasa/mc-server-panel/releases/tag/v1.0.0
