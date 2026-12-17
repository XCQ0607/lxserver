# LX Music Sync Server (Enhanced Edition)

![lxserver](https://socialify.git.ci/XCQ0607/lxserver/image?description=1&forks=0&issues=0&logo=https://raw.githubusercontent.com/XCQ0607/lxserver/refs/heads/main/public/icon.svg&owner=1&pulls=0&stargazers=0&theme=Auto)

<div align="center">
  <p>
    <img src="https://img.shields.io/badge/build-passing-brightgreen?style=flat-square" alt="Build Status">
    <img src="https://img.shields.io/github/package-json/v/XCQ0607/lxserver?style=flat-square" alt="Version">
    <img src="https://img.shields.io/badge/node-%3E%3D22-green?style=flat-square" alt="Node Version">
    <img src="https://img.shields.io/github/license/XCQ0607/lxserver?style=flat-square" alt="License">
    <br>
    <br>
    <a href="https://github.com/XCQ0607/lxserver/stargazers"><img src="https://img.shields.io/github/stars/XCQ0607/lxserver?style=flat-square&color=ffe16b" alt="GitHub stars"></a>
    <a href="https://github.com/XCQ0607/lxserver/network/members"><img src="https://img.shields.io/github/forks/XCQ0607/lxserver?style=flat-square" alt="GitHub forks"></a>
    <a href="https://github.com/XCQ0607/lxserver/issues"><img src="https://img.shields.io/github/issues/XCQ0607/lxserver?style=flat-square&color=red" alt="GitHub issues"></a>
    <a href="https://github.com/XCQ0607/lxserver/commits/main"><img src="https://img.shields.io/github/last-commit/XCQ0607/lxserver?style=flat-square&color=blueviolet" alt="Last Commit"></a>
    <img src="https://img.shields.io/github/commit-activity/m/XCQ0607/lxserver?style=flat-square&color=ff69b4" alt="Commit Activity">
    <a href="https://github.com/XCQ0607/lxserver/releases"><img src="https://img.shields.io/github/downloads/XCQ0607/lxserver/total?style=flat-square&color=blue" alt="Total Downloads"></a>
  </p>
  <p>
    <a href="https://www.star-history.com/xcq0607/lxserver">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/badge?repo=XCQ0607/lxserver&type=trending&theme=dark" />
        <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/badge?repo=XCQ0607/lxserver&type=trending" />
        <img alt="GitHub Trending Repository of the Day" src="https://api.star-history.com/badge?repo=XCQ0607/lxserver&type=trending" />
      </picture>
    </a>
  </p>
</div>

[Documentation](https://xcq0607.github.io/lxserver/) | [WebPlayer](../README_EN.md) | [Changelog](changelog.md)

This project provides both a powerful [WebPlayer](../README_EN.md) and a professional **LX Music Data Sync Service** with a Web visualization dashboard.

## ✨ Sync Server Key Features

The redesigned admin console features a modern Glassmorphism UI with light/dark theme switching, PWA installation support, responsive mobile layout, live server status indicator, and one-click server restart.

### 📊 Dashboard

- **Core Metrics Overview**: Real-time display of total users, online devices, system & service CPU/memory usage, uptime, loaded custom music sources, and WebDAV readiness.
- **Real-time Performance Charts**: Live CPU load and memory usage trend charts with switchable `1m / 5m / 15m` time windows.
- **System Insights & Quick Actions**: 12-hour log activity bar chart, service & storage status, user/device overview, recent alert logs, and quick-action shortcuts.

![Dashboard](仪表盘.png)

### 👥 User Management

- **Full Account Lifecycle**: Search/filter, add, batch delete users, update sync passwords, and toggle account status (disabling preserves data while blocking Web/sync logins).
- **Live Summary Stats**: Real-time counters for total users, online sync sessions, and active accounts.
- **Per-User Permissions**: Configure independent custom music directories, read/write/operation permissions, auto-download toggle, max snapshot retention, and playlist insertion position per user.

![User Management](用户管理.png)

### 🎵 Data View

- **Multi-Dimensional Data Browser**: Switch between users to inspect **Playlists**, **Favorite Albums**, **Favorite Artists**, **Ratings**, and **Dislikes** with live counters and tabbed filtering.
- **Playlist & Track Management**: Online search and sorting to quickly locate songs, plus batch cleanup of redundant data or playlist deletion.

![Data View](数据查看.png)

### ⚙️ System Config

- **Basic Settings & Paths**: Customize server name, bind IP/port, admin path (default `/admin`), WebPlayer path (default `/`), and Debug mode.
- **Proxy & Granular Outbound Rules**: Global proxy support plus independent outbound proxy rules for **Music Platforms**, **Custom Sources**, and **App** requests.
- **Access & Security Controls**: Switch between User Path Mode and Root Path Mode, configure WebPlayer authentication, non-admin permission restrictions, and cache size/retention limits.
- **Naming & Subdirectory Template Studio**: Configure system-level default file naming (`cache.customNamingTemplate`), multi-level download subdirectory templates (`cache.downloadDirTemplate`), and per-platform rules (`cache.platformTemplates`) with 22 variables and real-time folder preview.

![System Config](系统配置.png)

### 🎧 Subsonic Config

- **Standard Subsonic Service**: Enable/disable Subsonic API (default `/rest`) or configure a standalone listening port, compatible with third-party clients like Yinliu, Feishin, and Symfonium.
- **Playback & Source Optimization**: Configure playback caching, cloud delivery, preferred audio quality, source priority, library/playlist/chart aggregation, online search, and lyrics (including `subsonic.publicLyricFallback` for LyricsPlus / LRCLIB fallback when local `.lrc`, embedded lyrics, and domestic sources miss).
- **Server-Side Audio Transcoding**: Enable `ffmpeg` transcoding (`mp3` / `opus` / `aac`) with configurable max concurrency, real-time `ffmpeg` status display, and on-demand static binary download without bloating the Docker image.
- **Ratings & Dislikes Sync**: Configure filtering rules and historical data backfill for star ratings and dislike lists.

![Subsonic Config](Subsonic配置.png)

### 💾 Backup Management

Unified backup center combining local backups, playlist snapshots, and cloud sync across five tabs (**Overview, Local Backup, Cloud Backup, Restore, Records & Verification**):

- **Local Backup & Playlist Snapshots**: Automated `config.js` local backups, full-data ZIP export/import, and historical playlist snapshot downloads (`lx_backup.json`) with one-click rollback.
- **WebDAV Cloud Sync & Backup**: Supports Nutstore, Nextcloud, Alist, and other standard WebDAV servers with real-time incremental sync, scheduled full backups, and customizable backup scope.
- **OpenList Cloud Backup & Cache**: Supports OpenList cloud backup, pre-flight scan restoration with conflict policies and safe rollback, plus OpenList playback cache management.

![Backup Management](备份管理.png)

### 📜 System Logs

- Switch between **App Logs**, **Access Logs**, **Login Logs**, **Token Logs**, and **Error Logs** online.
- Features 3-second auto-polling and terminal-style highlighting (latest 200 lines) for effortless troubleshooting.

![System Logs](系统日志.png)

### 📂 File Manager & About

- **File Manager**: Built-in lightweight Web file manager for browsing and managing server audio and data directories online.
- **About & Updates**: Displays release notes and system info with one-click server update checks.

![File Manager](文件管理.png)

---

## 📖 Dashboard & Connection Guide

1. **Access Dashboard**: Visit `http://<server-ip>:9527/admin` (Default dashboard path is `/admin`, default admin password: `123456`).
2. **Initial Setup**: Change your default password in **System Config** immediately after first login.
3. **Add User & Client Connection**: Create sync accounts in the **User Management** page.
   - **User Path Mode (Default & Recommended)**: Client sync URL is `http://<server-ip>:9527/<username>`, password is the user's password. Multiple users can share identical passwords.
   - **Root Path Mode (Requires enabling in System Config)**: Client sync URL is `http://<server-ip>:9527`, password is the user's password. All user passwords must be strictly unique.
4. **Subsonic Client Connection**: Ensure Subsonic is enabled in **Subsonic Config**, then use third-party Subsonic clients (e.g. Yinliu, Feishin) to connect to `http://<server-ip>:9527/rest` (or the standalone port) with user credentials created in the dashboard.
5. **Backup Strategy**: It's highly recommended to enable scheduled local config backups and configure **WebDAV** or **OpenList** cloud backups in **Backup Management** for data safety.

> 💡 For more technical details (Docker deployment, Nginx config, variables, etc.), please return to the **[Project Homepage (README_EN.md)](../README_EN.md)**.

---

## 📈 Star History

<a href="https://www.star-history.com/?repos=xcq0607%2Flxserver&type=timeline&logscale=&releases=&legend=bottom-right">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=xcq0607/lxserver&type=timeline&theme=dark&logscale&legend=bottom-right" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=xcq0607/lxserver&type=timeline&logscale&legend=bottom-right" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=xcq0607/lxserver&type=timeline&logscale&legend=bottom-right" />
 </picture>
</a>
