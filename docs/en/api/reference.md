# Server API Reference

LX Sync Server provides a comprehensive and robust suite of RESTful and SSE streaming API endpoints for managing sync server data, multi-user accounts, audio file caching, custom directories, and system operations.

---

## Overview & Authentication

To ensure security, server endpoints enforce different authentication mechanisms based on the operation's sensitivity level:

1. **Administrator Authentication (`x-frontend-auth`)**:
   - Header: `x-frontend-auth: <Admin Password>`
   - Uses the master administrator password (`admin.password`). Required for global configurations, user administration, file manager, WebDAV backup/restore, and server process restarts.
2. **User Token Authentication (`x-user-token`)**:
   - Header: `x-user-token: <Token>`. Query-token support is endpoint-specific, not a general substitute.
   - Uses a session token issued upon login or a persistent API token. Used for operating user-specific playlists, favorite libraries, dislike rules, cache management, and sound effects.
3. **Web Player Cookie Authentication (`lx_player_session`)**:
   - Uses an HttpOnly `lx_player_session` cookie for independent web player access control.
4. **Public / Guest Mode (`_open`)**:
   - Access without password or with `user=_open` / `x-user-name: _open`, governed by `user.enablePublicRestriction` and `user.enablePublicFavorites`.

> [!NOTE]
> Unless otherwise specified (e.g. audio streams or binary downloads), all API requests and responses use JSON format (`Content-Type: application/json; charset=utf-8`).

---

## 1. Authentication & Account Management API

### 1.1 Admin: Service Status & Monitoring
- **`GET / HEAD /api/health`**
  - **Auth**: None (unauthenticated healthcheck)
  - **Description**: Lightweight healthcheck endpoint for container probes and uptime monitors; returns `{"status":"ok"}`.
- **`GET /api/status`**
  - **Auth**: Administrator (`x-frontend-auth`)
  - **Description**: Returns CPU usage, memory consumption, active devices, uptime, loaded music sources count, WebDAV status, and operating system info.

### 1.2 Admin: User Management
- **`GET /api/users`**
  - **Auth**: Administrator (`x-frontend-auth`)
  - **Description**: List all users, passwords, and custom music directory permissions.
- **`POST /api/users`**
  - **Auth**: Administrator (`x-frontend-auth`)
  - **Body**: `{"name": "username", "password": "password"}`
  - **Description**: Create a new user and initialize user storage directory.
- **`PUT /api/users`**
  - **Auth**: Administrator (`x-frontend-auth`)
  - **Body**: `{"name": "oldName", "newName": "newName", "password": "...", "enableCustomMusicDir": true, "customMusicDir": "/path/to/music", "allowOperateCustomMusicDir": true, "allowWriteCustomMusicDir": true, "enableAutoDownload": false}`
  - **Description**: Rename user (auto-migrating physical files and sync state), update password, or change directory permissions.
- **`DELETE /api/users`**
  - **Auth**: Administrator (`x-frontend-auth`)
  - **Body**: `{"names": ["user1", "user2"], "deleteData": true}`
  - **Description**: Batch or single user deletion, with optional physical directory cleanup.

### 1.3 User: Authentication & Credentials
- **`POST /api/user/verify`**
  - **Description**: Legacy plain username/password verification (`{"username": "...", "password": "..."}`).
- **`POST /api/user/login`**
  - **Body**: `{"username": "...", "password": "..."}`
  - **Response**: `{"success": true, "token": "lx_tk_...", "username": "..."}`
  - **Description**: Login and issue a dynamic Session Token.
- **`POST /api/user/logout`**
  - **Auth**: User Token (`x-user-token`)
  - **Description**: Invalidate the current session token.
- **`GET /api/user/auth/verify`**
  - **Auth**: User Token (`x-user-token`)
  - **Response**: `{"valid": true, "username": "...", "enableCustomMusicDir": true, "allowOperateCustomMusicDir": true, "enableAutoDownload": true}`
  - **Description**: Verify token validity and retrieve current user feature flags.

### 1.4 Admin: Quick Verify
- **`POST /api/admin/verify`**
  - **Body**: `{"password": "..."}`
  - **Description**: Validate administrator password.

---

## 2. Token Security Management API (Persistent API Keys)

Used for managing persistent API Tokens for third-party scripts and clients. Requires `x-user-token`.

- **`GET /api/user/token/config`**: Get token system status and all user tokens.
- **`POST /api/user/token/config`**: Enable or disable persistent token authentication (`{"enabled": true/false}`).
- **`POST /api/user/token/add`**: Generate a new persistent token (`{"name": "Name", "expireDays": 30, "expiresAt": 1720000000000}`).
- **`POST /api/user/token/remove`**: Remove a token (`{"token": "lx_tk_..."}` or `{"tokenMasked": "..."}`).
- **`POST /api/user/token/update`**: Update token name or expiration time (`{"tokenMasked": "...", "name": "...", "expiresAt": ...}`).
- **`POST /api/user/token/toggle`**: Enable or disable a token (`{"tokenMasked": "...", "disabled": true}`).
- **`GET /api/user/token/logs`**: Get audit logs for a specific token (`?tokenMasked=...`).

---

## 3. Playlists, Snapshots & Music Library API

### 3.1 Playlists Data
- **`GET /api/data?user=<username>`**: Get user's complete playlist data along with favorite artists/albums and dislike rules.
- **`GET /api/user/list`**: Get complete playlist data for current authenticated user.
- **`POST /api/user/list`**: Overwrite user playlists (creates snapshot and broadcasts sync event).
- **`POST /api/music/user/list/add`**: Batch append songs to a playlist (`{"listId": "...", "musicInfos": [...], "location": "top"|"bottom"}`).
- **`POST /api/music/user/list/remove`**: Batch remove songs from a playlist (`{"listId": "...", "songIds": [...]}`).
- **`POST /api/data/delete-playlist`**: Delete a single playlist (`{"user": "...", "id": "..."}`).
- **`POST /api/data/rename-playlist`**: Rename a playlist (`{"user": "...", "id": "...", "name": "..."}`).
- **`POST /api/data/delete-song`**: Delete a song from a playlist (`{"user": "...", "listId": "...", "songId": "..."}`).
- **`POST /api/data/batch-delete-songs`**: Batch delete songs from a playlist (`{"user": "...", "listId": "...", "songIds": [...]}`).

### 3.2 Historical Snapshots
- **`GET /api/data/snapshots?user=<username>`**: List snapshots for a user.
- **`GET /api/data/snapshot?user=<username>&id=<snapshotId>`**: Get data for a specific snapshot.
- **`POST /api/data/restore-snapshot?user=<username>`**: Restore to a specific snapshot (`{"id": "..."}`).
- **`POST /api/data/delete-snapshot?user=<username>`**: Delete a snapshot (`{"id": "..."}`).
- **`POST /api/data/upload-snapshot?user=<username>&filename=<name>&time=<timestamp>`**: Upload external backup (supports auto-conversion of LX Music `playList_v2` format).

### 3.3 Music Library: Favorite Artists & Albums (with Subsonic 2-way Sync)
- **`GET /api/user/library/artists`**: Get favorite artists (automatically fetches missing avatars).
- **`POST /api/user/library/artists`**: Overwrite favorite artists (removes from dislike rules and syncs Subsonic starred).
- **`GET /api/user/library/albums`**: Get favorite albums (auto-completes cover artwork).
- **`POST /api/user/library/albums`**: Overwrite favorite albums (syncs Subsonic starred).

### 3.4 Dislike Rules Library
- **`GET /api/user/dislike/library/artists`**: Get disliked artists.
- **`POST /api/user/dislike/library/artists`**: Update disliked artists (removes from favorites and invalidates cache).
- **`GET /api/user/dislike/library/albums`**: Get disliked albums.
- **`POST /api/user/dislike/library/albums`**: Update disliked albums.
- **`GET /api/music/dislike`**: Get parsed rule set for dislike matching.
- **`POST /api/music/dislike/add`**: Add dislike rule (`{"type": "music"|"singer"|"album", ...}`).
- **`POST /api/music/dislike/remove`**: Remove dislike rule.

### 3.5 User Preferences & Sound Effects
- **`GET /api/user/settings`**: Get user settings.
- **`POST /api/user/settings`**: Save user settings (network list check interval, download quality preferences, etc.).
- **`GET /api/user/sound-effects`**: Get user sound effect & equalizer presets.
- **`POST /api/user/sound-effects`**: Save user sound effects.

---

## 4. Music Search, Resolution & Online Media API

### 4.1 Search & Leaderboards
- **`GET /api/music/search`**: Search songs across platforms (`kw`, `kg`, `tx`, `wy`, `mg`, plus extended sources `local`, `apple`, `deezer`, `ytm`, `qishui`, `spotify`).
- **`GET /api/music/search/sources`**: List available search sources and Apple Music storefront configuration (`?appleCountry=...`).
- **`GET /api/music/tipSearch`**: Search keyword suggestions (`?source=...&name=...`).
- **`GET /api/music/hotSearch`**: Real-time hot search keywords from online platforms.
- **`GET /api/music/songList/tags`**: Get playlist category tags.
- **`GET /api/music/songList/list`**: Get curated playlists by tag.
- **`GET /api/music/songList/detail`**: Get playlist tracks details (`?source=...&id=...`).
- **`GET /api/music/songList/search`**: Online search for public playlists.
- **`GET /api/music/songList/userPlaylist`**: Get user public playlists from platforms.
- **`GET /api/music/leaderboard/boards`**: Get leaderboard categories.
- **`GET /api/music/leaderboard/list`**: Get songs inside a leaderboard.


#### Search parameters and response

| Query | Meaning |
| --- | --- |
| `name` | Required keyword; missing value returns HTTP 400 plain text `Missing name` |
| `source` | `kw` (default), `kg`, `tx`, `wy`, `mg`, plus extended sources `local`, `apple`, `deezer`, `ytm`, `qishui`, `spotify`; aggregation uses separate frontend requests, not `source=all` |
| `type` | `song` (default), `singer`, `album`, `playlist`; support varies by source |
| `page` | Default 1; songs use it only with an explicit positive `limit` |
| `limit` | Positive: one song page, capped at source page size. Omitted/non-positive: serial fetching from page 1. Other types default to 20 per page |
| `appleCountry` | Optional Apple Music storefront/country code (e.g. `us`, `cn`, `jp`) when `source=apple` |

Success is an **object**, not an array. Read `data.list`:

```json
{"list": [], "total": 100, "allPage": 5, "pageSize": 20, "fetchedPages": 2, "stopReason": "single-page", "hasMore": true, "source": "kw"}
```

- `total/allPage` are upstream values with computed fallbacks and may be estimates; use `list.length` for received count and local pagination.
- `fetchedPages` is the last fetched upstream page number, not the request count.
- Serial fetching checks budgets of 60 pages, 4000 items and 15 seconds before subsequent requests; these are not strict item or HTTP timeout guarantees.
- `stopReason`: `all-pages`, `single-page`, `empty-page`, `repeat-page`, `page-cap`, `page-wall`, `item-budget`, `time-budget`.
- `hasMore` indicates truncation; single-page mode only checks whether the page reached `pageSize`. False after empty/repeated/final pages does not prove all platform tracks were accessible.
- Singer/album/playlist responses have `list,total,allPage,pageSize,fetchedPages,source`, without `hasMore/stopReason`.
- Unsupported sources/types or first-page failures return HTTP 500 with `{"error":"...","code":500}`. Later-page failures may return partial results with `page-wall`.
- Tip search accepts `name,source` and returns an array (`[]` on missing keyword/upstream failure).

### 4.2 Audio URL Resolution & Streaming
- **`POST /api/music/url`**: Resolve audio direct URL (supports quality fallback and multi-source matching).
  - Pass Header `x-req-id: <id>` to track progress.
- **`GET /api/music/progress?reqId=<id>`**: **SSE streaming endpoint**, subscribe to real-time custom source resolution progress.
- **`POST /api/music/quality/size`**: Probe real audio file size across available qualities.
- **`GET /api/music/lyric` / `POST /api/music/lyric`**: Fetch lyrics and translations (`lrc`, `tlrc`, `rlyric`, `lxlyric`). Supports `albumName` (for fallback matching), `publicLyricFallback` (`0`/`1`, controls open-source lyric fallback), and `lyricScript` (`s`/`t`, converts output to Simplified or Traditional Chinese).
- **`POST /api/music/comment`**: Fetch song comments (hot & new comments).
- **`GET /api/music/download`**: Download proxy with automatic ID3 tag, cover art, and lyric injection.

### 4.3 Enhanced Metadata Details
- **`GET /api/music/artistDetail`**: Rich artist profile, follower count, and HD artwork.
- **`GET /api/music/artistAlbums`**: Paged albums of an artist.
- **`GET /api/music/artistSongs`**: Fetch songs serially as an array, bounded by artist.maxFetchPages (default 20 pages, 100 tracks per page).
- **`GET /api/music/albumSongs`**: Get all tracks inside an album.

---

## 5. Server File Cache & Download Queue API

### 5.1 Cache Configuration & Info
- **`POST /api/music/cache/config`**: Set storage mode (`root` / `data`), `namingPattern`, `customNamingTemplate`, and `downloadDirTemplate`.
- **`GET / POST / DELETE /api/music/naming-presets`**: List, save, or delete user-defined naming/subdirectory presets (stored in per-user `data.json`).
- **`GET / PUT /api/music/naming-platform-templates`**: Get or update per-platform (`tx`/`wy`/`kg`/`kw`/`mg`/`local`) naming and subdirectory template overrides.
- **`GET /api/music/naming-preview-samples`**: Fetch real tracks from the user's library for live folder-tree preview in the Naming Template Studio.
- **`GET /api/music/cache/directories`**: Get real physical absolute paths for cache and download directories.
- **`POST /api/music/cache/sync`**: Rebuild and synchronize local cache index.
- **`GET /api/music/cache/stats`**: Get user's cache statistics (total count, disk bytes).
- **`GET /api/music/cache/list`**: Get detailed list of all cached audio files.
- **`POST /api/music/cache/select`**: Select an authorized local playback file, without provider or OpenList calls. The JSON body is limited to 24 KiB and 1–8 song identities (`id`, `source`, `name`, `singer`, `interval`). A hit returns `url`, `filename`, `quality`, `folder`, and zero-based `memberIndex`; a miss returns `{"exists":false}`. Scope comes from request authentication, never the body.
- **`GET /api/music/cache/check`**: Check if a song is already cached on the server.
- **`GET /api/music/cache/cover`**: Get embedded artwork image stream (`?filename=...`).
- **`GET /api/music/cache/file/<user>/<filename>`**: Stream cached audio files (supports HTTP Range).

### 5.2 Subdirectories & Categorization
- **`GET /api/music/cache/subdirs`**: List all subcategories/subdirectories.
- **`POST /api/music/cache/mkdir`**: Create a subfolder (`{"folder": "music", "subPath": "Category"}`).
- **`POST /api/music/cache/categorize`**: Move files into a subcategory folder.
- **`POST /api/music/cache/subdirs/rename`**: Rename a subfolder.
- **`POST /api/music/cache/subdirs/delete`**: Delete a subfolder (with option to delete files within).
- **`POST /api/music/cache/rename`**: Batch rename and organize existing cached/downloaded files according to current naming and subdirectory templates (supports `dryRun`, `renameFiles`, `applyDirTemplate`, `preserveManualSubPath`, and `conflictStrategy: 'suffix' | 'skip'`).
- **`POST /api/music/cache/move`**: Move files between `cache/` and `music/` (moving into `music/` automatically applies current naming and subdirectory templates with collision protection).
- **`POST /api/music/cache/switch-base`**: Switch cache base directory.

### 5.3 Offline Download Queue & Task Control
- **`GET /api/music/cache/queue`**: List persistent server download queue tasks.
- **`POST /api/music/cache/queue`**: Batch enqueue download tasks (`{"tasks": [...], "concurrency": 3}`).
- **`POST /api/music/cache/queue/concurrency`**: Update download concurrency limit.
- **`POST /api/music/cache/queue/resume`**: Resume or retry failed queue tasks.
- **`POST /api/music/cache/queue/remove`**: Remove tasks from download queue.
- **`POST /api/music/cache/download`**: Trigger immediate single song download.
- **`POST /api/music/cache/stop`**: Stop or pause active download tasks.
- **`GET /api/music/cache/progress`**: Get percentage progress of active downloads.

### 5.4 File Operations & Tagging
- **`POST /api/music/cache/remove`**: Delete cached audio files.
- **`POST /api/music/cache/clear`**: Clear all cached music files for the user.
- **`GET /api/music/cache/lyric` / `POST /api/music/cache/lyric`**: Read or update local lyric cache (`GET` supports `lyricScript=s|t` for Simplified/Traditional Chinese conversion).
- **`POST /api/music/cache/lyric/clear`**: Clear local lyric cache.
- **`POST /api/music/cache/link`**: Manually link song metadata and rewrite ID3 tags.
- **`POST /api/music/cache/updateMetadata`**: Batch search and overwrite ID3 metadata & cover art.
- **`GET /api/music/cache/embedLyric` / `POST /api/music/cache/embedLyric`**: Embed or read lyrics in audio USLT tags (`GET` supports `lyricScript=s|t` for Simplified/Traditional Chinese conversion).
- **`POST /api/music/identify`**: Identify local unknown audio files via AcoustID fingerprinting.

---

## 6. Custom Music Directory & Audio Remastering

### 6.1 Custom Music Directory (`/api/music/custom/*`)
- **`GET /api/music/custom/list`**: List all songs scanned in custom music directory.
- **`POST /api/music/custom/sync`**: Force rescan of custom directory.
- **`GET /api/music/custom/file` / `GET /api/music/custom/file/*`**: Stream audio from custom directory.
- **`GET /api/music/custom/cover`**: Get embedded cover image.
- **`POST /api/music/custom/remove`**: Delete audio file (requires `allowOperateCustomMusicDir` permission).
- **`POST /api/music/custom/link`**: Manually update ID3 tags (requires `allowWriteCustomMusicDir` permission).
- **`POST /api/music/custom/updateMetadata`**: Overwrite ID3 metadata from online sources (requires `allowWriteCustomMusicDir` permission).
- **`GET /api/music/custom/embedLyric` / `POST /api/music/custom/embedLyric`**: Embed or read lyrics in custom-directory local files (`GET` supports `lyricScript=s|t` for Simplified/Traditional Chinese conversion).

### 6.2 Remaster & Quality Upgrade (`/api/music/remaster/*`)
- **`POST /api/music/remaster/start`**: Start quality-replacement download queue: required targetQuality and nonempty filenames (up to 10000), optional isCustomDir. Custom-directory operations require allowOperateCustomMusicDir. This is not a local encoding/transcode endpoint.
- **`GET /api/music/remaster/status`**: Get remaster task status and progress.
- **`POST /api/music/remaster/cancel`**: Cancel active remaster queue.

---

## 7. Sync Download & Task Scheduler

### 7.1 Sync Download Task
- **`GET /api/user/sync-download/status`**: Get user sync download status, playlist configs, and next scheduled run time.
- **`PUT /api/user/sync-download/settings`**: Update sync download quality preference, per-playlist switches, `skipExisting` (skip existing local files), and `applyDirTemplate`.
- **`POST /api/user/sync-download/trigger`**: Manually trigger immediate download sync.
- **`POST /api/user/sync-download/pause`**: Pause the active sync download task.
- **`POST /api/user/sync-download/cancel`**: Pause or cancel active sync task.
- **`GET /api/user/sync-download/progress`**: Poll real-time sync progress.
- **`POST /api/user/sync-download/migrate-storage`**: Migrate downloaded music across storage locations (`root` ↔ `data` ↔ `custom`).
- **`POST /api/user/sync-download/reorganize`**: Reorganize existing synced playlist folders in real time (`applyDirTemplate: true` moves tracks into `<playlist>/<templateSubDir>/`, `false` restores them flat under `<playlist>/`; works across `root`, `data`, and `custom`).

### 7.2 Background Task Scheduler
- **`GET /api/tasks/status`** (alias `/api/music/tasks/status`): Get scheduler status for all background tasks.
- **`POST /api/tasks/trigger`** (alias `/api/music/tasks/trigger`): Manually execute a scheduled task (`?id=network_list_autocheck`).
- **`GET /api/tasks/user-data` / `POST /api/tasks/user-data`**: Retrieve or clear task badge / notification state.

---

## 8. Custom Source Scripts Management API

- **`GET /api/custom-source/list`**: List all loaded custom source scripts, versions, supported platforms, and quality mappings.
- **`POST /api/custom-source/validate`**: Validate script syntax and metadata structure.
- **`POST /api/custom-source/import`**: Import script from a remote URL.
- **`POST /api/custom-source/upload`**: Upload local script file.
- **`POST /api/custom-source/toggle`**: Enable or disable a custom source.
- **`POST /api/custom-source/delete`**: Delete a custom source.
- **`POST /api/custom-source/reorder`**: Adjust custom sources loading priority.
- **`POST /api/custom-source/update-platforms`**: Update supported platforms mapping.
- **`POST /api/custom-source/check-updates`**: Check for updates to installed custom source scripts (`{ username?, sourceId?, sourceIds? }`).

---

## 9. Global Config, WebDAV Backup & Operations (Admin)

### 9.1 Global Configuration & Maintenance
- **`GET /api/config`**: Get full global configuration tree.
- **`POST /api/config`**: Incrementally update configuration items (ports, paths, subsonic behaviors, proxy settings).
- **`POST /api/config/test-proxy`**: Test proxy server connectivity.
- **`POST /api/admin/reload`**: Hot reload `config.js`, `users.json`, and user script sources.
- **`POST /api/restart`**: Safely restart server process.
- **`GET /api/logs`**: Read access and error logs.
- **`GET /api/stats`**: Performance and memory usage statistics.
- **`POST /api/utils/check-dir`**: Validate if a local directory exists and is accessible.

#### Dashboard overview {#dashboard-overview}


`GET /api/dashboard/overview` requires `x-frontend-auth: <administrator-password>` and no query parameters. Invalid authentication returns HTTP 401. Successful responses are JSON with `Cache-Control: no-store`.

| Response field | Meaning |
| --- | --- |
| `success` | `true` on success |
| `logs.totals` | `info`, `warn` and `error` counts within the last 24-hour window |
| `logs.buckets` | Twelve rolling hourly buckets with millisecond timestamp `t` and per-level counts |
| `logs.recent` | Up to eight recent warnings/errors, newest first, with `time`, `level` and `msg`; messages are limited to 200 characters |
| `disk` | `total` and `free` bytes on the data directory's filesystem, or `null` when unavailable |
| `heap` | `used` is process RSS, `total` is system memory and `external` is process external memory, all in bytes; these are not V8 heap usage and heap limits |
| `services` | WebDAV, OpenList and public-favorites enablement settings, plus restore-maintenance state; not remote connectivity checks |
| `node`, `pid` | Node.js version and process ID |

Logs are filtered by time after reading at most the last 512 KiB of `app.log`; rotated files are not read. High log volume may prevent full 24-hour coverage. Unreadable or unrecognized logs can produce empty statistics, which do not establish the absence of errors. Buckets roll back from request time rather than aligning to clock hours.

See [Subsonic local music library](../guide/subsonic-local-library.md) and [protocol support](./subsonic.md) for Subsonic behavior and coverage.

### 9.2 Local Config Backups
- **`GET /api/config/backups`**: List configuration snapshots.
- **`POST /api/config/backup-now`**: Create immediate config snapshot.
- **`GET /api/config/backups/download?file=<name>`**: Download backup archive.
- **`DELETE /api/config/backups/<fileName>`**: Delete config backup.
- **`POST /api/config/backups/restore`**: Restore configuration snapshot.
- **`GET /api/backup/download`**: Export ZIP using the saved WebDAV scope.
- **`POST /api/backup/upload`**: Import and restore user data backup.

### 9.3 WebDAV Cloud Sync & Remote Backups
- **`POST /api/webdav/test`**: Test WebDAV connection and credentials.
- **`POST /api/webdav/sync`**: Upload local files within the selected scope.
- **`POST /api/webdav/sync-file`**: Sync single file to WebDAV.
- **`POST /api/webdav/backup`**: Create remote WebDAV backup archive.
- **`GET /api/webdav/backups`**: List backups stored on WebDAV.
- **`DELETE /api/webdav/backup`**: Delete remote backup (JSON `filename`).
- **`POST /api/webdav/restore`**: Restore data from WebDAV backup.
- **`GET /api/webdav/logs`**: Get WebDAV synchronization logs.
- **`GET /api/webdav/progress`**: **SSE streaming endpoint**, real-time sync progress.

### 9.4 File Manager API (VueFinder RemoteDriver)

The active handler is `src/server/integrations/fileManager.ts`. The former ElFinder connector and PUT/DELETE `/api/files` contract are obsolete. Use `x-frontend-auth`. Only media GET/HEAD can alternatively use the one-hour HttpOnly `lx_files` cookie issued by `POST /api/files/session`; restart invalidates it.

Virtual paths: `root://` is the process working directory; `data://` is the data directory.

| Method / path | Fields / behavior |
| --- | --- |
| `POST /api/files/session` | Issue media cookie; return storages and upload limit |
| `GET /api/files` | Query `path=root://`; return storages, dirname, files, read_only |
| `GET /api/files/search` | Query path, filter, deep=1, size=all/small/medium/large |
| `GET/HEAD /api/files/preview`, `GET/HEAD /api/files/download`, `GET/HEAD /api/files/thumbnail` | Query path; preview/download support Range; thumbnail returns WebP |
| `POST /api/files/upload` | Multipart path, files, optional overwrite=1; 1 GiB per file |
| `POST /api/files/create-file`, `POST /api/files/create-folder` | JSON path, name |
| `POST /api/files/rename` | JSON path, item, name |
| `POST /api/files/delete` | JSON path, items:[{path:"data://example.txt"}] |
| `POST /api/files/copy`, `POST /api/files/move` | JSON destination, sources:["data://example.txt"] |
| `POST /api/files/save` | JSON path, content; text up to 8 MiB |
| `POST /api/files/archive` | JSON destination (or path), name, items:[{path:"data://example.txt"}]; create ZIP |
| `POST /api/files/unarchive` | JSON destination (or path), item (ZIP virtual path); extract ZIP |

Errors return `{"message":"..."}` with the corresponding HTTP status.


---

## 10. Web Player & Native Sync Endpoints

### 10.1 Web Player Endpoints
- **`GET /api/music/config`**: **Public endpoint**, returns Web Player runtime paths, auth status, and public access rules.
- **`POST /api/music/auth`**: Validate player access password and issue `lx_player_session` cookie.
- **`POST /api/music/auth/logout`**: Invalidate player session.
- **`GET /api/music/auth/verify`**: Verify player session status.
- **`GET /js/config.js`**: Dynamically injects backend configuration into frontend `window.CONFIG`.

### 10.2 Native LX Sync Protocol Endpoints
- **`GET /hello`** (or `/<username>/hello`): Handshake and liveness probe.
- **`GET /id`** (or `/<username>/id`): Get server unique ID (`ServerId`).
- **`POST /ah`** (or `/<username>/ah`): Auth negotiation and client pairing.
- **`WebSocket Upgrade (WS)`**: Client upgrades HTTP connection to WebSocket Server for encrypted real-time sync.

## 11. Additional task APIs and route index

- `POST /api/music/user/list/reorder`: user token; JSON listId, orderedSongIds. Unlisted songs are appended; success is plain text.
- `GET /api/music/auto-link/candidates?custom=true`: matching candidates; omit custom for cache.
- `POST /api/music/auto-link/start`: JSON `keys`, `sources` (domestic `tx`, `wy`, `kg`, `kw`, `mg` and extended `apple`, `deezer`, `ytm`, `qishui`, `spotify`), `custom`, `concurrency`, `appleCountry`, `allowCrossLangDomestic`, `allowCrossLangExtended`; optional query `browseLocation`. Custom writes require `allowWriteCustomMusicDir`.
- `GET /api/music/auto-link/status?offset=0&limit=200`, `POST /api/music/auto-link/cancel`: inspect/cancel matching.
- Auto-link requires user token; success: `{"success":true,"data":...}`; business errors: HTTP 400, `{"success":false,"message":"..."}`.

See the [current route index](./routes.md) for all route entries and directly read fields.

## Backup and recovery API {#backup-api}

For scripting; see [Backup and recovery](../guide/backup-recovery.md) for UI instructions. Admin requests use `x-frontend-auth: <admin password>` and JSON requests use `Content-Type: application/json`. User tokens do not replace admin authentication. Check `success`, `errors` and endpoint-specific `message`/`error`, not only HTTP 200.

### Local archives and configuration history

| Method / path | Contract |
| --- | --- |
| `GET /api/backup/download` | ZIP using the saved WebDAV scope; no enabled WebDAV required; not an unconditional full-directory export |
| `POST /api/backup/upload` | Multipart field `backup` (also accepts `file`); restores local ZIP with current scope, without the WebDAV preview token |
| `GET /api/config/backups` | `success,list,autoBackupEnabled,retentionDays,intervalHours,scheduleTime,nextBackupAt,lastBackupAt`; timestamps are milliseconds, 0 means unavailable |
| `POST /api/config/backup-now` | Create config copy; `success,filename`, or `error` on failure |
| `GET /api/config/backups/download?file=<name>` | Download a configuration copy |
| `POST /api/config/backups/restore` | JSON `fileName`; config history restoration differs from data ZIP restoration |
| `DELETE /api/config/backups/<name>` | Delete a local configuration copy |

### WebDAV

| Method / path | Contract |
| --- | --- |
| `POST /api/webdav/test` | Read-only directory checks with saved settings; returns `success,message,checks`, not proof of write/delete permissions |
| `POST /api/webdav/sync` | Upload selected local types, not bidirectional merging |
| `POST /api/webdav/backup` | Optional JSON `force`, default false; create/upload ZIP |
| `GET /api/webdav/backups` | `success,backups`, entries: `filename,basename,size,time,timeStr` |
| `DELETE /api/webdav/backup` | JSON `filename` within configured ZIP directory, not query `file` |
| `POST /api/webdav/restore` | Preview, then confirm with returned token; example below |
| `GET /api/webdav/restore/tasks` | `success,tasks`: state, downloaded/applied counts, errors and `canRollback` |
| `POST /api/webdav/restore/tasks/<id>/rollback` | Restore retained pre-restore copies; rejects subsequent local changes |
| `DELETE /api/webdav/restore/tasks/<id>` | Delete local task/copies, not cloud backups; running/unresolved tasks cannot be deleted |
| `GET /api/webdav/logs` | Sync logs |
| `GET /api/webdav/progress` | SSE; also accepts query `auth`, which should not be exposed in shared links |

Preview request:

```json
{
  "preview": true,
  "mode": "files",
  "strategy": "missing",
  "keepCopies": true
}
```

- `mode`: `files` (incremental directory), `zip`, or `auto` (default; ZIP fallback only for missing directory/no selected files).
- `targetFilename`: optional ZIP filename from the backup list; omitted selects latest ZIP.
- `strategy`: `missing` or `overwrite`; API default is **overwrite**, not missing-only.
- `keepCopies`: defaults to true.
- Response includes `success,token,source,total,added,overwritten,merged,skipped,bytes,warnings,files`. `bytes` counts planned write bytes; ZIP preview downloads the complete compressed archive, so this is not its preview transfer estimate.

Confirm with `{"token":"returned-value"}` or cancel with `{"cancel":true,"token":"returned-value"}`. Plans expire after 15 minutes; configuration or local-file changes require a new preview. Execution returns `success,taskId,restored,backupDir,errors,restartRequired,message`; early failures may omit task fields. Manual restore enters maintenance mode and requires restart. Multi-file commit is not a filesystem atomic transaction.

`POST /api/webdav/sync-file` is a legacy single-file endpoint with JSON `path,action`; action is `upload` or `download`. It does not provide batch preview, transaction or rollback records. Prefer the preview flow for recovery.

### OpenList

| Method / path | Contract |
| --- | --- |
| `POST /api/openlist/test` | Optional `endpoint,username,password,token,root`, falling back to saved values; read-only, does not save |
| `POST /api/openlist/sync` | Optional `user,folder`; backup and enabled user-cache rules, returns `success,summary` |
| `GET /api/openlist/backups` | `success,list`; upload status is separate from content verification |
| `GET /api/openlist/metadata` | Current metadata job and count of primary records for this connection |
| `POST /api/openlist/metadata/start` | JSON `target`: `local`, `remote`, `both`; optional nonempty integer `ids` array, omitted for all current-connection records. Starts a background read-only metadata check |
| `POST /api/openlist/metadata/cancel` | Stop the metadata check; completed observations remain saved |
| `POST /api/openlist/retry` | JSON `id` |
| `POST /api/openlist/retry-batch` | JSON `ids` |
| `POST /api/openlist/delete` | JSON `ids`; explicit deletion may remove remote files; returns `deleted,remoteRemoved,remoteFailed` |
| `GET /api/openlist/restore/history` | Available recovery versions |
| `POST /api/openlist/restore` | Preview with `preview:true,mode,types,backupBeforeRestore,snapshotId`; returns `planToken`, counts, files and warnings |
| `POST /api/openlist/restore/jobs/start` | Same restore parameters plus `planToken`; returns `success,taskId`, runs in background |
| `GET /api/openlist/restore/jobs` | Tasks and `maintenance` state |
| `POST /api/openlist/restore/jobs/<id>/cancel` | Stop task |
| `POST /api/openlist/restore/jobs/<id>/resume` | Continue an eligible task; interrupted commit needs rollback handling first |
| `POST /api/openlist/restore/jobs/<id>/rollback` | Roll back, returning `restartRequired` |
| `DELETE /api/openlist/restore/jobs/<id>` | Delete task/local copies |
| `POST /api/openlist/integrity/preview` | Optional JSON `type,user,scope`: scope `changed` (default), `all`, `problems`; returns `token,total,bytes,unknown` |
| `POST /api/openlist/integrity/start` | JSON `token`, start manual content verification |
| `GET /api/openlist/integrity` | Current job and results |
| `POST /api/openlist/integrity/cancel` | Stop verification |

OpenList restore `mode` is `missing` or `overwrite` (default), unlike WebDAV's source-mode field. Optional `types` uses the five scope identifiers, defaulting to saved types. Omit `snapshotId` for current backup or supply a historical version. `backupBeforeRestore` defaults to true. WebDAV tokens, OpenList restore `planToken` and integrity tokens are not interchangeable.

Maintenance allows status/config reads, recovery management, rollback and restart; ordinary business APIs may return 503. Resume backup/playback after restart. Verification may read full remote bodies: `bytes` is the maximum body-read estimate and `unknown` counts unavailable upload fingerprints. Verification does not automatically repair files.


### Backup overview status

`GET /api/backup/status` requires `x-frontend-auth`. Returns `success,maintenance,webdav,openlist`; disabled providers return null. WebDAV exposes `running,restoring,nextSyncAt,nextZipAt,lastActivity,lastError`. OpenList exposes `running,checking,nextSyncAt,nextCheckAt,counts,lastRun,lastRecordAt,lastError`. Times are milliseconds; 0 means no scheduled run. Next times indicate scheduler checks, not guaranteed transfers. Runtime summaries reset at process restart; persistent file records are separate. No cloud file bodies are read. The UI hides details and execution actions for disabled services.

`POST /api/openlist/cache/rename` (admin auth) previews or applies renaming of existing local and cloud cache/download files according to the current `cache.namingPattern`. Supports `mode` (`preview` default | `apply`), `user`, `folder` (`cache` | `music`), `limit`, and `cloud` (default syncs cloud; `false` for local only). Mutually exclusive with active sync or integrity jobs.

---

## 13. Discover, MV and Qishui APIs

### 13.1 Discover and Personalized Radar (`/api/music/discover/*`)

| Method / path | Description and key parameters |
| --- | --- |
| `GET /api/music/discover` | Returns aggregated discovery payload; supports `songSources`, `playlistSources`, `albumSources`, `sceneSources`, `toplistSources`, `mvSources`, `podcastSources`, `convertOrder`, `autoConvert` (`0` to disable), `appleCountry`, `refresh=1` |
| `GET /api/music/discover/stream` | NDJSON stream (`application/x-ndjson`) pushing `{ key, data }` per section and `_done` on completion; also accepts `sections` |
| `GET /api/music/discover/scene` | Scene radio and roaming tracks; supports `sceneId`, `preference` (`familiar` / `fresh`), `count`, `playedIds`, `page`, `convertOrder`, `autoConvert` |
| `GET /api/music/discover/playlist` | Discovery playlist details with automatic cross-source conversion; requires `source`, `id`, optional `page`, `convertOrder`, `autoConvert` |
| `GET /api/music/discover/explore` | Parameterized platform exploration; requires `kind` plus section-specific `type`, `cat`, `cateId`, `area`, `source`, `page`, `limit`, `offset`, `id`, `initial`, `appleCountry` |
| `POST /api/music/discover/recommend` | Radar recommendations from seed tracks/playlists; JSON `seeds`, optional `sources`, `convertOrder`, `limit`, `excludeIds` |
| `POST /api/music/discover/convert` | Convert a single track to playable sources; JSON `song` (requires `name`), optional `convertOrder`, `skipCache` |
| `POST /api/music/discover/toplist-previews` | Batch-fill top 3 preview tracks for toplist cards; JSON `items` |

### 13.2 Multi-platform MV Resolution and Proxy (`/api/music/mv/*`)

| Method / path | Description and key parameters |
| --- | --- |
| `GET /api/music/mv/list` | List MVs associated with a track; requires `source`, optional `songmid`, `name`, `singer`, `mvId`, `mvList` (JSON string) |
| `GET /api/music/mv/url` | Fetch MV playback detail (highest quality + all resolutions); requires `source`, `id` |
| `GET /api/music/mv/proxy` | Same-origin HLS/media proxy supporting `Range`; requires `url` |
| `POST /api/music/mv/check` | Batch-check MV availability for tracks; JSON `songs` array |

### 13.3 Qishui Music Profile and Extensions (`/api/music/qishui/*`)

Profile and auth endpoints require user authentication (`x-user-token` / session):

| Method / path | Description |
| --- | --- |
| `GET / POST /api/music/qishui/profile` | Read or update Qishui user profile toggle, device state, and account status |
| `POST /api/music/qishui/device/regenerate` | Regenerate anonymous device credentials |
| `POST /api/music/qishui/device/custom` | Set custom device parameters |
| `POST /api/music/qishui/auth/qr/start` | Start QR login session |
| `GET /api/music/qishui/auth/qr/check` | Poll QR login status |
| `POST /api/music/qishui/auth/qr/cancel` | Cancel QR login |
| `POST /api/music/qishui/auth/logout` | Unbind Qishui account |
| `POST /api/music/qishui/feedback` | Report like/dislike feedback to Qishui |
| `GET /api/music/qishui/playlists` | List bound account's Qishui playlists |
| `GET /api/music/qishui/liked` | List bound account's liked tracks |
| `GET /api/music/qishui/recent` | List recently played tracks |
| `GET /api/music/qishui/playlist/detail` | Fetch Qishui playlist detail |
| `GET /api/music/qishui/search` | Search Qishui Music |
| `GET /api/music/qishui/artist` | Fetch Qishui artist detail |
| `POST /api/music/qishui/share/resolve` | Resolve a Qishui share link |
| `POST /api/music/qishui/playlist/edit` | Edit a Qishui playlist |
| `POST /api/music/qishui/match` | Match Qishui tracks to playable sources |

### 13.4 Pinned Leaderboards (`/api/music/leaderboard/pin*`)

Requires user authentication (`x-user-token` / session).

- `GET /api/music/leaderboard/pins`: List the current user's pinned leaderboards.
- `POST /api/music/leaderboard/pin`: Pin or unpin a leaderboard; JSON requires `source`, `bangid`, optional `name`, `pinned` (toggles if omitted).

---

## 14. Self-Update APIs (Admin Auth)

All endpoints require `x-frontend-auth: <Admin Password>`:

| Method / path | Description |
| --- | --- |
| `GET /api/update/check` | Check for new GitHub releases; `force=1` bypasses cache |
| `GET /api/update/status` | Query current update download/apply state |
| `POST /api/update/download` | Start background download of the release package |
| `POST /api/update/apply` | Apply downloaded server ZIP update |
| `POST /api/update/open-installer` | Open downloaded desktop installer or containing folder; JSON `action` (`launch` / `folder`) |
