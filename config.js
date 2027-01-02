/**
 * 配置文件
 * 配置优先级：WEBDAV备份数据 > 环境变量 > config.js (本文件) > src/defaultConfig.ts (默认配置)
 */
module.exports = {
  // 云端备份类型：music=仅 data/music 歌曲与歌词；userFiles=音源/用户文件；
  // snapshots=歌单与不喜欢快照；userData=用户 JSON 数据；system=系统配置与账户。
  // cache、runtime、日志、备份临时文件不属于数据备份；关闭某类不会删除已有云端副本。
  'backup.webdav.types': ['music', 'userFiles', 'snapshots', 'userData', 'system'],
  'backup.openlist.types': ['music', 'userFiles', 'snapshots', 'userData', 'system'],
  'backup.webdav.mirrorDeletes': false,
  'backup.webdav.restoreOnStartup': false,
  // 同步服务名称
  // 环境变量: SERVER_NAME
  "serverName": "lxserver",

  // 是否启用 DEBUG 模式 (开启后输出详细的调试日志与音源内部日志，默认关闭，供开发人员使用)
  // 环境变量: ENABLE_DEBUG (true/false)
  "debug.enabled": false,

  // 是否使用代理转发请求到本服务器 (如果配置了 proxy.header，此项会自动设为 true)
  // 环境变量: 无 (通过 PROXY_HEADER 隐式开启)
  "proxy.enabled": false,

  // 代理转发的请求头 原始IP
  // 环境变量: PROXY_HEADER
  "proxy.header": "x-real-ip",

  // 服务绑定IP (0.0.0.0 允许外网访问，127.0.0.1 仅限本机)
  // 环境变量: BIND_IP
  "bindIP": "0.0.0.0",

  // 服务监听端口
  // 环境变量: PORT
  "port": 9527,

  // 是否开启用户路径 (baseurl/用户名)
  // 开启后连接URL需包含用户名，允许不同用户使用相同密码。关闭后仅使用密码鉴权，要求所有用户密码唯一。
  // 环境变量: USER_ENABLE_PATH (true/false)
  "user.enablePath": true,

  // 是否开启根路径 (baseurl)
  // 开启后连接URL即为根路径，不允许不同用户使用相同密码。
  // 环境变量: USER_ENABLE_ROOT (true/false)
  "user.enableRoot": false,

  // 是否启用公开用户权限限制 (开启后将限制公开用户的某些敏感操作，如上传、删除自定义源)
  // 环境变量: ENABLE_PUBLIC_USER_RESTRICTION (true/false)
  "user.enablePublicRestriction": true,

  // 是否开启公开收藏和歌曲 (开启后允许公开/未登录用户查看及播放公开收藏列表)
  // 环境变量: ENABLE_PUBLIC_FAVORITES (true/false)
  "user.enablePublicFavorites": false,

  // 是否开启非管理员访问本地音乐 (开启后允许未登录管理员的公开账号访问本地音乐)
  // 环境变量: ENABLE_PUBLIC_NON_ADMIN_LOCAL_MUSIC (true/false)
  "user.enablePublicNonAdminLocalMusic": false,

  // 是否开启非管理员浏览器下载 (开启后允许未登录管理员的公开/普通账号使用浏览器下载歌曲)
  // 环境变量: ENABLE_PUBLIC_NON_ADMIN_BROWSER_DOWNLOAD (true/false)
  "user.enablePublicNonAdminBrowserDownload": true,

  // 是否开启非管理员服务器缓存 (开启后允许未登录管理员的公开/普通账号将歌曲缓存或写入服务器存储)
  // 环境变量: ENABLE_PUBLIC_NON_ADMIN_SERVER_CACHE (true/false)
  "user.enablePublicNonAdminServerCache": false,

  // 是否开启非管理员访问公开收藏和歌曲 (开启后允许未登录管理员的公开账号查看公开收藏和歌曲)
  // 环境变量: ENABLE_PUBLIC_NON_ADMIN_ACCESS (true/false)
  "user.enablePublicNonAdminAccess": false,

  // 是否启用自定义歌曲目录 (开启后使用自定义歌曲目录)
  // 环境变量: ENABLE_CUSTOM_MUSIC_DIR (true/false)
  "user.enableCustomMusicDir": false,

  // 是否启用登录用户缓存限制 (开启后将限制非管理员登录用户的核心缓存设置)
  // 环境变量: ENABLE_LOGIN_USER_CACHE_RESTRICTION (true/false)
  "user.enableLoginCacheRestriction": false,

  // 是否启用缓存空间限制 (开启后超出容量将按 LRU 自动清理)
  // 环境变量: ENABLE_CACHE_SIZE_LIMIT (true/false)
  "user.enableCacheSizeLimit": false,

  // 缓存空间限制大小 (单位: MB)
  // 环境变量: CACHE_SIZE_LIMIT
  "user.cacheSizeLimit": 2000,

  // 缓存文件自动保留天数 (单位: 天，0 为永久保留)
  // 环境变量: CACHE_MAX_AGE_DAYS
  "cache.maxAgeDays": 14,

  // 未完成播放的播放缓存(预加载/试听)优先滚动清理天数 (单位: 天，0 表示不额外加速清理)
  "cache.unplayedMaxAgeDays": 7,

  // 最大快照数 (用于数据回滚)
  // 环境变量: MAX_SNAPSHOT_NUM
  "maxSnapshotNum": 10,

  // 添加歌曲到列表时的位置，Web 播放器与 Subsonic API 均使用此配置 (top: 顶部, bottom: 底部)
  // 环境变量: LIST_ADD_MUSIC_LOCATION_TYPE
  "list.addMusicLocationType": "top",

  // 是否禁用数据收集
  // 环境变量: DISABLE_TELEMETRY (true/false)
  // 说明：仅收集版本号、运行环境（Docker/Node）、OS类型等非敏感信息用于项目改进。绝对匿名，不收集IP。
  "disableTelemetry": false,

  // 管理员密码（用于登录管理控制台和在音乐播放器界面登录管理员）
  // 环境变量: ADMIN_PASSWORD
  "admin.password": "123456",

  // 用户列表
  // 环境变量: LX_USER_<用户名>=<密码> (例如: LX_USER_user1=123456)
  // 如果需要通过环境变量设置高级选项，可将值设为JSON格式，例如：
  // LX_USER_admin={"password":"123","enableCustomMusicDir":true,"customMusicDir":"/data/music"}
  // 也可以在这里为特定用户配置独立的高级选项，例如：
  // "enableCustomMusicDir": false, // 是否启用此用户自定义歌曲目录
  // "customMusicDir": "", // 自定义歌曲目录绝对路径
  // "allowOperateCustomMusicDir": false, // 允许操作目录歌曲（如删除歌曲、洗版）
  // "allowWriteCustomMusicDir": false, // 允许写入歌曲文件（如手动关联、批量更新元数据、批量嵌入歌词）
  // "enableAutoDownload": false, // 启用此用户自动下载歌曲功能（允许将歌单内容自动同步下载至本地数据目录）
  // "disabled": false, // 是否禁用此用户（禁用后禁止Web端和同步服务登录，但保留用户数据）
  // "maxSnapshotNum": 10, // 最大备份快照数
  // "list.addMusicLocationType": "top" // 添加歌曲到列表时的位置 (top | bottom)
  "users": [
    {
      "name": "admin",
      "password": "password"
    }
  ],

  // WebDAV 同步配置 (可选，用于数据备份)
  // 是否启用 WebDAV 同步与备份
  // 环境变量: WEBDAV_ENABLE (true/false)
  "webdav.enable": false,

  // WebDAV 服务地址
  // 环境变量: WEBDAV_URL
  "webdav.url": "",

  // WebDAV 用户名
  // 环境变量: WEBDAV_USERNAME
  "webdav.username": "",

  // WebDAV 密码
  // 环境变量: WEBDAV_PASSWORD
  "webdav.password": "",

  // WebDAV 增量同步远端路径
  // 环境变量: WEBDAV_SYNC_PATH
  "webdav.syncPath": "/lx-sync",

  // WebDAV 全量备份远端路径
  // 环境变量: WEBDAV_BACKUP_PATH
  "webdav.backupPath": "/lx-sync-backups",

  // WebDAV 全量 ZIP 备份最多保留份数 (始终保留最新一份)
  "webdav.retentionCount": 5,

  // WebDAV 全量 ZIP 备份保留天数 (0 表示不按天数清理)
  "webdav.retentionDays": 0,

  // 同步检测间隔 (分钟)
  // 环境变量: SYNC_INTERVAL
  "sync.interval": 60,

  // 全量备份间隔 (小时)
  // 环境变量: BACKUP_INTERVAL
  "sync.backupInterval": 24,

  // 是否排除缓存目录同步 (data/<用户>/cache)
  // 开启后，各用户缓存目录将不参与增量同步及全量备份；之前已同步到云端的文件不会被删除，只有开启后新产生的变动才会被跳过
  // 环境变量: WEBDAV_EXCLUDE_CACHE (true/false)
  "webdav.excludeCache": false,

  // 是否排除下载/音乐目录同步 (data/<用户>/music)
  // 开启后，各用户音乐下载目录将不参与增量同步及全量备份；之前已同步到云端的文件不会被删除，只有开启后新产生的变动才会被跳过
  // 环境变量: WEBDAV_EXCLUDE_MUSIC (true/false)
  "webdav.excludeMusic": false,

  // Web播放器名称
  // 环境变量: PLAYER_NAME
  "player.name": "LX Music Web",

  // 是否启用 Web播放器 访问密码
  // 环境变量: ENABLE_WEBPLAYER_AUTH (true/false)
  "player.enableAuth": false,

  // Web播放器 访问密码
  // 环境变量: WEBPLAYER_PASSWORD
  "player.password": "123456",

  // 是否启用针对所有外发的请求代理 (目前主要用于离线音源的播放链接获取)
  // 环境变量: PROXY_ALL_ENABLED (true/false)
  "proxy.all.enabled": false,

  // 代理地址 (支持 http:// 或 socks5://)
  // 环境变量: PROXY_ALL_ADDRESS (例如: http://127.0.0.1:7890)
  "proxy.all.address": "",

  // 细分出站代理配置：音乐平台 / 自定义音源 / 应用功能
  // -------------------------------------------------------------
  // 配置说明（三种状态）：
  // 1. 沿用统一代理 (默认)：保持注释或设为 undefined，会自动继承 proxy.all.* 的开关与代理地址。
  // 2. 独立启用代理：取消注释并将 .enabled 设为 true，并在 .address 中填入该分类专属的代理地址 (留空则沿用统一地址)。
  // 3. 强制直连(不走代理)：取消注释并将 .enabled 设为 false，该类请求将强制直连，完全绕开任何代理（常用解决国内音乐平台被代理风控拦截的问题）。
  // -------------------------------------------------------------
  // 音乐平台 (内置音源 tx/wy/kg/mg/kw 等) 请求代理设置
  // "proxy.music.enabled": false, // 例如设为 false 强制音乐平台直连
  // "proxy.music.address": "",    // 单独的代理地址 (如 http://127.0.0.1:7890)

  // 自定义音源 (用户导入的第三方 JS 音源脚本发出的请求) 代理设置
  // "proxy.customSource.enabled": true,
  // "proxy.customSource.address": "",

  // 应用功能 (封面代理 / AcoustID 歌曲识别 / 远程音源导入等) 代理设置
  // "proxy.app.enabled": true,
  // "proxy.app.address": "",

  // 本地配置备份（每日生成一份 config.js 本地副本并自动清理过期备份）
  // 环境变量: CONFIG_BACKUP_ENABLE (true/false)
  "configBackup.enable": true,

  // 本地配置备份保留天数 (默认 7 天)
  // 环境变量: CONFIG_BACKUP_RETENTION_DAYS
  "configBackup.retentionDays": 7,

  // 本地配置自动备份周期 (小时，默认 24)
  "configBackup.intervalHours": 24,

  // 本地配置备份锚点时间 (HH:mm，空字符串表示从启动/保存时起计时)
  "configBackup.scheduleTime": "00:00",

  // 本地配置备份目录 (留空默认为 <data>/backups，相对路径基于 data 目录，绝对路径直接使用)
  // 环境变量: CONFIG_BACKUP_DIR
  "configBackup.dir": "",

  // 歌单快照额外备份路径 (留空默认为用户数据目录 list/snapshot，相对路径基于 data 目录，绝对路径直接使用)
  // 环境变量: SNAPSHOT_BACKUP_PATH
  "snapshot.backupPath": "",

  // 后台管理界面访问路径（默认为 /admin）
  // 环境变量: ADMIN_PATH
  "admin.path": "/admin",

  // Web播放器访问路径（默认为根路径 /）
  // 环境变量: PLAYER_PATH
  "player.path": "/",

  // Subsonic 协议配置
  // 是否启用 Subsonic 协议支持 (服务默认开启)
  // 环境变量: SUBSONIC_ENABLE
  "subsonic.enable": true,

  // Subsonic 访问路径 (默认为 /rest)
  // 环境变量: SUBSONIC_PATH
  "subsonic.path": "/rest",

  // 是否启用 Subsonic 独立监听端口 (默认关闭；关闭后仅走主端口 subsonic.path)
  "subsonic.standalone": false,
  // 对外访问基地址 (如 https://music.example.com)
  // 用于电台等必须返回绝对地址的场景；留空则按请求头 X-Forwarded-Host / X-Real-Host / Host 推断
  // 反向代理把 Host 改写成 localhost 时，填这里可确保客户端拿到可连的地址
  // 环境变量: SUBSONIC_PUBLIC_BASE_URL
  "subsonic.publicBaseUrl": "",

  // Subsonic 独立监听端口 (默认 4050；需配合 subsonic.standalone=true 才单独监听，否则共用主服务端口)
  // 环境变量: SUBSONIC_PORT
  "subsonic.port": 4050,

  // getInternetRadioStations 返回哪些电台来源
  // shared=仅服务器共享电台(默认) | user=仅当前用户自建电台 | both=共享+自建都返回
  // 环境变量: SUBSONIC_RADIO_SOURCE
  "subsonic.radioSource": "shared",

  // 是否开启 Subsonic 调试日志模式 (默认关闭)
  // 环境变量: SUBSONIC_ENABLE_DEBUG
  "subsonic.enableDebug": false,

  // 是否开启 Subsonic 在线全网搜索
  // 环境变量: SUBSONIC_ONLINE_SEARCH
  "subsonic.onlineSearch": true,

  // Subsonic 在线搜索模式 (fallback: 回退模式, merge: 合并模式, local_only: 仅本地)
  // 环境变量: SUBSONIC_ONLINE_SEARCH_MODE
  "subsonic.onlineSearchMode": "fallback",

  // Subsonic 在线搜索默认平台
  // 环境变量: SUBSONIC_ONLINE_SEARCH_SOURCES
  "subsonic.onlineSearchSources": "wy,tx,kw,kg,mg",

  // 是否在 Subsonic 歌单首位返回当前用户的本地歌曲只读歌单
  "subsonic.localPlaylist": true,

  // 本地歌单开启时，是否单独返回自定义目录歌单
  "subsonic.customPlaylist": true,

  // 本地歌曲歌单是否包含 cache 缓存目录歌曲
  "subsonic.cachePlaylist": false,

  // 是否开启 Subsonic 公开排行榜歌单 (将在线排行榜映射为只读歌单)
  // 环境变量: SUBSONIC_PUBLIC_LEADERBOARDS (true/false)
  "subsonic.publicLeaderboards": false,

  // Subsonic 公开排行榜默认音源平台 (tx / wy / kg / kw / mg)
  // 环境变量: SUBSONIC_LEADERBOARD_SOURCE
  "subsonic.leaderboardSource": "tx",

  // Subsonic 共享歌单内容模式 (leaderboard: 排行榜, playlist: 歌单, both: 两者)
  "subsonic.sharedListMode": "leaderboard",

  // Subsonic 共享歌单排序方式 (hot: 最热, new: 最新)
  "subsonic.sharedListSort": "hot",

  // Subsonic 评分联动不喜欢阈值 (0 < rating <= 该值 视为不喜欢；设为 0 关闭)
  "subsonic.dislikeRating": 1,

  // 是否向 Subsonic 客户端暴露 1~5 星评星歌单 (虚拟只读，不落盘)
  "subsonic.ratingPlaylists": true,

  // 评星 -> 不喜欢 自动联动开关 (false=仅记录评分，不写入不喜欢规则)
  "subsonic.linkRatingToDislike": false,

  // 是否在 Subsonic 列表中隐藏 dislike 命中的歌曲
  "subsonic.hideDisliked": true,

  // dislike 是否跨平台同名命中 (默认关闭，避免误伤同名歌手/专辑)
  "subsonic.dislikeCrossSource": false,

  // 推荐类接口 (每日推荐/随机/相似) 是否排除 dislike 歌曲
  "subsonic.dislikeNoRecommend": true,

  // 合唱歌曲匹配模式 (any: 任一歌手命中, all: 全部命中, primary: 仅主唱)
  "subsonic.dislikeDuetMode": "any",

  // 歌名去版本后缀归一化 (如「晴天 (Live)」命中「晴天」规则)
  "subsonic.dislikeNormalizeName": true,

  // 歌曲/专辑级别是否要求歌手同时匹配 (关闭则纯歌名规则可单独命中)
  "subsonic.dislikeRequireSinger": true,

  // Subsonic 推荐池容量 (影响推荐专辑/歌曲列表可翻页总量)
  "subsonic.recommendPoolSize": 100,

  // 是否在 Subsonic 歌词中包含翻译
  // 环境变量: SUBSONIC_LYRIC_TRANSLATION
  "subsonic.lyricTranslation": true,

  // 是否在 Subsonic 歌词未命中时启用公开词库兜底 (LyricsPlus / LRCLIB)
  "subsonic.publicLyricFallback": true,

  // 是否在 Subsonic 播放音乐时触发服务器缓存保存 (落盘到该用户缓存目录，已缓存自动跳过)
  // 环境变量: SUBSONIC_CACHE_ON_PLAY (true/false)
  "subsonic.cacheOnPlay": false,

  // 是否开启 Subsonic 播放加入默认列表权限 (默认开启；关闭后用户前端隐藏该设置且 Subsonic 播放不自动收录)
  // 环境变量: SUBSONIC_ADD_TO_DEFAULT_LIST (true/false)
  "subsonic.addToDefaultList": true,

  // Subsonic 下载请求是否保存到服务器 music 下载目录 (默认否：仅投递给客户端，服务器不留档)
  "subsonic.saveDownload": false,

  // 是否在 Subsonic 播放音乐时优先使用本地缓存/下载文件直接流式传输 (默认关闭)
  // 环境变量: SUBSONIC_PLAY_CACHE_FIRST (true/false)
  "subsonic.playCacheFirst": false,

  // 在「缓存优先」开启时，是否优先使用 OpenList 云端备份并以直链/代理交付客户端
  "subsonic.playCacheFirstUseOpenlist": false,

  // OpenList 命中后交付方式 (direct: 302 直链, proxy: 服务端代理, sign: /d/ 签名直链+预检降级代理)
  "subsonic.openlistDelivery": "direct",

  // Subsonic 音质优选总开关 (按优先级主动选最优可用音质，关闭则仅做单次解析)
  // 环境变量: SUBSONIC_QUALITY_ENABLED (true/false)
  "subsonic.quality.enabled": true,

  // Subsonic 音质优先级列表 (从高到低，以英文逗号分隔)
  // 环境变量: SUBSONIC_QUALITY_PRIORITY (例如: flac,320k,128k)
  "subsonic.quality.priority": "flac,320k,128k",

  // Subsonic 跨平台优选顺序 (逗号分隔，客户端所选源始终优先)
  // 环境变量: SUBSONIC_SOURCE_PRIORITY
  "subsonic.source.priority": "kw,tx,wy,mg,kg",

  // 是否允许 Subsonic 跨平台优选 (按歌名+歌手在其它平台搜索替身)
  // 环境变量: SUBSONIC_SOURCE_CROSS_PLATFORM (true/false)
  "subsonic.source.crossPlatform": true,

  // 同源解析失败时是否自动切换其它自定义源脚本
  // 环境变量: SUBSONIC_SOURCE_AUTOSWITCH_CUSTOM (true/false)
  "subsonic.source.autoSwitchCustom": true,

  // Subsonic 服务端转码总开关 (默认关闭；开启后缺少 ffmpeg 时自动按平台下载静态二进制，下载期间自动降级直链)
  "subsonic.transcode.enabled": false,

  // Subsonic 服务端转码默认目标格式 (mp3 | opus | aac)
  "subsonic.transcode.format": "mp3",

  // Subsonic 服务端转码最大并发数 (1-16，防止 CPU 过载)
  "subsonic.transcode.maxConcurrent": 2,

  // 歌手信息源优先级 (多个源用逗号分隔，如 tx,wy)
  // 环境变量: SINGER_SOURCE_PRIORITY
  "singer.sourcePriority": [
    "tx",
    "wy"
  ],

  // 歌手歌曲最大抓取页数
  // 环境变量: ARTIST_MAX_FETCH_PAGES
  "artist.maxFetchPages": 20,

  // 缓存文件命名规则 (simple / custom)
  // 环境变量: CACHE_NAMING_PATTERN
  "cache.namingPattern": "simple",

  // 自定义文件命名模板 (cache.namingPattern 为 custom 时生效，支持 22 个变量及兜底/大小写/条件块语法)
  "cache.customNamingTemplate": "{name} - {singer}",

  // 多级下载子目录模板 (使用 / 分隔，最多 5 级；留空表示不额外嵌套子目录)
  "cache.downloadDirTemplate": "",

  // 分平台独立命名与下载目录覆盖规则 (按 tx/wy/kg/kw/mg/local 等键分别配置)
  "cache.platformTemplates": {},

  // 是否允许运行 VM 模式自定义源脚本 (默认关闭)
  // 环境变量: SYSTEM_ALLOW_UNSAFE_VM
  "system.allowUnsafeVM": false,

  // ===== OpenList 备份 / 同步配置 =====
  // 本地未命中时是否允许 Web / Subsonic 使用已登记的 OpenList 云端文件作为播放来源
  "openlist.playback.enable": false,

  // 是否启用 OpenList 备份/同步
  "openlist.enable": false,

  // OpenList 服务地址 (例如: http://127.0.0.1:5244)
  "openlist.endpoint": "",

  // OpenList 管理员账号 (可选，与 openlist.token 二选一)
  "openlist.username": "",

  // OpenList 管理员密码 (可选，与 openlist.token 二选一)
  "openlist.password": "",

  // OpenList 用户令牌 (推荐，与账号密码二选一)
  "openlist.token": "",

  // OpenList 中 lx-music 备份根目录
  "openlist.root": "/lx_music",

  // OpenList 远端可用性校验周期 (分钟)
  "openlist.verifyInterval": 5,

  // OpenList 双向同步周期 (分钟)
  "openlist.syncInterval": 60,

  // OpenList 云端历史版本保留天数
  "openlist.historyRetentionDays": 7,

  // OpenList 各用户备份目录配置 (JSON 数组字符串)
  "openlist.userBackups": "[]",

  // OpenList 是否同步非音频文件 (图片/封面等)
  "openlist.includeNonAudio": false,

  // OpenList 是否仅上传实际播放过的缓存 (排除预加载/试听探测文件)
  "openlist.onlyPlayed": false,

  // OpenList 严格模式：仅上传「完成播放」的缓存
  "openlist.onlyPlayedCompleted": false,

  // OpenList 外网访问地址 (留空则同 openlist.endpoint)
  "openlist.externalUrl": "",

  // OpenList /d/ 直链签名有效期 (小时，0 表示不过期)
  "openlist.signExpireHours": 6,

  // 是否把系统配置 (config.js) 同步备份到 OpenList
  "openlist.backupSystemConfig": false
}
