# LX Music Sync Server (Enhanced Edition)

<!-- ![lxserver](https://socialify.git.ci/XCQ0607/lxserver/image?description=1&forks=1&issues=1&logo=https://raw.githubusercontent.com/XCQ0607/lxserver/refs/heads/main/public/icon.svg&owner=1&pulls=1&stargazers=1&theme=Auto) -->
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

[帮助文档 Documentation](https://xcq0607.github.io/lxserver/) | [网页播放器 WebPlayer](../README.md) | [更新日志 Changelog](changelog.md)

本项目不仅内置了功能强大的 [网页播放器](../README.md)，还提供了专业的 **LX Music 数据同步服务**，支持 Web 可视化管理。

## ✨ 同步服务器核心特性

新版管理控制台采用现代化的玻璃拟态（Glassmorphism）UI 设计，支持明/暗主题切换、PWA 应用安装、响应式移动端适配以及顶部服务状态监控与一键重启。

### 📊 仪表盘

- **核心指标总览**：实时展示用户总数、在线设备数、系统与本服务的 CPU/内存占用、运行时间、已加载自定义音源数量及 WebDAV 就绪状态。
- **实时性能监控**：支持 `1 分钟 / 5 分钟 / 15 分钟` 时间窗口的 CPU 负载波动与内存占用走势折线图。
- **系统洞察与快捷入口**：提供近 12 小时日志活动柱状图、服务与存储状态、用户设备概览、最近告警流以及常用快速操作。

![仪表盘](仪表盘.png)

### 👥 用户管理

- **账号全生命周期管理**：支持搜索过滤、添加、批量删除用户、修改同步密码，以及一键禁用/启用账号（禁用后保留数据但禁止 Web 端与同步登录）。
- **状态统计**：实时统计全部用户数、同步在线数与活跃账号数。
- **精细化用户权限**：支持为单个用户配置独立自定义歌曲目录、目录读写/操作权限、自动下载开关、最大快照数及歌单添加位置。

![用户管理](用户管理.png)

### 🎵 数据查看

- **多维度数据浏览**：按用户切换查看 **播放列表**、**收藏专辑**、**收藏歌手**、**评分** 与 **不喜欢列表**，支持全部/分标签页视图与实时统计计数。
- **歌单与歌曲管理**：支持在线搜索与排序，快速定位歌曲，并支持批量清理冗余数据或删除歌单。

![数据查看](数据查看.png)

### ⚙️ 系统配置

- **基本配置与访问路径**：自定义服务名称、绑定 IP/端口、后台路径（默认 `/admin`）、Web 播放器路径（默认 `/`）及 Debug 模式。
- **代理与细分出站策略**：支持全局代理，以及针对 **音乐平台 / 自定义音源 / 应用** 的独立出站代理策略。
- **前端访问与安全限制**：灵活切换用户路径/根路径模式、配置 Web 播放器访问鉴权、非管理员权限控制及缓存空间上限与过期清理策略。
- **默认命名与多级目录模板工作室**：统一配置系统默认文件命名模板（`cache.customNamingTemplate`）、下载多级子目录模板（`cache.downloadDirTemplate`）及分平台独立规则（`cache.platformTemplates`），支持 22 个元数据/音质/来源变量与实时目录预览，未单独设置的用户自动继承。

![系统配置](系统配置.png)

### 🎧 Subsonic 配置

- **标准 Subsonic 服务接入**：一键开启或配置独立监听端口（默认路径 `/rest`），兼容音流、Feishin、Symfonium 等第三方 Subsonic 客户端。
- **播放与音质优选**：支持播放缓存与云端交付、默认音质与音源优选策略、曲库/歌单/排行榜聚合、在线搜索与歌词获取。
- **公开词库歌词兜底**：支持「开启公开词库兜底」（`subsonic.publicLyricFallback`），当本地 `.lrc`、内嵌歌词与国内音源均未命中时，自动回退至 `LyricsPlus` / `LRCLIB` 开源词库补全歌词。
- **服务端音频转码**：支持开启服务端 `ffmpeg` 音频转码（`mp3` / `opus` / `aac`）与最大并发数配置，实时展示 `ffmpeg` 运行状态，并在缺失时按需于后台自动下载静态二进制而不膨胀 Docker 镜像。
- **评分与不喜欢联动**：支持星级评分与不喜欢列表的过滤联动规则及历史数据补齐。

![Subsonic配置](Subsonic配置.png)

### 💾 备份管理

统一整合了本地备份、歌单快照与云端同步能力，包含 **概览、本地备份、云端备份、数据恢复、记录与校验** 五大模块：

- **本地备份与歌单快照**：支持 `config.js` 自动定时本地备份、全量数据 ZIP 打包导出/导入，以及历史歌单快照下载（`lx_backup.json`）与一键回滚。
- **WebDAV 云端同步与备份**：支持坚果云、Nextcloud、Alist 等标准 WebDAV 网盘，支持实时增量同步、定时全量备份及自定义备份范围。
- **OpenList 云端备份与缓存**：支持通过 OpenList 进行云端备份、预检扫描与安全回退恢复，并支持 OpenList 播放缓存管理。

![备份管理](备份管理.png)

### 📜 系统日志

- 支持在线切换查看 **应用日志**、**访问日志**、**登录日志**、**Token 日志** 与 **错误日志**。
- 提供每 3 秒自动轮询刷新与终端风格高亮展示（最新 200 行），排查问题更直观。

![系统日志](系统日志.png)

### 📂 文件管理与关于

- **文件管理**：内置轻量级 Web 文件管理器，方便在线浏览和管理服务器音频与数据目录。
- **关于与更新**：展示版本说明与系统信息，支持在后台一键检查服务器版本更新。

![文件管理](文件管理.png)

---

## 📖 管理后台与连接操作指南

1. **登录管理后台**：访问 `http://<服务器IP>:9527/admin`（默认后台路径为 `/admin`，默认管理员密码: `123456`）。
2. **初始化配置**：首次登录请进入 **系统配置** 修改默认管理员密码。
3. **添加用户与客户端连接**：在 **用户管理** 页面创建同步账号与密码。
   - **用户路径模式（默认推荐）**：客户端同步 URL 填写 `http://<服务器IP>:9527/<用户名>`，密码填写用户密码。此模式允许多用户密码相同。
   - **根路径模式（需在系统配置中开启）**：客户端同步 URL 填写 `http://<服务器IP>:9527`，密码填写用户密码。此模式要求所有用户密码必须唯一。
4. **Subsonic 客户端连接**：在 **Subsonic 配置** 中确认服务已开启后，使用第三方 Subsonic 客户端（如音流、Feishin）连接 `http://<服务器IP>:9527/rest`（或独立端口），使用后台创建的用户名与密码登录即可。
5. **备份策略**：建议在 **备份管理** 中开启本地定时配置备份，并配置 **WebDAV** 或 **OpenList** 云端备份，双重保障数据安全。

> 💡 更多技术细节（如 Docker 部署、Nginx 配置、变量列表等）请返回 **[项目首页 (README.md)](../README.md)** 查看。

---

## 📈 Star History

<a href="https://www.star-history.com/?repos=xcq0607%2Flxserver&type=timeline&logscale=&releases=&legend=bottom-right">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=xcq0607/lxserver&type=timeline&theme=dark&logscale&legend=bottom-right" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=xcq0607/lxserver&type=timeline&logscale&legend=bottom-right" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=xcq0607/lxserver&type=timeline&logscale&legend=bottom-right" />
 </picture>
</a>
