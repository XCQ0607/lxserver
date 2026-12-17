/**
 * 缓存与下载文件命名模式及自定义目录/文件名模板引擎（纯常量/纯函数，无副作用、无 global.lx 依赖）。
 *
 * 单独成模块的原因：云端文件名反解析、灾备重建、前后端预览等工具需要按「用户配置」
 * 渲染或解析文件名，但不应因此拉起 fileCache 的整张依赖图。
 * fileCache.ts 会原样重新导出本模块内容，既有 import 路径保持不变。
 */

export const CACHE_NAMING_PATTERNS = {
    STANDARD: 'standard',       // {Name}_-_{Singer}_-_{Source}_-_{ID}_-_{Quality}
    SIMPLE: 'simple',            // {Name} - {Singer} - {Quality} - {Album}
    SINGER_NAME_QUALITY_ALBUM: 'singer_name_quality_album', // {Singer} - {Name} - {Quality} - {Album}
    SINGER_NAME: 'singer_name', // {Singer} - {Name}
    NAME_SINGER: 'name_singer',  // {Name} - {Singer}
    CUSTOM: 'custom',            // 自定义模板（由 customNamingTemplate 控制）
} as const

export type CacheNamingPattern = typeof CACHE_NAMING_PATTERNS[keyof typeof CACHE_NAMING_PATTERNS]

export const DEFAULT_CUSTOM_NAMING_TEMPLATE = '{name} - {singer}'
export const MAX_SUBDIR_DEPTH = 5
export const MAX_SEGMENT_BYTES = 180
export const MAX_RELATIVE_PATH_BYTES = 220

export const SOURCE_PLATFORM_NAMES: Record<string, string> = {
    tx: 'QQ音乐',
    wy: '网易云音乐',
    kg: '酷狗音乐',
    kw: '酷我音乐',
    mg: '咪咕音乐',
    bd: '千千音乐',
    qishui: '汽水音乐',
    local: '本地音乐',
}

export const getPlatformDisplayName = (source: unknown): string => {
    const raw = String(source ?? '').trim()
    if (!raw) return ''
    return SOURCE_PLATFORM_NAMES[raw.toLowerCase()] || raw
}

export interface TemplateSongContext {
    name?: string
    singer?: string
    albumName?: string
    albumArtist?: string
    albumId?: string
    source?: string
    platform?: string
    sourceName?: string
    quality?: string
    id?: string
    songmid?: string
    interval?: string
    track?: string | number
    disc?: string | number
    year?: string | number
    genre?: string
    language?: string
    company?: string
    bitrate?: string | number
    sampleRate?: string | number
    bitDepth?: string | number
    ext?: string
}

export interface TemplateAudioInspection {
    bitrate?: number
    sampleRate?: number
    bitDepth?: number
    extension?: string
    audioContainer?: string
    duration?: number
    year?: number | string
    genre?: string
    track?: number | string
    disc?: number | string
    albumArtist?: string
}

export interface TemplateValidationResult {
    valid: boolean
    error?: string
    warnings: string[]
}

const WINDOWS_RESERVED_NAME_RE = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i
const ILLEGAL_SEGMENT_CHARS_RE = /[\\/:*?"<>|\x00-\x1f\x7f]/g

/**
 * 归一化命名模式：保留全部 6 种枚举（含 custom），非法值回退为 simple。
 */
export const normalizeNamingPattern = (pattern: unknown): string => {
    if (typeof pattern === 'string' && (Object.values(CACHE_NAMING_PATTERNS) as string[]).includes(pattern)) {
        return pattern
    }
    return CACHE_NAMING_PATTERNS.SIMPLE
}

export const normalizeCustomNamingTemplate = (template: unknown): string => {
    if (typeof template !== 'string') return ''
    return template.trim().slice(0, 300)
}

export const normalizeDownloadDirTemplate = (template: unknown): string => {
    if (typeof template !== 'string') return ''
    return template.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').slice(0, 300)
}

/**
 * 按 UTF-8 字节长度安全截断字符串（不切碎 UTF-16 代理对）。
 */
export const truncateUtf8Bytes = (input: string, maxBytes: number): string => {
    if (maxBytes <= 0 || !input) return ''
    if (Buffer.byteLength(input, 'utf8') <= maxBytes) return input
    let result = ''
    let bytes = 0
    for (const ch of input) {
        const chBytes = Buffer.byteLength(ch, 'utf8')
        if (bytes + chBytes > maxBytes) break
        result += ch
        bytes += chBytes
    }
    return result.replace(/[\s.]+$/, '')
}

/**
 * 对单个路径段（目录名或文件基名）做跨平台安全清洗：
 * - 替换非法字符（含 / \ : * ? " < > | 及控制字符，避免 openlistRecoveryManifest 因 : 报错）
 * - 去掉前导/尾随空白、前导点号（防隐藏目录及 backupPolicy 过滤）、尾随点号（NTFS 静默剥离）
 * - 拦截 . / .. 并转义 Windows 保留设备名（CON/PRN/AUX/NUL/COM1-9/LPT1-9）
 * - 按 UTF-8 字节上限截断
 */
export const sanitizePathSegment = (raw: unknown, maxBytes = MAX_SEGMENT_BYTES): string => {
    let seg = String(raw ?? '')
        .replace(ILLEGAL_SEGMENT_CHARS_RE, '_')
        .replace(/\s+/g, ' ')
        .trim()

    // 剥离前导点号（防隐藏目录/backupPolicy 跳过）与尾随点号/空白（NTFS 会静默剥离导致路径失配）
    seg = seg.replace(/^\.+/, '').replace(/[\s.]+$/, '').trim()

    if (!seg || seg === '.' || seg === '..') return ''
    if (WINDOWS_RESERVED_NAME_RE.test(seg)) {
        seg = `_${seg}`
    }
    seg = truncateUtf8Bytes(seg, maxBytes).replace(/^\.+/, '').replace(/[\s.]+$/, '').trim()
    if (!seg || seg === '.' || seg === '..') return ''
    if (WINDOWS_RESERVED_NAME_RE.test(seg)) {
        seg = `_${seg}`
    }
    return seg
}

const VARIABLE_ALIASES: Record<string, keyof TemplateSongContext> = {
    name: 'name',
    title: 'name',
    singer: 'singer',
    artist: 'singer',
    album: 'albumName',
    albumname: 'albumName',
    albumartist: 'albumArtist',
    album_artist: 'albumArtist',
    albumid: 'albumId',
    album_id: 'albumId',
    source: 'source',
    platform: 'platform',
    platformname: 'platform',
    sourcename: 'sourceName',
    quality: 'quality',
    id: 'id',
    songid: 'id',
    songmid: 'songmid',
    interval: 'interval',
    duration: 'interval',
    track: 'track',
    tracknumber: 'track',
    disc: 'disc',
    discnumber: 'disc',
    year: 'year',
    date: 'year',
    genre: 'genre',
    language: 'language',
    lang: 'language',
    lan: 'language',
    company: 'company',
    label: 'company',
    publisher: 'company',
    bitrate: 'bitrate',
    samplerate: 'sampleRate',
    bitdepth: 'bitDepth',
    ext: 'ext',
    codec: 'ext',
}

const normalizeYearValue = (raw: unknown): string => {
    if (raw === undefined || raw === null || raw === '') return ''
    if (typeof raw === 'number' && Number.isFinite(raw)) {
        if (raw >= 1000 && raw <= 2999) return String(Math.trunc(raw))
        // Unix timestamp in ms or seconds
        const ms = raw > 1e11 ? raw : (raw > 1e8 ? raw * 1000 : 0)
        if (ms > 0) {
            const yr = new Date(ms).getUTCFullYear()
            if (yr >= 1900 && yr <= 2999) return String(yr)
        }
        return String(raw)
    }
    const str = String(raw).trim()
    if (!str) return ''
    if (/^\d{10,13}$/.test(str)) {
        const num = Number(str)
        const ms = str.length >= 12 ? num : num * 1000
        const yr = new Date(ms).getUTCFullYear()
        if (yr >= 1900 && yr <= 2999) return String(yr)
    }
    const yearMatch = str.match(/\b((?:19|20)\d{2})\b/)
    if (yearMatch) return yearMatch[1]
    return str
}

const formatDurationToInterval = (seconds: unknown): string => {
    const num = Number(seconds)
    if (!Number.isFinite(num) || num <= 0) return ''
    const total = Math.round(num)
    const mins = Math.floor(total / 60)
    const secs = total % 60
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

const formatRawVariable = (canonical: keyof TemplateSongContext, ctx: TemplateSongContext): string => {
    if (canonical === 'albumArtist') {
        const val = ctx.albumArtist || ctx.singer || ''
        return String(val).trim()
    }
    if (canonical === 'platform') {
        return getPlatformDisplayName(ctx.platform || ctx.source)
    }
    if (canonical === 'sourceName') {
        const val = ctx.sourceName || getPlatformDisplayName(ctx.source) || ctx.source || ''
        return String(val).trim()
    }
    if (canonical === 'songmid') {
        const val = ctx.songmid || ctx.id || ''
        return String(val).trim()
    }
    if (canonical === 'id') {
        const val = ctx.id || ctx.songmid || ''
        return String(val).trim()
    }
    if (canonical === 'track') {
        const raw = ctx.track
        if (raw === undefined || raw === null || raw === '') return ''
        const str = String(raw).trim()
        const num = Number.parseInt(str, 10)
        if (Number.isFinite(num) && num > 0 && /^\d+$/.test(str)) {
            return String(num).padStart(2, '0')
        }
        return str
    }
    if (canonical === 'disc') {
        const raw = ctx.disc
        if (raw === undefined || raw === null || raw === '') return ''
        return String(raw).trim()
    }
    if (canonical === 'year') {
        return normalizeYearValue(ctx.year)
    }
    const val = ctx[canonical]
    if (val === undefined || val === null) return ''
    return String(val).trim()
}

const resolveTokenExpression = (expr: string, ctx: TemplateSongContext): { value: string; resolvedNonEmpty: boolean; recognized: boolean } => {
    const trimmed = expr.trim()
    if (!trimmed) return { value: '', resolvedNonEmpty: false, recognized: false }

    // 拆分兜底语法 {key|fallback}
    const pipeIdx = trimmed.indexOf('|')
    const keyPart = (pipeIdx >= 0 ? trimmed.slice(0, pipeIdx) : trimmed).trim()
    const fallbackPart = pipeIdx >= 0 ? trimmed.slice(pipeIdx + 1) : undefined

    let transform: 'upper' | 'lower' | null = null
    let rawKey = keyPart

    // 支持 {$upper:key} / {$lower:key} 以及 MusicSync 风格 {$upperkey} / {$lowerkey}
    const colonModMatch = rawKey.match(/^\$(upper|lower):(.+)$/i)
    if (colonModMatch) {
        transform = colonModMatch[1].toLowerCase() as 'upper' | 'lower'
        rawKey = colonModMatch[2].trim()
    } else {
        const prefixModMatch = rawKey.match(/^\$(upper|lower)(.+)$/i)
        if (prefixModMatch) {
            transform = prefixModMatch[1].toLowerCase() as 'upper' | 'lower'
            rawKey = prefixModMatch[2].trim()
        }
    }

    const canonical = VARIABLE_ALIASES[rawKey.toLowerCase()]
    if (!canonical) {
        return { value: '', resolvedNonEmpty: false, recognized: false }
    }

    let val = formatRawVariable(canonical, ctx)
    const hasPrimary = val.length > 0
    if (!hasPrimary && fallbackPart !== undefined) {
        val = fallbackPart
    }
    // 单个变量值先做非法字符替换，避免 AC/DC 或恶意元数据注入路径分隔符
    val = val.replace(ILLEGAL_SEGMENT_CHARS_RE, '_').trim()
    if (transform === 'upper') val = val.toUpperCase()
    else if (transform === 'lower') val = val.toLowerCase()

    return {
        value: val,
        resolvedNonEmpty: val.length > 0,
        recognized: true,
    }
}

const TOKEN_RE = /\{([^{}]+)\}|%([^%\s/\\]+)%/g

/**
 * 渲染单个模板段（不含目录分隔符 `/`）：
 * 1. 先处理条件块 `[...]`：若块内含变量占位符且全部解析为空，则整块省略；
 * 2. 再替换所有 `{var}` 与 `%var%` 占位符。
 */
const renderSegmentRaw = (segmentTemplate: string, ctx: TemplateSongContext): string => {
    // 处理非嵌套条件块 [...]
    const withConditionals = segmentTemplate.replace(/\[([^\[\]]+)\]/g, (_match, inner: string) => {
        let tokenCount = 0
        let nonEmptyCount = 0
        const rendered = inner.replace(TOKEN_RE, (_m, braceExpr?: string, pctExpr?: string) => {
            tokenCount++
            const res = resolveTokenExpression(braceExpr ?? pctExpr ?? '', ctx)
            if (res.resolvedNonEmpty) nonEmptyCount++
            return res.value
        })
        if (tokenCount > 0 && nonEmptyCount === 0) return ''
        return rendered
    })

    return withConditionals.replace(TOKEN_RE, (_m, braceExpr?: string, pctExpr?: string) => {
        const res = resolveTokenExpression(braceExpr ?? pctExpr ?? '', ctx)
        return res.value
    })
}

/**
 * 从 songInfo + quality + 音频探测结果提取统一的模板变量上下文。
 */
export const extractTemplateContext = (
    songInfo: any,
    quality?: string,
    inspection?: TemplateAudioInspection,
): TemplateSongContext => {
    const albumRaw = songInfo?.albumName || songInfo?.meta?.albumName ||
        (typeof songInfo?.album === 'string' ? songInfo.album : songInfo?.album?.name) || ''
    const extRaw = inspection?.extension || songInfo?.ext || ''
    const extClean = String(extRaw).replace(/^\./, '').toLowerCase()
    const idRaw = songInfo?.songmid || songInfo?.meta?.songmid || songInfo?.id || ''
    const sourceRaw = songInfo?.source || ''
    const platformName = getPlatformDisplayName(songInfo?.platform || sourceRaw)

    return {
        name: songInfo?.name || songInfo?.title || '',
        singer: songInfo?.singer || songInfo?.artist || '',
        albumName: albumRaw,
        albumArtist: songInfo?.albumArtist || songInfo?.meta?.albumArtist || inspection?.albumArtist || songInfo?.singer || '',
        albumId: String(songInfo?.albumId || songInfo?.meta?.albumId || ''),
        source: sourceRaw,
        platform: platformName,
        sourceName: songInfo?.sourceName || platformName || sourceRaw,
        quality: quality || songInfo?.quality || '',
        id: songInfo?.id || idRaw,
        songmid: idRaw,
        interval: songInfo?.interval || songInfo?.meta?.interval || formatDurationToInterval(inspection?.duration),
        track: songInfo?.track ?? songInfo?.trackNumber ?? songInfo?.meta?.track ?? songInfo?.meta?.trackNumber ?? inspection?.track,
        disc: songInfo?.disc ?? songInfo?.discNumber ?? songInfo?.meta?.disc ?? songInfo?.meta?.discNumber ?? inspection?.disc,
        year: songInfo?.year ?? songInfo?.date ?? songInfo?.publishTime ?? songInfo?.meta?.year ?? songInfo?.meta?.date ?? inspection?.year,
        genre: songInfo?.genre ?? songInfo?.meta?.genre ?? inspection?.genre,
        language: songInfo?.language ?? songInfo?.lang ?? songInfo?.meta?.language,
        company: songInfo?.company ?? songInfo?.label ?? songInfo?.meta?.company,
        bitrate: inspection?.bitrate ?? songInfo?.bitrate,
        sampleRate: inspection?.sampleRate ?? songInfo?.sampleRate,
        bitDepth: inspection?.bitDepth ?? songInfo?.bitDepth,
        ext: extClean,
    }
}

/**
 * 渲染自定义文件名模板（仅返回单段文件基名，不含 `/` 与扩展名）。
 */
export const renderFileNameTemplate = (
    template: string,
    ctx: TemplateSongContext,
    fallbackBase = 'Unknown',
    maxBytes = MAX_SEGMENT_BYTES,
): string => {
    const cleanTpl = normalizeCustomNamingTemplate(template) || DEFAULT_CUSTOM_NAMING_TEMPLATE
    // 文件名模板不允许出现目录分隔符，先将模板中的 / 和 \ 替换为 _
    const singleSegTpl = cleanTpl.replace(/[\\/]+/g, '_')
    const rendered = renderSegmentRaw(singleSegTpl, ctx)
    const safe = sanitizePathSegment(rendered, maxBytes)
    if (safe) return safe
    return sanitizePathSegment(fallbackBase, maxBytes) || 'Unknown'
}

/**
 * 渲染自定义保存子目录模板（返回 POSIX `/` 分隔的相对路径，无前导/尾随 `/`，空模板或全空段返回 `''`）。
 * 自动折叠空段（如 `{singer}/{albumName}` 专辑为空时折叠为 `周杰伦`），并限制最大深度与总字节长度。
 */
export const renderSubDirTemplate = (
    template: string,
    ctx: TemplateSongContext,
    maxDepth = MAX_SUBDIR_DEPTH,
    maxTotalBytes = MAX_RELATIVE_PATH_BYTES - 64,
): string => {
    const normalized = normalizeDownloadDirTemplate(template)
    if (!normalized) return ''

    const rawSegments = normalized.split('/').filter(Boolean)
    const renderedSegments: string[] = []
    let totalBytes = 0

    for (const segTpl of rawSegments) {
        if (renderedSegments.length >= maxDepth) break
        if (segTpl === '.' || segTpl === '..') continue
        const rendered = renderSegmentRaw(segTpl, ctx)
        const safe = sanitizePathSegment(rendered, 96)
        if (!safe) continue
        const segBytes = Buffer.byteLength(safe, 'utf8') + (renderedSegments.length > 0 ? 1 : 0)
        if (totalBytes + segBytes > maxTotalBytes) break
        renderedSegments.push(safe)
        totalBytes += segBytes
    }

    return renderedSegments.join('/')
}

/**
 * 校验文件名模板合法性（用于前端与后端配置保存）。
 */
export const validateNamingTemplate = (template: unknown): TemplateValidationResult => {
    const warnings: string[] = []
    if (typeof template !== 'string' || !template.trim()) {
        return { valid: false, error: '文件命名模板不能为空', warnings }
    }
    const trimmed = template.trim()
    if (trimmed.length > 300) {
        return { valid: false, error: '文件命名模板长度不能超过 300 字符', warnings }
    }
    if (/[\\/]/.test(trimmed)) {
        return { valid: false, error: '文件命名模板不能包含路径分隔符 / 或 \\，子目录请填写在“保存路径模板”中', warnings }
    }
    const openBraces = (trimmed.match(/\{/g) || []).length
    const closeBraces = (trimmed.match(/\}/g) || []).length
    if (openBraces !== closeBraces) {
        return { valid: false, error: '模板中的花括号 { } 未成对闭合', warnings }
    }
    const openBrackets = (trimmed.match(/\[/g) || []).length
    const closeBrackets = (trimmed.match(/\]/g) || []).length
    if (openBrackets !== closeBrackets) {
        return { valid: false, error: '模板中的条件块方括号 [ ] 未成对闭合', warnings }
    }
    // 检查模板字面文本中的非法文件名字符（排除 {var|fallback} 与 {$upper:var} 等占位符内部语法）
    const literalOnly = trimmed.replace(TOKEN_RE, '')
    if (/[*?"<>|:\x00-\x1f]/.test(literalOnly)) {
        warnings.push('模板包含非法文件名字符（* ? " < > | :），渲染时将自动替换为 _')
    }
    let hasVariable = false
    const unknownTokens: string[] = []
    for (const match of trimmed.matchAll(TOKEN_RE)) {
        const expr = match[1] ?? match[2] ?? ''
        const res = resolveTokenExpression(expr, { name: 'a', singer: 'b', albumName: 'c', source: 'tx', quality: 'flac', id: '1', songmid: '1' })
        if (!res.recognized) {
            unknownTokens.push(match[0])
        } else {
            hasVariable = true
        }
    }
    if (unknownTokens.length > 0) {
        return { valid: false, error: `未识别的变量占位符: ${unknownTokens.join('、')}`, warnings }
    }
    if (!hasVariable) {
        warnings.push('模板未包含任何动态变量，多首歌曲可能会因同名而自动追加 (ID) 后缀')
    }
    return { valid: true, warnings }
}

/**
 * 校验子目录模板合法性（空字符串表示不分子目录，合法）。
 */
export const validateDirTemplate = (template: unknown): TemplateValidationResult => {
    const warnings: string[] = []
    if (template === undefined || template === null || String(template).trim() === '') {
        return { valid: true, warnings }
    }
    const raw = String(template).trim()
    if (raw.length > 300) {
        return { valid: false, error: '保存路径模板长度不能超过 300 字符', warnings }
    }
    if (/^[a-zA-Z]:/.test(raw) || raw.startsWith('/') || raw.startsWith('\\')) {
        return { valid: false, error: '保存路径模板仅支持相对子目录（不能以 /、\\ 或盘符开头）', warnings }
    }
    const segments = raw.replace(/\\/g, '/').split('/').filter(Boolean)
    if (segments.some(seg => seg === '.' || seg === '..' || seg.includes('..'))) {
        return { valid: false, error: '保存路径模板不允许包含 . 或 .. 路径段', warnings }
    }
    if (segments.length > MAX_SUBDIR_DEPTH) {
        return { valid: false, error: `保存路径层级不能超过 ${MAX_SUBDIR_DEPTH} 级`, warnings }
    }
    const openBraces = (raw.match(/\{/g) || []).length
    const closeBraces = (raw.match(/\}/g) || []).length
    if (openBraces !== closeBraces) {
        return { valid: false, error: '目录模板中的花括号 { } 未成对闭合', warnings }
    }
    const openBrackets = (raw.match(/\[/g) || []).length
    const closeBrackets = (raw.match(/\]/g) || []).length
    if (openBrackets !== closeBrackets) {
        return { valid: false, error: '目录模板中的条件块方括号 [ ] 未成对闭合', warnings }
    }
    const unknownTokens: string[] = []
    for (const match of raw.matchAll(TOKEN_RE)) {
        const expr = match[1] ?? match[2] ?? ''
        const res = resolveTokenExpression(expr, { name: 'a', singer: 'b', albumName: 'c', source: 'tx', quality: 'flac', id: '1', songmid: '1' })
        if (!res.recognized) {
            unknownTokens.push(match[0])
        }
    }
    if (unknownTokens.length > 0) {
        return { valid: false, error: `未识别的变量占位符: ${unknownTokens.join('、')}`, warnings }
    }
    return { valid: true, warnings }
}
