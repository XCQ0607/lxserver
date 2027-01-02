
const config: LX.Config = {
  serverName: 'LX Sync Server', // 同步服务名称
  'debug.enabled': false, // 是否启用 DEBUG 模式 (开发人员使用)
  'proxy.enabled': false, // 是否使用代理转发请求到本服务器
  'proxy.header': 'x-real-ip', // 代理转发的请求头 原始IP
  bindIP: '0.0.0.0', // 绑定IP
  port: 9527, // 端口
  'user.enablePath': true, // 是否开启用户路径
  'user.enableRoot': false, // 是否开启根路径
  'user.enablePublicRestriction': true, // 是否启用公开用户权限限制
  'user.enablePublicNonAdminLocalMusic': false, // 是否开启非管理员访问本地音乐
  'user.enablePublicNonAdminBrowserDownload': true, // 是否开启非管理员浏览器下载
  'user.enablePublicNonAdminServerCache': false, // 是否开启非管理员服务器缓存
  'user.enablePublicFavorites': false, // 是否开启公开收藏和歌曲
  'user.enablePublicNonAdminAccess': false, // 是否开启非管理员访问公开收藏和歌曲
  'user.enableCustomMusicDir': false, // 是否启用自定义歌曲目录
  'user.enableLoginCacheRestriction': false, // 是否启用登录用户缓存限制
  'user.enableCacheSizeLimit': false, // 是否启用缓存空间限制
  'user.cacheSizeLimit': 2000, // 缓存空间限制大小 (MB)
  'cache.maxAgeDays': 14, // 0 disables age-based cache cleanup
  'cache.unplayedMaxAgeDays': 7, // 未完成播放的播放缓存(预加载/试听)优先滚动清理的天数，0 表示不额外加速清理

  maxSnapshotNum: 10, // 公共最大备份快照数
  'list.addMusicLocationType': 'top', // 公共添加歌曲到我的列表时的位置 top | bottom，参考客户端的「设置 → 列表设置 → 添加歌曲到列表时的位置」
  disableTelemetry: false, // 是否禁用数据收集（仅用于开源项目改进，不含敏感信息）

  users: [
    // 用户配置例子
    // 提示：你也可以通过环境变量 LX_USER_<用户名>={"password":"123","enableCustomMusicDir":true} 的 JSON 格式来配置高级选项
    // {
    //   name: 'user1', // 用户名，必须，不能与其他用户名重复
    //   password: '123.def', // 是连接密码，必须，不能与其他用户密码重复，若在外网，务必增加密码复杂度
    //   maxSnapshotNum: 10, // 可选，最大备份快照数
    //   'list.addMusicLocationType': 'top', // 可选，添加歌曲到我的列表时的位置 top | bottom，参考客户端的「设置 → 列表设置 → 添加歌曲到列表时的位置」
    //   enableCustomMusicDir: false, // 可选，是否启用此用户自定义歌曲目录
    //   customMusicDir: '', // 可选，自定义歌曲目录绝对路径
    //   allowOperateCustomMusicDir: false, // 可选，是否允许操作目录歌曲（如删除、洗版）
    //   allowWriteCustomMusicDir: false, // 可选，是否允许写入歌曲文件（如关联、更新元信息、嵌入歌词）
    //   enableAutoDownload: false, // 可选，是否启用此用户自动下载歌曲功能
    //   disabled: false, // 可选，是否禁用此用户（禁用后禁止Web端和同步服务登录，保留数据）
    // },
  ],

  'admin.password': '123456',

  // WebDAV 配置
  'webdav.enable': false,
  'webdav.url': '',
  'webdav.username': '',
  'webdav.password': '',
  'webdav.syncPath': '/lx-sync', // 增量同步远程路径
  'webdav.retentionCount': 5, // ZIP 最多保留份数，始终保留最新一份
  'webdav.retentionDays': 0, // 0 不按天数清理
  'webdav.backupPath': '/lx-sync-backups', // 全量备份远程路径
  'sync.interval': 60, // 同步间隔（分钟）默认1小时
  'sync.backupInterval': 24, // 全量备份间隔（小时）默认24小时
  'webdav.excludeCache': false, // 是否排除缓存目录 (data/<user>/cache) 的同步与备份
  'webdav.excludeMusic': false, // 是否排除音乐下载目录 (data/<user>/music) 的同步与备份
  // 云端备份范围，两种后端使用同一套类型；cache、runtime、日志和备份临时文件始终排除。
  'backup.webdav.types': ['music', 'userFiles', 'snapshots', 'userData', 'system'],
  'backup.openlist.types': ['music', 'userFiles', 'snapshots', 'userData', 'system'],
  'backup.webdav.mirrorDeletes': false, // 默认保留云端已备份文件；true 时才传播本地删除
  'backup.webdav.restoreOnStartup': false, // 恢复默认由管理员手动触发，避免启动时覆盖本地新数据


  // 本地配置备份（config.js 每日一份本地副本）
  'configBackup.enable': true, // 是否启用本地配置备份
  'configBackup.retentionDays': 7, // 本地备份保留天数
  'configBackup.intervalHours': 24, // 自动备份周期（小时）
  'configBackup.scheduleTime': '00:00', // 锚点时间；空字符串表示从启动/保存时起计时
  'configBackup.dir': '', // 备份目录，留空则用 <data>/backups，相对路径基于 data 目录，绝对路径直接使用

  // 歌单快照额外备份路径（留空则存于用户数据目录 list/snapshot，相对路径基于 data 目录，绝对路径直接使用）
  'snapshot.backupPath': '',

  // Web播放器配置
  'player.name': 'LX Music Web',
  'player.enableAuth': false,
  'player.password': '123456',

  // 代理配置
  'proxy.all.enabled': false,
  'proxy.all.address': '',

  // 细分代理：音乐平台 / 自定义音源 / 应用。
  // enabled 为 undefined 表示该类别「沿用上面的统一开关」，显式 true/false 才独立生效。
  'proxy.music.enabled': undefined,
  'proxy.music.address': '',
  'proxy.customSource.enabled': undefined,
  'proxy.customSource.address': '',
  'proxy.app.enabled': undefined,
  'proxy.app.address': '',

  // 访问路径配置
  'admin.path': '/admin', // 后台管理路径
  'player.path': '/', // 播放器路径，默认为根路径 /
  'subsonic.enable': true, // 是否启用 Subsonic 服务
  'subsonic.path': '/rest', // Subsonic 访问路径
  'subsonic.publicBaseUrl': '', // 对外访问基地址(如 https://music.example.com)；用于电台等必须给绝对地址的场景，留空则按请求头推断
  'subsonic.radioSource': 'shared', // getInternetRadioStations 返回哪些电台来源: shared=仅服务器共享电台(默认) | user=仅当前用户自建电台 | both=两者都返回
  'subsonic.standalone': false, // 是否启用 Subsonic 独立监听端口（默认关闭）；关闭后仅走主端口 subsonic.path，端口值会保留，重新开启无需重填
  'subsonic.port': 4050, // Subsonic 独立监听端口(1-65535)，仅当 subsonic.standalone 开启时生效
  'subsonic.enableDebug': false, // 是否开启 Subsonic 调试日志模式
  'subsonic.onlineSearch': true, // 是否开启 Subsonic 在线全网搜索
  'subsonic.onlineSearchMode': 'fallback', // 在线搜索模式: fallback | merge | local_only
  'subsonic.onlineSearchSources': 'wy,tx,kw,kg,mg', // 在线搜索默认平台
  'subsonic.localPlaylist': true, // 返回当前用户的本地歌曲只读歌单，排在歌单列表首位
  'subsonic.customPlaylist': true, // 本地歌单开启时，单独返回自定义目录歌单
  'subsonic.cachePlaylist': false, // 本地歌曲歌单是否包含 cache 目录歌曲
  'subsonic.publicLeaderboards': false, // 是否在 Subsonic 中公开在线排行榜(只读虚拟播放列表)
  'subsonic.leaderboardSource': 'tx', // 在线排行榜平台: tx | wy | kg | kw | mg
  'subsonic.sharedListMode': 'leaderboard', // 共享歌单内容模式: leaderboard | playlist | both
  'subsonic.sharedListSort': 'hot', // 共享歌单排序: hot | new
  'subsonic.dislikeRating': 1, // 评分联动 dislike 阈值: 0 < rating <= 该值 视为不喜欢(写回原生 dislike 规则); 设为 0 关闭联动
  'subsonic.ratingPlaylists': true, // 是否向 Subsonic 客户端暴露 1~5 星评星歌单(虚拟只读, 不落盘); 仅控制歌单显示，不改变联动开关
  'subsonic.linkRatingToDislike': false, // 解耦开关(正向): 评星 -> 不喜欢 是否自动联动; false=不联动(仅记录评分)
  'subsonic.hideDisliked': true, // 是否在 Subsonic 列表中隐藏 dislike 命中的歌曲(关闭则只评分不剔除)
  'subsonic.dislikeCrossSource': false, // dislike 是否跨平台同名命中(各平台 ID 不互通, 开启会误伤同名歌手/专辑)
  'subsonic.dislikeNoRecommend': true, // 推荐类接口(每日推荐/随机/相似)是否排除 dislike 歌曲(与 hideDisliked 独立)
  'subsonic.dislikeDuetMode': 'any', // 合唱歌曲匹配模式: any=任一歌手命中 / all=全部命中 / primary=仅主唱
  'subsonic.dislikeNormalizeName': true, // 歌名去版本后缀归一化: 「晴天 (Live)」也能命中「晴天」规则
  'subsonic.dislikeRequireSinger': true, // 歌曲/专辑级别都要求歌手同时匹配(关闭则纯歌名规则可单独命中, 会误杀同名)
  'subsonic.recommendPoolSize': 100, // 推荐池容量: 专辑列表可翻页数 ≈ 容量 / size
  'subsonic.lyricTranslation': true, // 是否在 Subsonic 歌词中包含翻译
  'subsonic.publicLyricFallback': true, // 是否在 Subsonic 歌词未命中时启用公开词库兜底 (LyricsPlus / LRCLIB)
  'subsonic.cacheOnPlay': false, // 是否在 Subsonic 播放时触发服务器缓存保存（落盘）
  'subsonic.addToDefaultList': true, // 是否开启 Subsonic 播放加入默认列表权限（默认开启；关闭后前端隐藏对应开关且不自动收录）
  'subsonic.saveDownload': false, // Subsonic 下载请求是否保存到服务器 music 下载目录（默认否：仅投递给客户端，服务器不留档、不占缓存、不触发备份；识别能力内建，不受此开关影响）
  'subsonic.playCacheFirst': false, // 是否在 Subsonic 播放时优先使用服务器已有的本地缓存/下载文件直接传输(默认关闭:避免服务器自担出向流量/代理字节)
  'subsonic.playCacheFirstUseOpenlist': false, // 在「缓存优先」开启时，是否优先使用 OpenList 备份并以直链交付客户端
  'subsonic.openlistDelivery': 'direct', // OpenList 命中后交付方式：direct=给直链(302)，proxy=服务端代理转发，sign=给带签名的 OpenList /d/ 直链(预检失败自动降级 proxy)
  'subsonic.quality.enabled': true, // 音质优选总开关: 按优先级主动选最优可用音质(非失败降级); 关闭则 stream 仅单次解析
  'subsonic.quality.priority': 'flac,320k,128k', // 音质优先级(从高到低, 逗号分隔), 按此顺序主动优选
  'subsonic.source.priority': 'kw,tx,wy,mg,kg', // 跨平台优选顺序(逗号分隔, 客户端所选源始终优先)
  'subsonic.source.crossPlatform': true, // 是否允许跨平台优选(按歌名+歌手在其它平台搜索替身)
  'subsonic.source.autoSwitchCustom': true, // 同源是否切换其它自定义源脚本(callUserApiGetMusicUrl 内部循环同平台候选脚本)
  'subsonic.transcode.enabled': false, // 服务端转码总开关(需安装 ffmpeg);音源无客户端请求音质或格式不符时,降码率/转容器转发以省客户端流量
  'subsonic.transcode.format': 'mp3', // 转码目标格式: mp3 | opus | aac
  'subsonic.transcode.maxConcurrent': 2, // 转码并发上限,防 CPU 过载
  'singer.sourcePriority': ['tx', 'wy'], // 歌手信息源优先级
  'artist.maxFetchPages': 20, // 歌手歌曲最大抓取页数
  'cache.namingPattern': 'simple', // 缓存命名规则
  'cache.customNamingTemplate': '{name} - {singer}', // 自定义文件命名模板（当 cache.namingPattern === 'custom' 时生效）
  'cache.downloadDirTemplate': '', // 下载目录自定义子目录模板（如 {singer}/{albumName}，仅作用于下载目录 music/，留空不分子目录）
  'cache.platformTemplates': {}, // 系统默认按音乐平台独立覆盖的命名与目录模板（如 { tx: { enabled: true, ... } }）
  'system.allowUnsafeVM': false, // 是否允许运行 VM 模式自定义源脚本

  // ===== OpenList 备份/同步 =====
  'openlist.playback.enable': false, // 本地未命中时允许 Web/Subsonic 使用已登记的 OpenList 文件
  'openlist.enable': false, // 是否启用 OpenList 备份/同步
  'openlist.endpoint': '', // OpenList 地址(如 http://127.0.0.1:5244)
  'openlist.username': '', // OpenList 管理员账号(用于 testConnection)
  'openlist.password': '', // OpenList 密码
  'openlist.token': '', // OpenList 用户令牌(与账号密码二选一)
  'openlist.root': '/lx_music', // OpenList 中 lx-music 备份根目录
  'openlist.verifyInterval': 5, // 远端可用性校验周期(分钟)；常态轮询不再逐行探测已验证记录
  'openlist.syncInterval': 60, // 双向同步周期(分钟)；事件同步另有 5 分钟最小间隔
  'openlist.historyRetentionDays': 7, // 云端历史版本保留天数
  'openlist.userBackups': '[]', // 各用户备份目录配置(JSON 数组)
  'openlist.includeNonAudio': false, // 是否同步非音频文件(图片/封面等)
  'openlist.onlyPlayed': false, // 是否仅上传实际播放过的缓存（排除预加载/试听探测产生的文件）
  'openlist.onlyPlayedCompleted': false, // 严格模式：只认「完成播放」（submission=true），"听一下就切走"不算
  'openlist.externalUrl': '', // OpenList 外网地址(留空则同 openlist.endpoint)
  'openlist.signExpireHours': 6, // OpenList /d/ 直链签名有效期(小时)，0=不过期
  'openlist.backupSystemConfig': false, // 是否把系统配置(config.js)同步备份到 OpenList
}

export default config
