# 服务端 API 参考

LX Sync Server 提供了多种 RESTful 风格的 API 接口，用于自动化获取和操控同步服务器数据以及状态。

## 概述

为了确保安全性，API 要求进行鉴权。目前主要支持以下两种鉴权方式：

1. **管理员鉴权 (`x-frontend-auth`)**: 使用管理终端的全局口令（`admin.password`）。用于敏感的服务控制、用户管理及全局数据提取。
2. **用户 Token 鉴权 (`x-user-token`)**: 使用通过登录接口获取的动态 Session Token 或管理面板生成的持久化 API Token。用于操作特定用户的数据（如歌单、设置、缓存等）。

Web 播放器另有 `lx_player_session` Cookie，公开访问受播放器认证和公共权限配置控制。`x-user-name` 不能替代用户 Token；各路由的权限规则以其处理逻辑为准。

多数数据接口使用 JSON。媒体返回二进制，进度订阅可能使用 SSE，部分成功或错误响应为纯文本；调用方应检查 HTTP 状态和 Content-Type。

完整入口及直接读取的参数见 [当前路由索引](./routes.md)。

---

## 1. 认证与账户管理 API

### 1.1 管理员：服务状态 (`GET /api/status`)

获取同步服务器整体内存消耗、设备在线情况、运行时间汇总状态。

- **Header Auth**: `x-frontend-auth: <Admin Password>`

### 1.2 管理员：用户管理 (`/api/users`)

- **Header Auth**: `x-frontend-auth: <Admin Password>`
- `GET /api/users`: 获取所有用户列表及密码、权限配置。
- `POST /api/users`: 创建新用户 (`{"name": "...", "password": "..."}`)。
- `PUT /api/users`: 修改用户信息 (重命名、修改密码或权限) (`{"name": "...", "newName": "...", "password": "...", "enableCustomMusicDir": false, "customMusicDir": "...", "allowOperateCustomMusicDir": false, "allowWriteCustomMusicDir": false}`)。
- `DELETE /api/users`: 删除用户 (`{"names": ["..."], "deleteData": true}`)。

### 1.3 用户：登录获取 Token (`POST /api/user/login`)

使用用户名密码登录并颁发 Token。

- **Body**: `{"username": "...", "password": "..."}`
- **响应**: `{"success": true, "token": "lx_tk_...", "username": "..."}`

### 1.4 用户：登出 (`POST /api/user/logout`)

注销当前的 Session Token。

- **Header Auth**: `x-user-token: <Token>`

### 1.5 用户：认证有效性检查 (`GET /api/user/auth/verify`)

检查当前 Token 是否还有效。

- **Header Auth**: `x-user-token: <Token>`

### 1.6 服务健康检查 (`GET / HEAD /api/health`)

无需鉴权的健康检查接口，适用于容器探活或反向代理监控；`GET` 返回 `{"status":"ok"}`，`HEAD` 返回空响应体与 `200 OK`。

---

## 2. Token 安全管理 API

用于在管理面板或客户端管理持久化的 API Token。要求使用 `x-user-token` 进行鉴权。

- `GET /api/user/token/config`: 获取当前用户的 Token 认证配置（是否开启及列表）。
- `POST /api/user/token/config`: 开启或关闭 Token 认证功能 (`{"enabled": true/false}`)。
- `POST /api/user/token/add`: 生成新的持久化 API Token (`{"name": "名称", "expireDays": 7}`)。
- `POST /api/user/token/remove`: 删除指定 Token (`{"token": "..."}`)。
- `POST /api/user/token/update`: 更新 Token 信息（名称、有效期）。
- `POST /api/user/token/toggle`: 禁用或启用某个已生成的 Token。
- `GET /api/user/token/logs`: 获取特定 Token 的审计/访问日志（需传入 `tokenMasked` 参数）。

---

## 3. 数据与同步 API

此类接口用于管理用户的核心同步数据。

### 3.1 歌单管理

- `GET /api/user/list`: 获取用户当前完整歌单数据。
- `POST /api/user/list`: 全量覆盖更新用户歌单数据（会触发同步广播）。
- `POST /api/music/user/list/remove`: 批量删除指定歌单中的歌曲 (`{"listId": "...", "songIds": [...]}`)。

### 3.2 历史快照 (Snapshot)

- `GET /api/data/snapshots`: 获取快照列表。
- `GET /api/data/snapshot`: 获取特定快照的数据。
- `POST /api/data/restore-snapshot`: 恢复到指定快照。
- `POST /api/data/delete-snapshot`: 删除特定快照。
- `POST /api/data/upload-snapshot`: 手动上传备份快照。

### 3.3 用户设置与音效

- `GET /api/user/settings`: 获取用户应用设置。
- `POST /api/user/settings`: 更新用户应用设置。
- `GET /api/user/sound-effects`: 获取用户均衡器/音效设置。
- `POST /api/user/sound-effects`: 更新用户音效设置。

---

## 4. 多媒体核心 API (Web Player 支持)

### 4.1 搜索与提示

- `GET /api/music/search`: 音乐搜索（支持 `kw`, `kg`, `tx`, `wy`, `mg` 及扩展源 `local`, `apple`, `deezer`, `ytm`, `qishui`, `spotify`）。
- `GET /api/music/search/sources`: 获取当前可用的搜索源列表（支持可选查询参数 `appleCountry`）。
- `GET /api/music/tipSearch`: 搜索关键词联想提示。
- `GET /api/music/hotSearch`: 各平台实时热搜榜单。

#### 搜索参数与返回格式

| 查询参数 | 说明 |
| --- | --- |
| `name` | 必填关键词，缺失返回 HTTP 400 文本 `Missing name` |
| `source` | `kw`（默认）、`kg`、`tx`、`wy`、`mg` 及扩展源 `local`、`apple`、`deezer`、`ytm`、`qishui`、`spotify`；聚合搜索由前端分别请求各源，不支持 `source=all` |
| `type` | `song`（默认）、`singer`、`album`、`playlist`，支持情况取决于音源 |
| `page` | 默认 1；歌曲搜索仅在显式传入正数 `limit` 时用于上游分页 |
| `limit` | 歌曲：正数表示只取指定页，实际每页数量不超过该源上限；省略或非正数则从第一页连续拉取。其他类型默认每页 20 条 |
| `appleCountry` | 可选，Apple Music 国家/地区代码（如 `cn`、`us`、`jp`），用于 `source=apple` 或 `/api/music/search/sources` |

```http
GET /api/music/search?name=周杰伦&source=kw
GET /api/music/search?name=周杰伦&source=kw&page=2&limit=20
```

成功响应为对象，**不是裸数组**，调用方读取 `data.list`。以下仅展示结构，歌曲字段因音源而异：

```json
{
  "list": [],
  "total": 100,
  "allPage": 5,
  "pageSize": 20,
  "fetchedPages": 2,
  "stopReason": "single-page",
  "hasMore": true,
  "source": "kw"
}
```

- `total/allPage` 是平台自报值（缺失时后端回退计算），可能是估算值。实际收到的条数和本地分页应使用 `list.length`。
- `fetchedPages` 实际记录最后取回的上游页码；单页请求第 2 页时值为 2，不表示本次请求取了两页。
- 连续拉取在后续页请求前检查 60 页、4000 条、15 秒预算；条数和时间不是精确硬上限或 HTTP 超时。
- `stopReason`：`all-pages`、`single-page`、`empty-page`、`repeat-page`、`page-cap`、`page-wall`、`item-budget`、`time-budget`。
- `hasMore` 标识预算或页数墙等截断；单页模式仅按本页是否达到 `pageSize` 推断。空页、重复页或取完上游页数时为 false，不保证平台全部歌曲均已取到。
- 歌手、专辑、歌单搜索返回 `list,total,allPage,pageSize,fetchedPages,source`，不含 `hasMore/stopReason`。
- 不支持的音源/类型或第一页失败，返回 HTTP 500 与 `{ "error": "...", "code": 500 }`；后续页失败可能返回已有结果并标记 `page-wall`。

`GET /api/music/tipSearch` 使用 `name,source` 参数，返回提示数组；缺少关键词或上游失败时返回 `[]`。

### 4.2 广场与榜单

- `GET /api/music/songList/tags`: 获取歌单分类标签。
- `GET /api/music/songList/list`: 获取指定标签的精选歌单列表。
- `GET /api/music/songList/detail`: 获取歌单详情（完整歌曲列表）。
- `GET /api/music/leaderboard/boards`: 获取排行榜分类。
- `GET /api/music/leaderboard/list`: 获取排行榜内的歌曲。

### 4.3 播放与歌词

- `POST /api/music/url`: 获取音乐播放直链。
  - **Header Support**: 可选 `x-req-id` 用于 SSE 进度追踪。
  - **Progress**: 可通过 `GET /api/music/progress?reqId=xxx` 订阅 SSE 获取自定义源解析进度。
- `GET / POST /api/music/lyric`: 获取歌词。支持 `albumName`、`publicLyricFallback`（`0`/`1`，是否允许开源歌词兜底）及 `lyricScript`（`s` 简体 / `t` 繁体，按需进行简繁转换）。
- `POST /api/music/comment`: 获取歌曲评论（支持 hot/new 类型）。

### 4.4 下载与转发 (`GET /api/music/download`)

代理下载音乐文件，支持自动注入 ID3 标签。

- **Params**: `url`, `filename`, `tag=1` (注入标签), `name`, `singer`, `album`, `pic`。

---

## 5. 服务端文件缓存 API

用户可以通过接口管理缓存在服务器上的音乐文件和歌词。

- `GET /api/music/cache/stats`: 获取当前用户的缓存统计（文件数、占用空间）。
- `GET /api/music/cache/list`: 获取详细的缓存文件列表。
- `POST /api/music/cache/download`: 触发服务器后台下载歌曲并缓存。
- `POST /api/music/cache/remove`: 删除指定的缓存文件。
- `POST /api/music/cache/clear`: 清理所有音乐缓存。
- `GET / POST /api/music/cache/lyric`: 保存或读取歌词缓存（`GET` 支持 `lyricScript`：`s`/`t` 简繁转换）。

### 5.1 自定义音乐目录与洗版 (`/api/music/custom/*`)

允许配置了 `enableCustomMusicDir` 的用户挂载并管理服务器上的本地音乐文件。

- `GET /api/music/custom/list`: 获取自定义目录歌曲列表。
- `POST /api/music/custom/sync`: 触发服务器重新扫描同步自定义目录数据。
- `GET /api/music/custom/file`: 获取单个音频文件流。
- `GET /api/music/custom/cover`: 获取音频内嵌封面图片流。
- `POST /api/music/custom/remove`: 删除音频文件及数据（要求用户开启 `allowOperateCustomMusicDir` 权限）。
- `POST /api/music/custom/link`: 手动关联并重写音频 ID3 标签信息（要求用户开启 `allowWriteCustomMusicDir` 权限）。
- `POST /api/music/custom/updateMetadata`: 批量抓取网上元数据并覆写本地文件（要求用户开启 `allowWriteCustomMusicDir` 权限）。
- `POST /api/music/custom/embedLyric`: 批量将歌词写入本地文件 USLT 标签中（要求用户开启 `allowWriteCustomMusicDir` 权限）。
- `POST /api/music/remaster/start`: 启动音质替换下载任务（自定义目录要求 `allowOperateCustomMusicDir`）。`targetQuality` 与非空 `filenames` 数组必填，单次最多 10000 个文件；`isCustomDir` 用于明确目录类型。不是本地编码转码接口。

---

## 6. 自定义源管理 API

- `GET /api/custom-source/list`: 获取已导入的自定义源列表。
- `POST /api/custom-source/import`: 在线导入自定义源脚本。
- `POST /api/custom-source/upload`: 上传本地脚本文件。
- `POST /api/custom-source/toggle`: 启用或禁用某个源。
- `POST /api/custom-source/delete`: 删除自定义源。
- `POST /api/custom-source/reorder`: 对自定义源进行排序。
- `POST /api/custom-source/check-updates`: 检查自定义源脚本更新（可选请求体 `{ "username"?: "...", "sourceId"?: "...", "sourceIds"?: ["..."] }`）。

---

## 7. 全局系统配置 API (管理员权限)

用于管理后台对服务器核心行为的实时调整。要求 `x-frontend-auth` 鉴权。

- `GET /api/config`: 获取服务器当前的所有可配置项（含环境变量覆盖后的最终值）。
- `POST /api/config`: 增量更新全局配置。
  - **支持配置项**: 包括 `admin.path`, `player.path`, `subsonic.enableDebug`, `subsonic.onlineSearch`, `subsonic.onlineSearchMode`, `subsonic.onlineSearchSources`, `subsonic.lyricTranslation`, `artist.maxFetchPages`, `cache.namingPattern`, `system.allowUnsafeVM` 等。
  - **参数示例**: `{"admin.path": "/admin", "player.path": "", "subsonic.enableDebug": false}`
  - **路径校验规则**: `admin.path` 与 `player.path` 必须以 `/` 开头或为空字符串，两者不能冲突相同且不能以 `/api` 开头。
- `POST /api/admin/reload`: 重新加载服务器 `config.js` 与 `users.json` 数据及用户自定义音源 API。
- `POST /api/restart`: 安全重启服务器进程。

---

## 8. Web 播放器专属 API

专为 Web 播放器前端逻辑设计的接口，支持基于 Session 的访问。

### 8.1 基础配置与认证
- `GET /api/music/config`: **公开接口**，获取 Web 播放器的运行状态及基础路径配置。
  - **响应示例**: `{"admin.path": "/admin", "player.path": "", "player.enableAuth": false, "user.enablePublicRestriction": true}`
- `POST /api/music/auth`: 校验访问密码，成功后下发 `lx_player_session` HttpOnly Cookie。
- `POST /api/music/auth/logout`: 彻底注销当前的 Session 会话。
- `GET /api/music/auth/verify`: 检查当前 Session 是否依然有效。

### 8.2 增强元数据详情
- `GET /api/music/artistDetail`: 获取歌手精美详情。
  - **Params**: `source` (tx/wy), `id` (歌手Mid/ID)。
  - **Return**: 含 `name`, `desc`, `avatar`, `fans` 等。
- `GET /api/music/artistAlbums`: 分页获取歌手的专辑列表。
- `GET /api/music/artistSongs`: 服务端连续拉取歌手歌曲并返回数组，受 `artist.maxFetchPages` 限制（默认 20 页，每页 100 条），不保证取满。
- `GET /api/music/albumSongs`: 获取指定专辑内的所有音轨详情。

### 8.3 实时进度 (SSE)
- `GET /api/music/progress?reqId=xxx`: 通过 Server-Sent Events (SSE) 实时订阅外链解析、缓存进度等流式信息。


## 9. VueFinder 文件管理接口（管理员）

当前处理器为 `src/server/integrations/fileManager.ts`，旧 ElFinder connector 以及 PUT/DELETE `/api/files` 调用方式已不适用。操作使用 `x-frontend-auth`；仅媒体 GET/HEAD 还可使用 `POST /api/files/session` 签发的一小时 HttpOnly `lx_files` Cookie，服务器重启后失效。

使用虚拟路径：`root://` 为服务运行目录，`data://` 为数据目录，不接受主机绝对路径。

| 方法 / 路径 | 参数 / 行为 |
| --- | --- |
| `POST /api/files/session` | 签发媒体 Cookie，返回存储列表与上传限制 |
| `GET /api/files` | 查询 `path=root://`；返回 `storages,dirname,files,read_only` |
| `GET /api/files/search` | 查询 `path,filter,deep=1,size=all/small/medium/large` |
| `GET/HEAD /api/files/preview`, `GET/HEAD /api/files/download`, `GET/HEAD /api/files/thumbnail` | 查询 `path`；预览与下载支持 Range，缩略图返回 WebP |
| `POST /api/files/upload` | multipart/form-data：`path`、文件、可选 `overwrite=1`；单文件上限 1 GiB |
| `POST /api/files/create-file`, `POST /api/files/create-folder` | JSON path, name |
| `POST /api/files/rename` | JSON path, item, name |
| `POST /api/files/delete` | JSON path, items:[{path:"data://example.txt"}] |
| `POST /api/files/copy`, `POST /api/files/move` | JSON destination, sources:["data://example.txt"] |
| `POST /api/files/save` | JSON `path,content`；仅支持 8 MiB 内文本 |
| `POST /api/files/archive` | JSON `destination`（或 `path`）、`name`、`items:[{path:"data://example.txt"}]`；创建 ZIP |
| `POST /api/files/unarchive` | JSON `destination`（或 `path`）、`item`（ZIP 虚拟路径）；解压 ZIP |

错误返回对应 HTTP 状态及 `{"message":"..."}`。

## 10. 自动匹配与歌单排序

- `POST /api/music/user/list/reorder`：用户 Token 鉴权；JSON `listId,orderedSongIds`，未列出的歌曲追加到末尾，成功返回文本。
- `GET /api/music/auto-link/candidates?custom=true`：获取自定义目录候选；省略 custom 使用缓存目录。
- `POST /api/music/auto-link/start`：JSON `keys,sources,custom,concurrency,appleCountry,allowCrossLangDomestic,allowCrossLangExtended`；`sources` 除国内平台外还支持扩展源 `apple`、`deezer`、`ytm`、`qishui`、`spotify`（`appleCountry` 指定 Apple Music 区域，后两项分别控制国内源与扩展源的跨语言歌手匹配）；查询参数 `browseLocation` 指定本次浏览位置，自定义目录写入需要 `allowWriteCustomMusicDir`。
- `GET /api/music/auto-link/status?offset=0&limit=200`、`POST /api/music/auto-link/cancel`：查看或取消自动匹配。
- 自动匹配要求用户 Token；成功响应 `{ "success": true, "data": ... }`，业务错误返回 HTTP 400 与 `{ "success": false, "message": "..." }`。
- 洗版另支持 `GET /api/music/remaster/status?offset=0&limit=200`、`POST /api/music/remaster/cancel`；启动参数为 `targetQuality,filenames,isCustomDir`。

其余缓存、下载队列、同步下载、后台任务、备份与管理接口见 [当前路由索引](./routes.md)。

## 11. 缓存目录、下载队列与后台任务

缓存接口根据用户身份及公共缓存权限决定是否允许操作；不能把管理员鉴权头当作所有用户端点的通用凭据。

| 接口 | 用途 / 主要参数 |
| --- | --- |
| `POST /api/music/cache/config` | 设置 `location`（root/data）、`namingPattern`、`customNamingTemplate` 与 `downloadDirTemplate`；具名用户需要身份验证，公共用户及全局命名配置受管理员权限约束 |
| `GET /api/music/cache/directories` | 获取当前目录信息 |
| `POST /api/music/cache/sync` | 重新扫描缓存索引 |
| `GET /api/music/cache/subdirs` | 列出缓存子目录 |
| `POST /api/music/cache/mkdir`、`POST /api/music/cache/categorize` | 创建子目录、分类移动 |
| `POST /api/music/cache/subdirs/rename`、`POST /api/music/cache/subdirs/delete` | 子目录重命名、删除 |
| `POST /api/music/cache/rename`、`POST /api/music/cache/move`、`POST /api/music/cache/switch-base` | 批量重命名与按子目录模板整理（支持 `dryRun`、`renameFiles`、`applyDirTemplate`、`preserveManualSubPath`、`conflictStrategy: 'suffix' \| 'skip'`）、`cache`/`music` 互转（移入 `music` 自动套用目录与命名模板）及存储位置切换 |
| `GET / POST / DELETE /api/music/naming-presets` | 读取、新增或删除用户自定义文件命名/子目录预设（持久化至各用户 `data.json`） |
| `GET / PUT /api/music/naming-platform-templates` | 读取或保存按音乐平台（`tx`/`wy`/`kg`/`kw`/`mg`/`local`）独立覆盖的命名与子目录模板 |
| `GET /api/music/naming-preview-samples` | 获取当前用户真实曲库抽样元数据，供可视化命名模板工作室实时预览对比 |
| `POST /api/music/cache/select` | 在当前认证用户范围内查找完整的本地音频，不访问音源或 OpenList。请求体最多 24 KiB，包含 1–8 个歌曲标识（`id`、`source`、`name`、`singer`、`interval`）。命中返回文件地址、实际音质、目录及从零开始的 `memberIndex`。 |
| `GET /api/music/cache/check`、`GET /api/music/cache/cover` | 检查缓存、读取封面 |
| `GET /api/music/cache/queue` | 获取服务端持久下载队列 |
| `POST /api/music/cache/queue` | 入队：`tasks` 数组，可选 `concurrency,namingPattern`；全局命名修改需要管理员权限 |
| `POST /api/music/cache/queue/concurrency` | 调整队列并发 |
| `POST /api/music/cache/queue/resume`、`POST /api/music/cache/queue/remove` | 恢复或移除队列任务 |
| `POST /api/music/cache/stop`、`GET /api/music/cache/progress` | 停止下载、查询进度 |
| `GET /api/music/cache/lyric`、`POST /api/music/cache/lyric` | 读取、保存歌词缓存（`GET` 支持 `lyricScript`：`s`/`t`） |
| `POST /api/music/cache/lyric/clear` | 清空歌词缓存 |
| `GET /api/music/cache/lyric/orphans`、`POST /api/music/cache/lyric/orphans/delete` | 查找与删除孤立歌词 |
| `POST /api/music/cache/link`、`POST /api/music/cache/updateMetadata` | 手动关联、更新元数据 |
| `GET /api/music/cache/embedLyric`、`POST /api/music/cache/embedLyric` | 查看歌词嵌入状态（`GET` 支持 `lyricScript`：`s`/`t`）、执行嵌入 |
| `GET /api/music/custom/embedLyric` | 查看自定义目录歌词嵌入状态（支持 `lyricScript`：`s`/`t`） |
| `POST /api/music/identify` | 识别本地音频 |
| `POST /api/music/quality/size` | 探测音质文件大小 |

### 同步下载

- `GET /api/user/sync-download/status`：同步状态及配置。
- `PUT /api/user/sync-download/settings`：更新同步下载设置（支持 `skipExisting` 开启「本地已有直接跳过」、`applyDirTemplate` 等字段）。
- `POST /api/user/sync-download/trigger`：手动启动。
- `POST /api/user/sync-download/cancel`、`POST /api/user/sync-download/pause`：取消或暂停。
- `GET /api/user/sync-download/progress`：查询同步进度。
- `POST /api/user/sync-download/migrate-storage`：迁移同步下载存储。
- `POST /api/user/sync-download/reorganize`：按 `applyDirTemplate` 布尔值实时重组已同步歌单目录（开启则移动至 `<歌单名>/<模板子目录>/歌曲`，关闭则恢复平铺至 `<歌单名>/歌曲`，支持 `root`/`data`/`custom`）。

### 定时任务

- `GET /api/tasks/status`：任务状态，别名 `/api/music/tasks/status`。
- `POST /api/tasks/trigger?id=network_list_autocheck`：手动触发；同步下载可使用 `id=sync_download_task`，别名 `/api/music/tasks/trigger`。
- `GET /api/tasks/user-data?task=network_list_autocheck`：读取任务通知状态；POST 请求体 `listId` 清除指定歌单更新标记。
- `GET /api/tasks/user-data?task=sync_download_task`：读取同步下载数据；POST 请求体 `{ "action": "trigger" }` 可触发同步。
- user-data 另有 `/api/music/tasks/user-data` 别名。任务临时用户数据在重启后清除，不能作为持久化历史。

## 12. 收藏、音源与运维补充

- `GET/POST /api/user/library/artists`、`GET/POST /api/user/library/albums`：读取或覆盖收藏歌手、专辑。
- `GET/POST /api/user/dislike/library/artists`、`GET/POST /api/user/dislike/library/albums`：读取或更新不喜欢的歌手、专辑。
- `GET /api/music/dislike`、`POST /api/music/dislike/add`、`POST /api/music/dislike/remove`：读取、添加、删除不喜欢规则。
- `GET /api/music/songList/search`、`GET /api/music/songList/userPlaylist`：搜索平台歌单、读取平台用户公开歌单。
- `POST /api/custom-source/validate`、`POST /api/custom-source/update`、`POST /api/custom-source/update-platforms`：验证、更新源脚本及平台映射。
- `POST /api/login`、`POST /api/admin/verify`：验证管理员密码；不替代后续操作所需的鉴权头。
- `GET /api/config/backups`、`POST /api/config/backup-now`、`GET /api/config/backups/download`、`DELETE /api/config/backups/<filename>`、`POST /api/config/backups/restore`：配置备份管理。
- `POST /api/config/test-proxy`：测试代理；`GET /api/logs`、`GET /api/stats`：日志与统计。
- `GET /api/backup/download`、`POST /api/backup/upload`：导出、导入数据备份。
- `POST /api/webdav/test`、`POST /api/webdav/sync`、`POST /api/webdav/sync-file`：测试连接、完整同步、单文件同步。
- `POST /api/webdav/backup`、`GET /api/webdav/backups`、`DELETE /api/webdav/backup`、`POST /api/webdav/restore`：远程备份管理。
- `GET /api/webdav/logs`、`GET /api/webdav/progress`：同步日志与 SSE 进度。

### 评分与不喜欢联动 {#rating-api}

| 方法 / 路径 | 认证 | 请求与返回要点 |
| --- | --- | --- |
| `GET /api/music/ratings` | 用户认证 | 返回 `version,pending,ratings,origins,songs`，只读取当前账号 |
| `POST /api/music/ratings` | 用户认证 | 默认写入 `song` 与整数 `rating`（0–5，0 清除）；返回保存结果，可带 `warning`，警告不代表评分未保存 |
| `GET /api/music/rating-preferences` | 用户认证 | 返回 `dislikeAutoRating`，默认 false |
| `POST /api/music/rating-preferences` | 用户认证 | JSON `dislikeAutoRating` 必须是布尔值；保存后返回设置 |
| `GET /api/music/subsonic-preferences` | 用户认证 | 返回当前账号的 `addToDefaultList`（默认 false）与后端权限 `permissionEnabled` |
| `POST /api/music/subsonic-preferences` | 用户认证 | JSON `addToDefaultList` 必须是布尔值；后台未开启 `subsonic.addToDefaultList` 时返回 403 |
| `GET /api/data/rating-sync?user=<账号>` | 管理员认证 | 返回该账号的 `pending,version` |
| `POST /api/data/rating-sync?user=<账号>` | 管理员认证 | 重试该账号待处理的评分同步任务 |
| `POST /api/subsonic/sync-link` | 管理员认证 | JSON `user,direction,preview,reconcile`，执行或预览评分与不喜欢规则同步 |

`POST /api/music/ratings` 也接受 `operation`：`version` 查询版本，`retryFailed` 重试任务，`exportBackup` 导出评分备份，`resolve` 批量解析最多 100 个 `songs`，可用 `includeDetails=true` 请求详情。各操作的响应结构不同，不统一包装为 `success`。

`sync-link` 的 `direction` 必须为 `ratingToDislike` 或 `dislikeToRating`，前者要求启用并保存 `subsonic.linkRatingToDislike`。建议显式使用 `preview:true` 检查候选，再明确执行：普通同步仅在 `preview===true` 时预览；`ratingToDislike` 且 `reconcile:true` 时默认预览，只有 `preview:false` 执行。该端点的 HTTP 400 错误体可为纯文本，不能假定为 JSON。

### OpenList 连接状态 {#openlist-connection}

`GET /api/openlist/connection` 使用管理员认证，读取已记录的连接状态；`POST` 使用已保存配置主动探测。成功返回 `{ success: true, connection }`。POST 探测在线时还会在后台触发待检查记录核验，不是无副作用的查询。连接状态与历史文件内容校验结果是不同维度；探测失败返回 HTTP 500 与 `error`，其他方法返回 405。

### 仪表盘概览 {#dashboard-overview}
`GET /api/dashboard/overview` 使用 `x-frontend-auth: <管理员密码>`，无需查询参数，认证失败返回 HTTP 401。成功响应为 JSON，并设置 `Cache-Control: no-store`。

| 响应字段 | 含义 |
| --- | --- |
| `success` | 成功时为 `true` |
| `logs.totals` | 最近 24 小时窗口内的 `info`、`warn`、`error` 计数 |
| `logs.buckets` | 最近 12 个滚动小时桶，含毫秒时间戳 `t` 与各级别计数 |
| `logs.recent` | 最多 8 条近期警告/错误，按新到旧返回；含 `time`、`level`、`msg`，消息最多 200 字符 |
| `disk` | 数据目录所在文件系统的 `total`、`free`，单位字节；无法读取时为 `null` |
| `heap` | `used` 为进程 RSS，`total` 为系统总内存，`external` 为进程外部内存，均为字节；并非 V8 堆使用量与堆上限 |
| `services` | WebDAV、OpenList、公共收藏的启用配置，以及恢复维护状态；不是远端连通性检查 |
| `node`、`pid` | Node.js 版本与进程 ID |

日志只读取 `app.log` 末尾最多 512 KiB 后按时间筛选，不读取轮转文件。高日志量时统计可能不覆盖完整 24 小时；日志不可读取或格式不匹配时，可返回空统计，不能据此判断没有发生错误。小时桶按请求时刻向前滚动，不对齐整点。

Subsonic 的协议范围与本地库行为另见 [本地音乐库说明](../guide/subsonic-local-library.md) 和 [协议支持](./subsonic.md)。

## 备份与恢复接口 {#backup-api}

本节用于脚本集成；后台操作步骤见 [备份与恢复](../guide/backup-recovery.md)。这些管理接口使用 `x-frontend-auth: <管理员密码>`，JSON 请求使用 `Content-Type: application/json`。用户 Token 不能代替管理员密码。不要只按 HTTP 200 判断成功，还要检查 `success`、`errors` 及各接口的 `message`/`error`。

### 本地导入导出与配置历史

| 方法 / 路径 | 请求与返回要点 |
| --- | --- |
| `GET /api/backup/download` | 返回 ZIP；使用已保存的 WebDAV 类型范围，无需启用 WebDAV，不是无条件全目录导出 |
| `POST /api/backup/upload` | multipart 文件字段 `backup`（也兼容 `file`）；按当前范围恢复本地 ZIP，不使用下面的 WebDAV 预览 token |
| `GET /api/config/backups` | `success,list,autoBackupEnabled,retentionDays,intervalHours,scheduleTime,nextBackupAt,lastBackupAt`；时间为毫秒时间戳，0 表示暂无 |
| `POST /api/config/backup-now` | 立即保存配置副本，返回 `success,filename`，失败可返回 `error` |
| `GET /api/config/backups/download?file=<文件名>` | 下载指定配置副本 |
| `POST /api/config/backups/restore` | JSON `fileName`；恢复配置历史，不等同于数据 ZIP 恢复 |
| `DELETE /api/config/backups/<文件名>` | 删除指定本地配置副本 |

### WebDAV

| 方法 / 路径 | 请求与行为 |
| --- | --- |
| `POST /api/webdav/test` | 使用已保存配置，只检查目录读取；返回 `success,message,checks`，不验证写入/删除能力 |
| `POST /api/webdav/sync` | 上传所选类型的本地文件，不做双向合并 |
| `POST /api/webdav/backup` | JSON 可选 `force`，默认 `false`；创建并上传 ZIP |
| `GET /api/webdav/backups` | 返回 `success,backups`；条目含 `filename,basename,size,time,timeStr` |
| `DELETE /api/webdav/backup` | JSON `filename`，必须位于配置的 ZIP 目录；不是查询参数 `file` |
| `POST /api/webdav/restore` | 先预览，再使用返回的 token 确认，详见下例 |
| `GET /api/webdav/restore/tasks` | 返回 `success,tasks`；含状态、下载/写入数量、错误与 `canRollback` |
| `POST /api/webdav/restore/tasks/<id>/rollback` | 回退保留的恢复前副本；拒绝覆盖恢复后的新修改 |
| `DELETE /api/webdav/restore/tasks/<id>` | 删除本地任务及副本，不删除云端备份；运行中/待故障处理任务拒绝删除 |
| `GET /api/webdav/logs` | 同步日志 |
| `GET /api/webdav/progress` | SSE；也支持查询参数 `auth`，避免在可分享链接中携带凭据 |

预览请求：

```json
{
  "preview": true,
  "mode": "files",
  "strategy": "missing",
  "keepCopies": true
}
```

- `mode`：`files`（增量目录）、`zip`、`auto`（默认，目录无所选文件或不存在时尝试 ZIP）。
- `targetFilename`：ZIP 模式下可指定备份列表中的文件名，省略选择最新 ZIP。
- `strategy`：`missing`（仅补缺失）或 `overwrite`（覆盖同名）；API 默认 **overwrite**，不要省略后误以为是仅补缺失。
- `keepCopies`：默认 `true`，保留恢复前副本。
- 返回包含 `success,token,source,total,added,overwritten,merged,skipped,bytes,warnings,files`。`bytes` 是计划写入文件的字节数；ZIP 预览需要下载完整压缩包，不应将此值当作预览流量。

确认时仅发送 `{"token":"预览返回值"}`；取消发送 `{"cancel":true,"token":"预览返回值"}`。预览有效期 15 分钟，配置或本地文件变化需重新预览。执行返回包含 `success,taskId,restored,backupDir,errors,restartRequired,message`（失败早于创建任务时部分字段不存在）。手动恢复需要维护状态与重启；跨文件提交不是文件系统原子事务。

`POST /api/webdav/sync-file` 是单文件兼容入口，JSON 为 `path,action`，`action` 为 `upload` 或 `download`。它不具备整批恢复的预览、事务及回退记录；常规恢复应使用上述预览流程。

### OpenList

| 方法 / 路径 | 请求与行为 |
| --- | --- |
| `POST /api/openlist/test` | 可传 `endpoint,username,password,token,root`，未传使用已保存配置；只读测试，不保存 |
| `POST /api/openlist/sync` | 可选 `user,folder`；备份并执行已启用用户缓存规则，返回 `success,summary` |
| `GET /api/openlist/backups` | 返回 `success,list`；常规上传状态不等于完整内容校验结果 |
| `GET /api/openlist/metadata` | 当前轻量检查任务、当前连接的主文件记录数量 |
| `POST /api/openlist/metadata/start` | JSON `target` 为 `local`、`remote` 或 `both`；可传非空整数数组 `ids`，省略时检查当前连接全部记录。后台只读检查元信息，不传输正文、不删除文件 |
| `POST /api/openlist/metadata/cancel` | 停止轻量检查，保留已完成观察结果 |
| `POST /api/openlist/retry` | JSON `id` |
| `POST /api/openlist/retry-batch` | JSON `ids` |
| `POST /api/openlist/delete` | JSON `ids`；显式删除操作可能删除远端文件，返回 `deleted,remoteRemoved,remoteFailed` |
| `GET /api/openlist/restore/history` | 可恢复的云端历史版本 |
| `POST /api/openlist/restore` | 扫描预览：`preview:true,mode,types,backupBeforeRestore,snapshotId`；返回 `planToken` 及数量、文件清单、警告 |
| `POST /api/openlist/restore/jobs/start` | 提交相同恢复参数和 `planToken`，返回 `success,taskId`，任务后台运行 |
| `GET /api/openlist/restore/jobs` | 恢复任务列表及 `maintenance` 状态 |
| `POST /api/openlist/restore/jobs/<id>/cancel` | 停止任务 |
| `POST /api/openlist/restore/jobs/<id>/resume` | 继续可恢复任务；提交中断需先处理回退 |
| `POST /api/openlist/restore/jobs/<id>/rollback` | 回退本次恢复，返回 `restartRequired` |
| `DELETE /api/openlist/restore/jobs/<id>` | 删除任务与本地副本 |
| `POST /api/openlist/integrity/preview` | JSON 可选 `type,user,scope`；scope 为 `changed`（默认）、`all` 或 `problems`，返回 `token,total,bytes,unknown` |
| `POST /api/openlist/integrity/start` | JSON `token`，启动手动内容校验 |
| `GET /api/openlist/integrity` | 当前校验任务和结果 |
| `POST /api/openlist/integrity/cancel` | 停止内容校验 |

OpenList 恢复的 `mode` 是 `missing` 或 `overwrite`（默认），与 WebDAV 的来源 `mode` 含义不同。`types` 可选，使用五类数据标识；未传使用已保存范围。`snapshotId` 省略恢复当前备份，指定时使用历史版本；`backupBeforeRestore` 默认 `true`。WebDAV 的 `token`、OpenList 恢复的 `planToken`、内容校验的 `token` 互不通用。

维护期间可读取状态/配置及访问恢复管理、回退和重启入口；普通业务接口可能返回 503。重启后再继续备份或播放。内容校验可能下载文件正文，`bytes` 为最大正文读取估算，`unknown` 为缺少上传指纹的文件数；校验不会自动修复文件。


### 备份概览状态

`GET /api/backup/status` 使用 `x-frontend-auth` 鉴权。返回 `success,maintenance,webdav,openlist`，未启用的服务返回 null。WebDAV 包含 `running,restoring,nextSyncAt,nextZipAt,lastActivity,lastError`；OpenList 包含 `running,checking,nextSyncAt,nextCheckAt,counts,lastRun,lastRecordAt,lastError`。时间为毫秒时间戳，0 表示未安排。下一次时间是调度检查时间，不保证届时一定传输文件。运行结果摘要在进程重启后重新记录，持久化文件记录与整轮执行结果分开呈现。此接口不读取云端文件正文；未启用的服务在界面隐藏详情与执行按钮。

`POST /api/openlist/cache/rename`（管理员鉴权）用于按当前 `cache.namingPattern` 预览或执行存量缓存与下载文件改名（同步更新本地音频/歌词/封面、索引、备份库与云端文件）。支持 `mode`（`preview` 默认 | `apply`）、`user`、`folder`（`cache` | `music`）、`limit`、`cloud`（默认同步云端，`false` 仅改本地）。与同步或校验任务互斥。

---

## 13. 发现音乐、MV 与汽水音乐 API

### 13.1 发现音乐与衍生雷达 (`/api/music/discover/*`)

| 方法 / 路径 | 说明与主要参数 |
| --- | --- |
| `GET /api/music/discover` | 一次性返回发现页聚合数据；支持 `songSources`、`playlistSources`、`albumSources`、`sceneSources`、`toplistSources`、`mvSources`、`podcastSources`、`convertOrder`、`autoConvert`（`0` 关闭）、`appleCountry`、`refresh=1` |
| `GET /api/music/discover/stream` | NDJSON 流式接口（`application/x-ndjson`），按板块逐块推送 `{ key, data }`，结束时推送 `_done`；额外支持 `sections` 逗号分隔指定板块 |
| `GET /api/music/discover/scene` | 场景电台与漫游曲目；支持 `sceneId`、`preference`（`familiar` / `fresh`）、`count`、`playedIds`、`page`、`convertOrder`、`autoConvert` |
| `GET /api/music/discover/playlist` | 发现页歌单详情（含无内置 SDK 源自动转源）；必填 `source`、`id`，可选 `page`、`convertOrder`、`autoConvert` |
| `GET /api/music/discover/explore` | 各平台分类探索（语种新歌、精品标签、新碟地区、歌手广场等）；必填 `kind`，按分类传入 `type`、`cat`、`cateId`、`area`、`source`、`page`、`limit`、`offset`、`id`、`initial`、`appleCountry` |
| `POST /api/music/discover/recommend` | 衍生雷达推荐；JSON `seeds`（歌单或歌曲种子数组），可选 `sources`、`convertOrder`、`limit`、`excludeIds` |
| `POST /api/music/discover/convert` | 单曲跨平台转换；JSON `song`（需含 `name`）、可选 `convertOrder`、`skipCache` |
| `POST /api/music/discover/toplist-previews` | 批量补全榜单卡片前 3 首预览曲目；JSON `items` |

### 13.2 全平台 MV 解析与代理 (`/api/music/mv/*`)

| 方法 / 路径 | 说明与主要参数 |
| --- | --- |
| `GET /api/music/mv/list` | 查询歌曲关联的 MV 列表；必填 `source`，可选 `songmid`、`name`、`singer`、`mvId`、`mvList`（JSON 字符串） |
| `GET /api/music/mv/url` | 获取指定 MV 播放详情（含最高画质与全清晰度档位）；必填 `source`、`id` |
| `GET /api/music/mv/proxy` | MV HLS / 媒体流同源代理，支持 `Range` 头；必填 `url` |
| `POST /api/music/mv/check` | 批量探测歌曲是否存在 MV；JSON `songs` 数组 |

### 13.3 汽水音乐用户画像与扩展 (`/api/music/qishui/*`)

用户画像与登录绑定接口需要用户认证（`x-user-token` / 会话）；搜索、歌单详情等公共浏览接口按需透传认证。

| 方法 / 路径 | 说明 |
| --- | --- |
| `GET / POST /api/music/qishui/profile` | 读取或更新当前用户的汽水用户画像开关、设备状态与账号信息 |
| `POST /api/music/qishui/device/regenerate` | 重新生成匿名设备凭证 |
| `POST /api/music/qishui/device/custom` | 设置自定义设备参数 |
| `POST /api/music/qishui/auth/qr/start` | 发起汽水音乐扫码登录 |
| `GET /api/music/qishui/auth/qr/check` | 轮询扫码状态 |
| `POST /api/music/qishui/auth/qr/cancel` | 取消扫码登录 |
| `POST /api/music/qishui/auth/logout` | 退出汽水账号绑定 |
| `POST /api/music/qishui/feedback` | 上报歌曲喜好（收藏 / 不喜欢）到汽水音乐 |
| `GET /api/music/qishui/playlists` | 获取绑定账号的汽水歌单列表 |
| `GET /api/music/qishui/liked` | 获取绑定账号的红心收藏歌曲 |
| `GET /api/music/qishui/recent` | 获取近期播放记录 |
| `GET /api/music/qishui/playlist/detail` | 获取汽水歌单详情 |
| `GET /api/music/qishui/search` | 汽水音乐搜索 |
| `GET /api/music/qishui/artist` | 获取汽水歌手信息 |
| `POST /api/music/qishui/share/resolve` | 解析汽水分享链接 |
| `POST /api/music/qishui/playlist/edit` | 编辑汽水歌单 |
| `POST /api/music/qishui/match` | 将汽水曲目匹配至本地/可播放平台 |

### 13.4 排行榜固定 (`/api/music/leaderboard/pin*`)

需要用户认证（`x-user-token` / 会话）。

- `GET /api/music/leaderboard/pins`：获取当前用户的固定榜单列表。
- `POST /api/music/leaderboard/pin`：置顶或取消置顶榜单；JSON 必填 `source`、`bangid`，可选 `name`、`pinned`（省略时自动切换）。

---

## 14. 服务端自更新 API (管理员权限)

以下接口均要求 `x-frontend-auth: <管理员密码>`：

| 方法 / 路径 | 说明 |
| --- | --- |
| `GET /api/update/check` | 检查 GitHub Release 新版本；支持 `force=1` 强制刷新缓存 |
| `GET /api/update/status` | 查询当前更新下载/应用状态 |
| `POST /api/update/download` | 启动对应平台更新包后台下载 |
| `POST /api/update/apply` | 应用已下载的服务端 ZIP 更新包 |
| `POST /api/update/open-installer` | 桌面端打开安装包或所在目录；JSON `action`（`launch` / `folder`） |
