declare namespace LX {
  type AddMusicLocationType = 'top' | 'bottom'

  interface User {
    /**
     * 用户名
     */
    name: string

    /**
     * 连接密码
     */
    password: string

    /**
     * 最大备份快照数
     */
    maxSnapshotNum?: number

    /**
     * 添加歌曲到我的列表时的方式
     */
    'list.addMusicLocationType'?: AddMusicLocationType

    /**
     * 是否启用此用户自定义歌曲目录
     */
    enableCustomMusicDir?: boolean

    /**
     * 自定义歌曲目录路径
     */
    customMusicDir?: string

    /**
     * 是否允许操作目录歌曲（如添加、修改、删除歌曲或分类）
     */
    allowOperateCustomMusicDir?: boolean

    /**
     * 是否允许写入歌曲文件（如手动关联、批量更新元数据、批量嵌入歌词）
     */
    allowWriteCustomMusicDir?: boolean

    /**
     * 是否启用此用户自动下载歌曲功能（允许该用户将歌单内容自动同步下载至本地数据目录）
     */
    enableAutoDownload?: boolean

    /**
     * 是否禁用此用户（禁用后禁止Web登录及同步服务）
     */
    disabled?: boolean
  }

  interface UserConfig extends User {
    dataPath: string
  }

  interface Config {
    /**
     * 同步服务名称
     */
    'serverName': string

    /**
     * 是否启用 DEBUG 模式 (开发人员使用)
     */
    'debug.enabled'?: boolean

    /**
     * 是否使用代理转发请求到本服务器
     */
    'proxy.enabled': boolean

    /**
     * 代理转发的请求头 原始IP
     */
    'proxy.header': string

    /**
     * 绑定IP
     */
    bindIP: string

    /**
     * 端口
     */
    port: number

    /**
     * 是否开启用户路径 /<userName>
     */

    /**
     * 是否开启用户路径 /<userName>
     */
    'user.enablePath'?: boolean

    /**
     * 是否开启根路径 /
     */
    'user.enableRoot'?: boolean

    /**
     * 是否启用公开用户权限限制
     */
    'user.enablePublicRestriction'?: boolean

    /**
     * 是否开启非管理员访问本地音乐
     */
    'user.enablePublicNonAdminLocalMusic'?: boolean

    /**
     * 是否开启非管理员浏览器下载
     */
    'user.enablePublicNonAdminBrowserDownload'?: boolean

    /**
     * 是否开启非管理员服务器缓存
     */
    'user.enablePublicNonAdminServerCache'?: boolean

    /**
     * 是否开启公开收藏和歌曲
     */
    'user.enablePublicFavorites'?: boolean

    /**
     * 是否开启非管理员访问公开收藏和歌曲
     */
    'user.enablePublicNonAdminAccess'?: boolean

    /**
     * 是否启用登录用户缓存限制
     */
    'user.enableLoginCacheRestriction'?: boolean
    /**
     * 是否启用缓存空间限制
     */
    'user.enableCacheSizeLimit'?: boolean
    /**
     * 缓存空间限制大小 (MB)
     */
    'user.cacheSizeLimit'?: number
    /**
     * 缓存文件自动保留天数 (0 为永久保留)
     */
    'cache.maxAgeDays'?: number

    /**
     * 未完成播放的播放缓存（预加载、试听、只拉流未播完）的保留天数。
     * 这类文件优先滚动清理，避免占满缓存空间；0 表示不额外加速清理，仍按 cache.maxAgeDays 处理。
     */
    'cache.unplayedMaxAgeDays'?: number

    /**
     * 公共最大备份快照数
     */
    maxSnapshotNum: number

    /**
     * 公共添加歌曲到我的列表时的方式 top | bottom，参考客户端的设置-列表设置-添加歌曲到我的列表时的方式
     */
    'list.addMusicLocationType': AddMusicLocationType

    /**
     * 同步用户
     */
    users: UserConfig[]

    /**
     * 管理员密码（用于登录管理控制台和在音乐播放器界面登录管理员）
     */
    'admin.password'?: string

    /**
     * 是否启用 WebDAV 同步服务
     */
    'webdav.enable'?: boolean
    'backup.webdav.types'?: Array<'music' | 'userFiles' | 'snapshots' | 'userData' | 'system'>
    'backup.openlist.types'?: Array<'music' | 'userFiles' | 'snapshots' | 'userData' | 'system'>
    'backup.webdav.mirrorDeletes'?: boolean
    'backup.webdav.restoreOnStartup'?: boolean

    /**
     * WebDAV URL
     */
    'webdav.url'?: string

    /**
     * WebDAV 用户名
     */
    'webdav.username'?: string

    /**
     * WebDAV 密码
     */
    'webdav.password'?: string

    /**
     * WebDAV 增量同步远端路径（默认 /lx-sync）
     */
    'webdav.syncPath'?: string

    /**
     * WebDAV 全量备份远端路径（默认 /lx-sync-backups）
     */
    'webdav.retentionCount'?: number
    'webdav.retentionDays'?: number
    'webdav.backupPath'?: string

    /**
     * 同步间隔(分钟)
     */
    'sync.interval'?: number

    /**
     * 全量备份间隔(小时)，默认 24
     */
    'sync.backupInterval'?: number

    /**
     * 是否排除缓存目录 (data/<user>/cache) 的增量同步与全量备份
     */
    'webdav.excludeCache'?: boolean

    /**
     * 是否排除音乐下载目录 (data/<user>/music) 的增量同步与全量备份
     */
    'webdav.excludeMusic'?: boolean

    /**
     * 是否启用本地配置备份（每日一份 config.js 副本，保留指定天数）
     */
    'configBackup.enable'?: boolean

    /**
     * 本地配置备份保留天数（默认 7）
     */
    'configBackup.retentionDays'?: number

    /**
     * 本地配置备份目录，留空则使用 <data>/backups；相对路径基于 data 目录，绝对路径直接使用
     */
    'configBackup.dir'?: string

    /**
     * 本地配置自动备份周期（小时），默认 24；留空或非法值回退为 24
     */
    'configBackup.intervalHours'?: number

    /**
     * 本地配置自动备份锚点时间（HH:MM），默认 00:00（即每天 0 点）。
     * 若设置，则在该时刻首次触发，之后每 intervalHours 小时循环；
     * 留空（或清除）则从保存配置/启动时起每 intervalHours 小时触发
     */
    'configBackup.scheduleTime'?: string

    /**
     * 歌单快照额外备份路径（留空则存于用户数据目录 list/snapshot）。
     * 相对路径基于 data 目录，绝对路径直接使用
     */
    'snapshot.backupPath'?: string

    /**
     * Web播放器名称
     */
    'player.name'?: string

    /**
     * 是否开启Web播放器访问密码
     */
    'player.enableAuth'?: boolean

    /**
     * Web播放器访问密码
     */
    'player.password'?: string

    /**
     * 是否启用自定义歌曲目录
     */
    'user.enableCustomMusicDir'?: boolean

    /**
     * 是否启用针对所有外发请求的代理 (目前主要用于 Music SDK)
     */
    'proxy.all.enabled'?: boolean

    /**
     * 代理地址 (支持 http:// 或 socks5://)
     */
    'proxy.all.address'?: string

    /**
     * 智能自动代理：开启后优先直连，直连失败时自动切换代理并按域名缓存（默认 true）
     */
    'proxy.all.auto'?: boolean

    /**
     * 智能代理封面：开启后对海外/走代理接口返回的封面自动经服务端代理并缓存（默认 true）
     */
    'proxy.cover.auto'?: boolean

    /**
     * 音乐平台(内置音源 SDK)请求是否单独走代理；undefined 表示沿用 proxy.all.*
     */
    'proxy.music.enabled'?: boolean

    /** 音乐平台请求的代理地址 */
    'proxy.music.address'?: string

    /** 自定义音源脚本请求是否单独走代理；undefined 表示沿用 proxy.all.* */
    'proxy.customSource.enabled'?: boolean

    /** 自定义音源脚本请求的代理地址 */
    'proxy.customSource.address'?: string

    /** 应用自身功能(封面代理/识别/远程导入等)请求是否单独走代理；undefined 表示沿用 proxy.all.* */
    'proxy.app.enabled'?: boolean

    /** 应用自身功能请求的代理地址 */
    'proxy.app.address'?: string

    /**
     * 是否禁用数据收集
     */
    disableTelemetry?: boolean

    /**
     * 后台管理界面访问路径，默认为 /admin
     */
    'admin.path'?: string

    /**
     * Web播放器访问路径，默认为空字符串（表示根路径 /）
     */
    'player.path'?: string

    /**
     * 是否启用 Subsonic 协议支持 (默认 true)
     */
    'subsonic.enable'?: boolean

    /**
     * Subsonic 访问路径 (默认 /rest)
     */
    'subsonic.path'?: string

    /**
     * getInternetRadioStations 返回的电台来源 (默认 shared)
     * - shared: 仅服务器级共享电台（管理员后台维护）
     * - user: 仅当前用户自建电台
     * - both: 共享 + 自建都返回
     */
    'subsonic.radioSource'?: 'shared' | 'user' | 'both'

    /**
     * 对外访问基地址 (如 https://music.example.com，默认空)
     * 用于电台等必须返回绝对地址的场景；留空则按请求头 X-Forwarded-Host / X-Real-Host / Host 推断。
     * 反向代理把 Host 改写成 localhost 时，配置该项可确保客户端拿到可连的地址。
     */
    'subsonic.publicBaseUrl'?: string

    /**
     * 是否启用 Subsonic 独立监听端口 (默认 false)
     * 关闭后 Subsonic 仅走主端口的 subsonic.path；subsonic.port 值会保留，重新开启无需重填。
     * 旧配置缺失此键时按默认值(关闭)处理。
     * 注意：关闭该开关后需重启服务，已在监听的端口才会停止。
     */
    'subsonic.standalone'?: boolean

    /**
     * Subsonic 独立监听端口 (默认 4050)
     * 仅当 subsonic.standalone 开启且端口为有效值(>0)时才会单独监听该端口，仅暴露 Subsonic API 且只允许通过 Subsonic 鉴权(verifyAuth)的用户访问。
     */
    'subsonic.port'?: number

    /**
     * 是否开启 Subsonic 调试日志模式 (默认 false)
     */
    'subsonic.enableDebug'?: boolean

    /**
     * 是否启用 Subsonic 在线全网搜索
     */
    'subsonic.onlineSearch'?: boolean

    /**
     * Subsonic 在线搜索模式 (fallback | merge | local_only)
     */
    'subsonic.onlineSearchMode'?: 'fallback' | 'merge' | 'local_only'

    /**
     * 是否在 Subsonic 中公开在线排行榜(只读虚拟播放列表) (默认 false)
     */
    'subsonic.localPlaylist'?: boolean
    'subsonic.customPlaylist'?: boolean
    'subsonic.cachePlaylist'?: boolean
    'subsonic.publicLeaderboards'?: boolean

    /**
     * Subsonic 在线排行榜音源平台 (tx | wy | kg | kw | mg，默认 tx)
     */
    'subsonic.leaderboardSource'?: string

    /** Subsonic 共享歌单内容模式 (leaderboard | playlist | both，默认 leaderboard) */
    'subsonic.sharedListMode'?: string

    /** Subsonic 共享歌单排序 (hot | new，默认 hot) */
    'subsonic.sharedListSort'?: string

    /**
     * Subsonic 评分联动 dislike 的阈值 (默认 1)
     * 评分 rating 满足 0 < rating <= dislikeRating 时视为「不喜欢」，写回 lx-music 原生 dislike 规则。
     * 设为 0 可关闭整条联动（评分仅作评分，不影响 dislike）。
     */
    'subsonic.dislikeRating'?: number

    /**
     * 解耦开关(正向): 评星 -> 不喜欢 是否自动联动 (默认 false)
     * true 时, Subsonic 客户端打低星(0 < rating <= dislikeRating)会写回 lx-music 原生 dislike 规则;
     * false 时, 评星仅记录到该用户 ratings 映射, 不触碰 dislike 规则, 与「不喜欢」解耦。
     */
    'subsonic.linkRatingToDislike'?: boolean



    /**
     * 是否向 Subsonic 客户端暴露 1~5 星评星歌单 (默认 true)
     * 虚拟只读歌单(不落盘、不影响 LX 客户端「我的歌单」)：id 为 rating_1 ~ rating_5。
     * rating_1 承载「我不喜欢」：除 1 星歌曲外并入 dislike 规则命中的歌曲，无真实评分时显示 1 星；
     * 仅控制显示；自动联动分别受对应开关控制，仅补充缺失数据，
     * 便于只能用评星操作的 Subsonic 客户端通过 1 星查找并处理不喜欢。
     */
    'subsonic.ratingPlaylists'?: boolean

    /**
     * Subsonic 列表中是否隐藏 dislike 命中的歌曲 (默认 true)
     * 开启后，命中不喜欢规则的歌曲会直接从专辑/歌单/搜索等列表中剔除；
     * 关闭则保留，仅以评分形式体现（不做剔除）。
     */
    'subsonic.hideDisliked'?: boolean

    /**
     * dislike 是否跨平台同名命中 (默认 false)
     * 各平台歌手 / 专辑 ID 互不相通且无映射表，
     * 开启后同名不同歌手、同名不同专辑会被一并屏蔽（有误伤风险）。
     */
    'subsonic.dislikeCrossSource'?: boolean

    /**
     * 推荐类接口是否排除 dislike 命中的歌曲 (默认 true)
     * 与 hideDisliked 相互独立：
     * - hideDisliked=false 时歌曲仍在歌单/搜索里可见
     * - dislikeNoRecommend=true 时它不会出现在每日推荐 / 随机 / 相似歌曲中
     */
    'subsonic.dislikeNoRecommend'?: boolean

    /**
     * 多歌手匹配模式（合唱歌曲与专辑维度共用）(默认 any)
     * - any     任一位歌手命中即屏蔽（合辑友好）
     * - all     所有歌手都命中才屏蔽（最保守，不牵连合作者）
     * - primary 只看第一位歌手（主唱）
     */
    'subsonic.dislikeDuetMode'?: 'any' | 'all' | 'primary'

    /**
     * dislike 歌名是否做「去版本后缀」归一化 (默认 true)
     * 开启后「晴天 (Live)」「晴天 - Remix」也能命中「晴天」规则，提升召回。
     * 代价：极少数两首不同的歌只差后缀时会被视为同名。
     */
    'subsonic.dislikeNormalizeName'?: boolean

    /**
     * dislike 歌曲 / 专辑级别是否都要求歌手同时匹配 (默认 true)
     * 开启后，只记歌名、没记歌手的规则不会单独命中，
     * 避免不同歌手的同名歌曲 / 同名专辑被一起屏蔽。
     */
    'subsonic.dislikeRequireSinger'?: boolean

    /**
     * Subsonic 推荐池容量 (默认 100)
     * 专辑列表可翻页数 ≈ 该容量 / 客户端请求的 size。
     */
    'subsonic.recommendPoolSize'?: number

    /**
     * Subsonic 在线搜索默认平台 (如 wy,tx,kw,kg,mg)
     */
    'subsonic.onlineSearchSources'?: string

    /**
     * Subsonic 歌词是否包含翻译 (默认 true)
     */
    'subsonic.lyricTranslation'?: boolean

    /**
     * 是否在 Subsonic 歌词未命中时启用公开词库兜底 (LyricsPlus / LRCLIB)
     * @default true
     */
    'subsonic.publicLyricFallback'?: boolean

    /**
     * 是否在 Subsonic 播放音乐时触发服务器缓存保存 (默认 false)
     * 开启后,每次通过 Subsonic 协议播放的曲目会在后台落盘到该用户的缓存目录,
     * 已缓存的曲目会被 downloadAndCache 自动跳过,不会重复下载。
     */
    'subsonic.cacheOnPlay'?: boolean

    /**
     * 是否开启 Subsonic 播放加入默认列表权限 (默认 true)
     * 开启后，用户可在 Web 前端「设置 → 逻辑」中自主开关「Subsonic 播放加入默认列表」（用户侧默认关闭）。
     * 关闭后，用户前端隐藏该设置，且 Subsonic 播放上报不会自动加入默认列表。
     */
    'subsonic.addToDefaultList'?: boolean

    /**
     * Subsonic 下载请求是否保存到服务器 (默认 false)
     * 下载请求的识别是内建能力：标准 /rest/download，以及部分客户端（如 Substreamer）
     * 不走标准下载接口、而用裸 OkHttp 拉 stream（UA=okhttp/x.y.z + Accept-Encoding: gzip）。
     * 识别结果一律落到 music 下载目录（与 cache 播放缓存分开）；本开关只决定是否保存：
     * false 时仍正常把音频投递给客户端，但服务器不落盘、不触发播放预缓存、不补传备份。
     */
    'subsonic.saveDownload'?: boolean

    /**
     * 是否在 Subsonic 播放音乐时优先使用本地缓存/下载文件直接流式传输 (默认 false)
     * 开启后,若服务器该用户目录下已存在此歌曲的缓存或下载文件,直接传输本地流,避免向源站请求在线直链;默认关闭以免服务器自担出向流量
     */
    'subsonic.playCacheFirst'?: boolean
    /** 在「缓存优先」开启的前提下，是否优先使用 OpenList 备份：缓存未命中时若 OpenList 已有该文件，则把网盘/外网直链直接给客户端(省服务器出向流量)。默认 false */
    'subsonic.playCacheFirstUseOpenlist'?: boolean
    /** OpenList 命中后的交付方式：'direct'=给直链(302 跳转，客户端直连网盘/OpenList，省服务器流量)；'proxy'=服务端代理转发(兼容不支持跳转的客户端)；'sign'=给带签名的 OpenList /d/ 直链(适用于没有网盘直链的驱动，预检失败自动降级 proxy)。默认 'direct' */
    'subsonic.openlistDelivery'?: 'direct' | 'proxy' | 'sign'

    /**
     * Subsonic 服务端转码总开关 (默认 false)。开启后,当音源无客户端请求音质(及更低音质)时,
     * 服务端拉取最高可用音质并经 ffmpeg 降码率后流式发给客户端,节省客户端流量(需服务端安装 ffmpeg)。
     */
    'subsonic.transcode.enabled'?: boolean

    /**
     * 转码目标容器格式 (默认 'mp3'),可选 mp3 | opus | aac。
     */
    'subsonic.transcode.format'?: string

    /**
     * 转码并发上限 (默认 2),防止多客户端同时转码压垮服务器 CPU。
     */
    'subsonic.transcode.maxConcurrent'?: number

    /**
     * Subsonic 音质优选总开关 (默认 true)。关闭后 stream 仅做单次解析、不做优先级选择。
     */
    'subsonic.quality.enabled'?: boolean

    /**
     * 音质优先级(从高到低, 逗号分隔), 默认 'flac,320k,128k'。按此顺序主动优选可用音质。
     */
    'subsonic.quality.priority'?: string

    /**
     * 逐源音质优先级覆盖, 如 'subsonic.quality.sources.kw.priority': ['flac','320k']。存在时优先于全局 priority。
     */
    'subsonic.quality.sources'?: Record<string, string[]>

    /**
     * 跨平台优选顺序(逗号分隔), 默认 'kw,tx,wy,mg,kg'。客户端所选源始终优先, 其余按此顺序优选。
     */
    'subsonic.source.priority'?: string

    /**
     * 是否允许跨平台优选 (默认 true)。关闭则只在客户端所选源内做音质优选。
     */
    'subsonic.source.crossPlatform'?: boolean

    /**
     * 同源是否切换其它自定义源脚本 (默认 true)。callUserApiGetMusicUrl 内部已循环同平台候选脚本。
     */
    'subsonic.source.autoSwitchCustom'?: boolean

    /**
     * 歌手信息源优先级
     */
    'singer.sourcePriority': Array<'tx' | 'wy'>
    /**
     * 歌手歌曲最大抓取页数
     */
    'artist.maxFetchPages'?: number
    /**
     * 缓存命名规则
     */
    'cache.namingPattern'?: string
    /**
     * 自定义文件命名模板（当 cache.namingPattern === 'custom' 时生效）
     */
    'cache.customNamingTemplate'?: string
    /**
     * 下载目录自定义子目录模板（如 {singer}/{albumName}，仅作用于下载目录 music/，留空不分子目录）
     */
    'cache.downloadDirTemplate'?: string
    /**
     * 系统默认按音乐平台独立覆盖的命名与目录模板
     */
    'cache.platformTemplates'?: Record<string, {
      enabled?: boolean
      namingPattern?: string
      customNamingTemplate?: string
      downloadDirTemplate?: string
    }>
    /**
     * 缓存存储位置
     */
    serverCacheLocation?: string
    /**
     * 是否允许运行 VM 模式自定义源脚本
     */
    'system.allowUnsafeVM'?: boolean

    // ===== OpenList 备份/同步 =====
    /** 是否启用 OpenList 备份/同步 */
    'openlist.playback.enable'?: boolean
    'openlist.enable'?: boolean
    /** OpenList 地址(如 http://127.0.0.1:5244) */
    'openlist.endpoint'?: string
    /** OpenList 管理员账号(用于 testConnection) */
    'openlist.username'?: string
    /** OpenList 密码 */
    'openlist.password'?: string
    /** OpenList 用户令牌(与账号密码二选一) */
    'openlist.token'?: string
    /** OpenList 中 lx-music 备份根目录 */
    'openlist.root'?: string
    /** 远端可用性校验周期(分钟)，默认 5；已验证记录不逐轮探测 */
    'openlist.verifyInterval'?: number
    /** 双向同步周期(分钟)，默认 60；事件同步另有 5 分钟最小间隔 */
    'openlist.syncInterval'?: number
    'openlist.historyRetentionDays'?: number
    /** 各用户备份目录配置(JSON 数组) */
    'openlist.userBackups'?: string
    /** 是否同步非音频文件(图片/封面等) */
    'openlist.includeNonAudio'?: boolean
    /** 是否仅上传实际播放过的播放缓存（排除预加载、探测、只拉流未播放的文件）。仅作用于用户 cache 目录，不影响已下载歌曲 music 目录 */
    'openlist.onlyPlayed'?: boolean
    /** 严格模式：onlyPlayed 只认「完成播放」（Subsonic scrobble submission=true），"听一下就切走"不算播放。需同时开启 onlyPlayed */
    'openlist.onlyPlayedCompleted'?: boolean
    /** OpenList 外网可访问地址(默认同 openlist.endpoint)。用于把网盘/代理直链回传给客户端；填写时结尾可带或不带斜杠，后台规范化 */
    'openlist.externalUrl'?: string
    /** OpenList /d/ 直链签名有效期(小时)，0 表示不过期。签名用站点令牌做 HMAC，令牌本身不会出现在 URL 里。默认 6 */
    'openlist.signExpireHours'?: number
    /** 是否把系统配置(config.js)同步备份到 OpenList（全局开关，开启后每次同步会上传 config.js 到 <root>/_system/config.js） */
    'openlist.backupSystemConfig'?: boolean
  }
}
