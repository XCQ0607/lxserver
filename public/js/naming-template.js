/**
 * 共享前端自定义文件命名与下载子目录模板引擎（Web 播放器与管理后台共用）。
 * 与后端 src/server/music/cacheNamingPattern.ts 保持完全一致的变量集、修饰符、校验与清洗规则，
 * 并提供可视化 Tag 令牌解析/序列化、平台字段可用性元数据与多平台预览示例。
 */
(function (root) {
    'use strict';

    const CACHE_NAMING_PATTERNS = {
        STANDARD: 'standard',
        SIMPLE: 'simple',
        SINGER_NAME_QUALITY_ALBUM: 'singer_name_quality_album',
        SINGER_NAME: 'singer_name',
        NAME_SINGER: 'name_singer',
        CUSTOM: 'custom',
    };

    const DEFAULT_CUSTOM_TEMPLATE = '{name} - {singer}';
    const DEFAULT_CUSTOM_NAMING_TEMPLATE = DEFAULT_CUSTOM_TEMPLATE;
    const VALID_PATTERNS = ['standard', 'simple', 'singer_name_quality_album', 'singer_name', 'name_singer', 'custom'];
    const MAX_SUBDIR_DEPTH = 5;
    const MAX_SEGMENT_BYTES = 180;
    const MAX_RELATIVE_PATH_BYTES = 220;
    const WINDOWS_RESERVED_NAME_RE = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
    const ILLEGAL_SEGMENT_CHARS_RE = /[\\/:*?"<>|\x00-\x1f\x7f]/g;
    const TOKEN_RE = /\{([^{}]+)\}|%([^%\s/\\]+)%/g;

    const SOURCE_PLATFORM_NAMES = {
        tx: 'QQ音乐',
        wy: '网易云音乐',
        kg: '酷狗音乐',
        kw: '酷我音乐',
        mg: '咪咕音乐',
        bd: '千千音乐',
        qishui: '汽水音乐',
        local: '本地音乐',
    };

    const getPlatformDisplayName = (source) => {
        const raw = String(source ?? '').trim();
        if (!raw) return '';
        return SOURCE_PLATFORM_NAMES[raw.toLowerCase()] || raw;
    };

    const VARIABLE_ALIASES = {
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
    };

    /**
     * 全量字段目录与各平台可用性说明（与后端 cacheNamingPattern.ts 严格对齐）
     * availability:
     *   - 'all': 全平台稳定提供
     *   - 'audio': 下载/探测音频文件后自动提取
     *   - 'partial': 部分平台或音频内嵌标签提供，建议配合兜底值或条件省略
     */
    const VARIABLE_CATALOG = [
        // 歌曲信息
        {
            key: 'name',
            label: '歌名',
            category: 'song',
            tone: 'indigo',
            availability: 'all',
            availabilityLabel: '全平台',
            availabilityHint: '网易云 / QQ / 酷狗 / 酷我 / 咪咕 / 汽水 / 本地均稳定提供',
            defaultFallbacks: ['未知歌曲'],
            sample: '七里香',
        },
        {
            key: 'singer',
            label: '歌手',
            category: 'song',
            tone: 'blue',
            availability: 'all',
            availabilityLabel: '全平台',
            availabilityHint: '所有平台均稳定提供，多歌手通常以顿号或斜杠分隔（斜杠会自动清洗为下划线）',
            defaultFallbacks: ['未知歌手', '群星'],
            sample: '周杰伦',
        },
        {
            key: 'albumName',
            label: '专辑',
            category: 'song',
            tone: 'sky',
            availability: 'all',
            availabilityLabel: '全平台(单曲可空)',
            availabilityHint: '主流平台均提供，但部分单曲、翻唱或 Live 可能无专辑名，建议设置兜底值如「未知专辑」或「单曲」',
            defaultFallbacks: ['未知专辑', '单曲', '未分类'],
            sample: '七里香',
        },
        {
            key: 'albumArtist',
            label: '专辑艺人',
            category: 'song',
            tone: 'indigo',
            availability: 'partial',
            availabilityLabel: '标签/回退歌手',
            availabilityHint: '优先读取音频内嵌 AlbumArtist 标签；若在线歌曲未提供，将自动回退为歌手名',
            defaultFallbacks: ['群星', 'Various Artists'],
            sample: '周杰伦',
        },
        {
            key: 'interval',
            label: '时长',
            category: 'song',
            tone: 'violet',
            availability: 'all',
            availabilityLabel: '全平台',
            availabilityHint: '所有平台均提供歌曲时长（如 04:59，写入文件名时冒号会自动清洗为 04_59）',
            defaultFallbacks: [],
            sample: '04_59',
        },
        {
            key: 'genre',
            label: '流派',
            category: 'song',
            tone: 'fuchsia',
            availability: 'partial',
            availabilityLabel: 'QQ/内嵌标签',
            availabilityHint: 'QQ音乐详情接口直接提供（如 Pop）；其他平台来自音频内嵌标签，建议设兜底或条件省略',
            defaultFallbacks: ['未分类', 'Pop'],
            sample: 'Pop',
        },
        {
            key: 'language',
            label: '语种',
            category: 'song',
            tone: 'violet',
            availability: 'partial',
            availabilityLabel: 'QQ/酷我',
            availabilityHint: 'QQ音乐详情与酷我专辑接口自动补全（如 国语、英语、粤语）；其他平台可能为空，建议设兜底或条件省略',
            defaultFallbacks: ['未知语种', '其他'],
            sample: '国语',
        },
        {
            key: 'company',
            label: '唱片公司',
            category: 'source',
            tone: 'amber',
            availability: 'partial',
            availabilityLabel: 'QQ/酷我',
            availabilityHint: 'QQ音乐详情与酷我专辑接口自动补全（如 杰威尔音乐、滚石唱片）；其他平台可能为空',
            defaultFallbacks: ['独立发行'],
            sample: '杰威尔音乐有限公司',
        },
        // 音质技术
        {
            key: 'quality',
            label: '音质',
            category: 'audio',
            tone: 'emerald',
            availability: 'all',
            availabilityLabel: '全平台',
            availabilityHint: '实际下载音质标识（如 flac、flac24bit、hires、320k、128k），可配合「全大写」显示为 FLAC',
            defaultFallbacks: [],
            sample: 'flac',
        },
        {
            key: 'bitrate',
            label: '码率',
            category: 'audio',
            tone: 'teal',
            availability: 'audio',
            availabilityLabel: '音频探测',
            availabilityHint: '下载后自动探测音频实际码率（kbps，如 980、320）；浏览器直下前可能为空',
            defaultFallbacks: [],
            sample: '980',
        },
        {
            key: 'sampleRate',
            label: '采样率',
            category: 'audio',
            tone: 'cyan',
            availability: 'audio',
            availabilityLabel: '音频探测',
            availabilityHint: '下载后自动探测采样率（Hz，如 44100、96000）',
            defaultFallbacks: [],
            sample: '44100',
        },
        {
            key: 'bitDepth',
            label: '位深',
            category: 'audio',
            tone: 'emerald',
            availability: 'audio',
            availabilityLabel: '无损探测',
            availabilityHint: '无损音频（FLAC/WAV 等）自动探测位深（如 16、24），有损 MP3 通常为空，建议开启「条件省略」',
            defaultFallbacks: [],
            sample: '16',
        },
        {
            key: 'ext',
            label: '格式',
            category: 'audio',
            tone: 'teal',
            availability: 'audio',
            availabilityLabel: '音频探测',
            availabilityHint: '音频容器扩展名（如 flac、mp3、m4a，不含点号）；文件名会自动追加扩展名，常用于按格式分子目录',
            defaultFallbacks: [],
            sample: 'flac',
        },
        // 来源与编号
        {
            key: 'platform',
            label: '平台名',
            category: 'source',
            tone: 'amber',
            availability: 'all',
            availabilityLabel: '全平台',
            availabilityHint: '根据歌曲来源自动映射为中文平台名称（QQ音乐 / 网易云音乐 / 酷狗音乐 / 酷我音乐 / 咪咕音乐等）',
            defaultFallbacks: ['其他平台'],
            sample: 'QQ音乐',
        },
        {
            key: 'source',
            label: '平台代码',
            category: 'source',
            tone: 'orange',
            availability: 'all',
            availabilityLabel: '全平台',
            availabilityHint: '平台简写代码（tx / wy / kg / kw / mg / bd / qishui / local）',
            defaultFallbacks: [],
            sample: 'tx',
        },
        {
            key: 'sourceName',
            label: '解析音源',
            category: 'source',
            tone: 'amber',
            availability: 'all',
            availabilityLabel: '音源/回退平台',
            availabilityHint: '优先显示实际解析该曲目的自定义音源名称；未记录音源名时自动回退为中文平台名',
            defaultFallbacks: [],
            sample: 'QQ音乐',
        },
        {
            key: 'songmid',
            label: '平台ID',
            category: 'source',
            tone: 'orange',
            availability: 'all',
            availabilityLabel: '全平台',
            availabilityHint: '歌曲在原平台的唯一 ID（如 QQ 的 songmid、网易云的歌曲 ID、酷狗的 AudioID）',
            defaultFallbacks: [],
            sample: '004Z8Ihr0JIu5s',
        },
        {
            key: 'id',
            label: '系统ID',
            category: 'source',
            tone: 'amber',
            availability: 'all',
            availabilityLabel: '全平台',
            availabilityHint: '服务端内部规范化歌曲 ID（通常含平台前缀如 tx_004Z8Ihr0JIu5s）',
            defaultFallbacks: [],
            sample: 'tx_004Z8Ihr0JIu5s',
        },
        {
            key: 'albumId',
            label: '专辑ID',
            category: 'source',
            tone: 'orange',
            availability: 'partial',
            availabilityLabel: '多数平台',
            availabilityHint: '网易云、酷狗、酷我、咪咕等提供专辑 ID；单曲或部分平台可能为空',
            defaultFallbacks: [],
            sample: '003DFQB8300001',
        },
        {
            key: 'year',
            label: '年份',
            category: 'source',
            tone: 'rose',
            availability: 'partial',
            availabilityLabel: '部分平台/标签',
            availabilityHint: '自动提取 4 位发行年份（如 2004）。网易云/QQ专辑或内嵌标签常见，酷狗/酷我搜索常为空，建议设兜底或条件省略',
            defaultFallbacks: ['未知年份'],
            sample: '2004',
        },
        {
            key: 'track',
            label: '音轨号',
            category: 'source',
            tone: 'rose',
            availability: 'partial',
            availabilityLabel: '部分平台/标签',
            availabilityHint: '两位补零音轨号（如 02）。主要来自专辑详情或内嵌标签，在线搜索单曲常为空，强烈建议开启「条件省略」',
            defaultFallbacks: [],
            sample: '02',
        },
        {
            key: 'disc',
            label: '碟号',
            category: 'source',
            tone: 'rose',
            availability: 'partial',
            availabilityLabel: '内嵌标签',
            availabilityHint: '多碟专辑碟号（如 1、2），主要来自音频内嵌标签，建议开启「条件省略」',
            defaultFallbacks: [],
            sample: '1',
        },
    ];

    const VARIABLE_MAP = {};
    VARIABLE_CATALOG.forEach((def) => {
        VARIABLE_MAP[def.key] = def;
    });

    /**
     * 各音乐平台经 API 补全后的真实字段支持矩阵
     * native: 平台 API 直接或下载补全稳定提供; audio: 音频文件探测; partial: 依赖内嵌标签或单曲可能为空
     */
    const PLATFORM_LIST = [
        { key: 'default', label: '通用默认', short: '通用', badge: '默认' },
        { key: 'tx', label: 'QQ音乐', short: 'QQ', badge: 'tx' },
        { key: 'wy', label: '网易云音乐', short: '网易云', badge: 'wy' },
        { key: 'kg', label: '酷狗音乐', short: '酷狗', badge: 'kg' },
        { key: 'kw', label: '酷我音乐', short: '酷我', badge: 'kw' },
        { key: 'mg', label: '咪咕音乐', short: '咪咕', badge: 'mg' },
        { key: 'local', label: '本地音乐', short: '本地', badge: 'local' },
    ];

    const PLATFORM_NATIVE_FIELDS = {
        tx: new Set(['name', 'singer', 'albumName', 'interval', 'quality', 'platform', 'source', 'sourceName', 'songmid', 'id', 'albumId', 'year', 'track', 'disc', 'genre', 'language', 'company']),
        wy: new Set(['name', 'singer', 'albumName', 'interval', 'quality', 'platform', 'source', 'sourceName', 'songmid', 'id', 'albumId', 'year', 'track', 'disc']),
        kg: new Set(['name', 'singer', 'albumName', 'interval', 'quality', 'platform', 'source', 'sourceName', 'songmid', 'id', 'albumId', 'year']),
        kw: new Set(['name', 'singer', 'albumName', 'interval', 'quality', 'platform', 'source', 'sourceName', 'songmid', 'id', 'albumId', 'year', 'track', 'language', 'company']),
        mg: new Set(['name', 'singer', 'albumName', 'interval', 'quality', 'platform', 'source', 'sourceName', 'songmid', 'id', 'albumId']),
        local: new Set(['name', 'singer', 'albumName', 'albumArtist', 'interval', 'quality', 'platform', 'source', 'sourceName', 'id', 'year', 'track', 'disc', 'genre']),
    };

    const getFieldPlatformStatus = (fieldKey, platformKey) => {
        const def = VARIABLE_MAP[fieldKey];
        if (!def) return 'partial';
        if (def.availability === 'audio') return 'audio';
        if (!platformKey || platformKey === 'default') return def.availability;
        const set = PLATFORM_NATIVE_FIELDS[platformKey];
        if (!set) return def.availability;
        return set.has(fieldKey) ? 'all' : 'partial';
    };

    const getVariableDef = (rawKey) => {
        if (!rawKey) return null;
        const canonical = VARIABLE_ALIASES[String(rawKey).trim().toLowerCase()];
        return canonical ? (VARIABLE_MAP[canonical] || null) : null;
    };

    const utf8ByteLength = (str) => {
        if (!str) return 0;
        if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str).length;
        return unescape(encodeURIComponent(str)).length;
    };

    const truncateUtf8Bytes = (input, maxBytes) => {
        if (maxBytes <= 0 || !input) return '';
        if (utf8ByteLength(input) <= maxBytes) return input;
        let result = '';
        let bytes = 0;
        for (const ch of input) {
            const chBytes = utf8ByteLength(ch);
            if (bytes + chBytes > maxBytes) break;
            result += ch;
            bytes += chBytes;
        }
        return result.replace(/[\s.]+$/, '');
    };

    const sanitizePathSegment = (raw, maxBytes = MAX_SEGMENT_BYTES) => {
        let seg = String(raw ?? '')
            .replace(ILLEGAL_SEGMENT_CHARS_RE, '_')
            .replace(/\s+/g, ' ')
            .trim();
        seg = seg.replace(/^\.+/, '').replace(/[\s.]+$/, '').trim();
        if (!seg || seg === '.' || seg === '..') return '';
        if (WINDOWS_RESERVED_NAME_RE.test(seg)) seg = '_' + seg;
        seg = truncateUtf8Bytes(seg, maxBytes).replace(/^\.+/, '').replace(/[\s.]+$/, '').trim();
        if (!seg || seg === '.' || seg === '..') return '';
        if (WINDOWS_RESERVED_NAME_RE.test(seg)) seg = '_' + seg;
        return seg;
    };

    const normalizeNamingPattern = (pattern) => {
        if (typeof pattern === 'string' && VALID_PATTERNS.includes(pattern)) return pattern;
        return 'simple';
    };

    const normalizeCustomNamingTemplate = (template) => {
        if (typeof template !== 'string') return '';
        return template.trim().slice(0, 300);
    };

    const normalizeDownloadDirTemplate = (template) => {
        if (typeof template !== 'string') return '';
        return template.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').slice(0, 300);
    };

    const normalizeYearValue = (raw) => {
        if (raw === undefined || raw === null || raw === '') return '';
        if (typeof raw === 'number' && Number.isFinite(raw)) {
            if (raw >= 1000 && raw <= 2999) return String(Math.trunc(raw));
            const ms = raw > 1e11 ? raw : (raw > 1e8 ? raw * 1000 : 0);
            if (ms > 0) {
                const yr = new Date(ms).getUTCFullYear();
                if (yr >= 1900 && yr <= 2999) return String(yr);
            }
            return String(raw);
        }
        const str = String(raw).trim();
        if (!str) return '';
        if (/^\d{10,13}$/.test(str)) {
            const num = Number(str);
            const ms = str.length >= 12 ? num : num * 1000;
            const yr = new Date(ms).getUTCFullYear();
            if (yr >= 1900 && yr <= 2999) return String(yr);
        }
        const yearMatch = str.match(/\b((?:19|20)\d{2})\b/);
        if (yearMatch) return yearMatch[1];
        return str;
    };

    const formatRawVariable = (canonical, ctx) => {
        if (canonical === 'albumArtist') return String(ctx.albumArtist || ctx.singer || '').trim();
        if (canonical === 'platform') return getPlatformDisplayName(ctx.platform || ctx.source);
        if (canonical === 'sourceName') return String(ctx.sourceName || getPlatformDisplayName(ctx.source) || ctx.source || '').trim();
        if (canonical === 'songmid') return String(ctx.songmid || ctx.id || '').trim();
        if (canonical === 'id') return String(ctx.id || ctx.songmid || '').trim();
        if (canonical === 'track') {
            const raw = ctx.track;
            if (raw === undefined || raw === null || raw === '') return '';
            const str = String(raw).trim();
            const num = Number.parseInt(str, 10);
            if (Number.isFinite(num) && num > 0 && /^\d+$/.test(str)) return String(num).padStart(2, '0');
            return str;
        }
        if (canonical === 'disc') {
            const raw = ctx.disc;
            if (raw === undefined || raw === null || raw === '') return '';
            return String(raw).trim();
        }
        if (canonical === 'year') {
            return normalizeYearValue(ctx.year);
        }
        const val = ctx[canonical];
        if (val === undefined || val === null) return '';
        return String(val).trim();
    };

    const resolveTokenExpression = (expr, ctx) => {
        const trimmed = String(expr || '').trim();
        if (!trimmed) return { value: '', resolvedNonEmpty: false, recognized: false };
        const pipeIdx = trimmed.indexOf('|');
        const keyPart = (pipeIdx >= 0 ? trimmed.slice(0, pipeIdx) : trimmed).trim();
        const fallbackPart = pipeIdx >= 0 ? trimmed.slice(pipeIdx + 1) : undefined;

        let transform = null;
        let rawKey = keyPart;
        const colonModMatch = rawKey.match(/^\$(upper|lower):(.+)$/i);
        if (colonModMatch) {
            transform = colonModMatch[1].toLowerCase();
            rawKey = colonModMatch[2].trim();
        } else {
            const prefixModMatch = rawKey.match(/^\$(upper|lower)(.+)$/i);
            if (prefixModMatch) {
                transform = prefixModMatch[1].toLowerCase();
                rawKey = prefixModMatch[2].trim();
            }
        }

        const canonical = VARIABLE_ALIASES[rawKey.toLowerCase()];
        if (!canonical) return { value: '', resolvedNonEmpty: false, recognized: false };

        let val = formatRawVariable(canonical, ctx);
        if (!val.length && fallbackPart !== undefined) val = fallbackPart;
        val = val.replace(ILLEGAL_SEGMENT_CHARS_RE, '_').trim();
        if (transform === 'upper') val = val.toUpperCase();
        else if (transform === 'lower') val = val.toLowerCase();

        return { value: val, resolvedNonEmpty: val.length > 0, recognized: true };
    };

    const renderSegmentRaw = (segmentTemplate, ctx) => {
        const withConditionals = segmentTemplate.replace(/\[([^\[\]]+)\]/g, (_match, inner) => {
            let tokenCount = 0;
            let nonEmptyCount = 0;
            const rendered = inner.replace(TOKEN_RE, (_m, braceExpr, pctExpr) => {
                tokenCount++;
                const res = resolveTokenExpression(braceExpr !== undefined ? braceExpr : pctExpr, ctx);
                if (res.resolvedNonEmpty) nonEmptyCount++;
                return res.value;
            });
            if (tokenCount > 0 && nonEmptyCount === 0) return '';
            return rendered;
        });

        return withConditionals.replace(TOKEN_RE, (_m, braceExpr, pctExpr) => {
            const res = resolveTokenExpression(braceExpr !== undefined ? braceExpr : pctExpr, ctx);
            return res.value;
        });
    };

    const extractContext = (songInfo, quality, inspection) => {
        const albumRaw = songInfo?.albumName || songInfo?.meta?.albumName ||
            (typeof songInfo?.album === 'string' ? songInfo.album : songInfo?.album?.name) || '';
        const extRaw = inspection?.extension || songInfo?.ext || '';
        const extClean = String(extRaw).replace(/^\./, '').toLowerCase();
        const idRaw = songInfo?.songmid || songInfo?.meta?.songmid || songInfo?.id || '';
        const sourceRaw = songInfo?.source || '';
        const platformName = getPlatformDisplayName(songInfo?.platform || sourceRaw);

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
            interval: songInfo?.interval || songInfo?.meta?.interval || '',
            track: songInfo?.track ?? songInfo?.trackNumber ?? songInfo?.meta?.track ?? songInfo?.meta?.trackNumber ?? inspection?.track,
            disc: songInfo?.disc ?? songInfo?.discNumber ?? songInfo?.meta?.disc ?? songInfo?.meta?.discNumber ?? inspection?.disc,
            year: songInfo?.year ?? songInfo?.date ?? songInfo?.publishTime ?? songInfo?.meta?.year ?? songInfo?.meta?.date ?? inspection?.year,
            genre: songInfo?.genre ?? songInfo?.meta?.genre ?? inspection?.genre,
            language: songInfo?.language ?? songInfo?.lang ?? songInfo?.meta?.language ?? '',
            company: songInfo?.company ?? songInfo?.label ?? songInfo?.meta?.company ?? '',
            bitrate: inspection?.bitrate ?? songInfo?.bitrate,
            sampleRate: inspection?.sampleRate ?? songInfo?.sampleRate,
            bitDepth: inspection?.bitDepth ?? songInfo?.bitDepth,
            ext: extClean,
        };
    };

    const renderPresetFileName = (pattern, ctx) => {
        const nameStr = sanitizePathSegment(ctx.name || 'Unknown') || 'Unknown';
        const singerStr = sanitizePathSegment(ctx.singer || 'Unknown') || 'Unknown';
        const qStr = sanitizePathSegment(ctx.quality || 'unknown') || 'unknown';
        const albumStr = sanitizePathSegment(ctx.albumName || 'Unknown Album') || 'Unknown Album';
        const sourceStr = sanitizePathSegment(ctx.source || 'unknown') || 'unknown';
        const idStr = sanitizePathSegment(ctx.id || ctx.songmid || 'unknown') || 'unknown';

        if (pattern === 'standard') return `${nameStr}_-_${singerStr}_-_${sourceStr}_-_${idStr}_-_${qStr}`;
        if (pattern === 'singer_name_quality_album') return `${singerStr} - ${nameStr} - ${qStr} - ${albumStr}`;
        if (pattern === 'singer_name') return `${singerStr} - ${nameStr}`;
        if (pattern === 'name_singer') return `${nameStr} - ${singerStr}`;
        return `${nameStr} - ${singerStr} - ${qStr} - ${albumStr}`;
    };

    const renderPresetBaseName = (pattern, songInfo, quality) => {
        const ctx = extractContext(songInfo, quality);
        return renderPresetFileName(pattern, ctx);
    };

    const renderFileNameTemplate = (template, ctx, fallbackBase = 'Unknown', maxBytes = MAX_SEGMENT_BYTES) => {
        const cleanTpl = normalizeCustomNamingTemplate(template) || DEFAULT_CUSTOM_TEMPLATE;
        const singleSegTpl = cleanTpl.replace(/[\\/]+/g, '_');
        const rendered = renderSegmentRaw(singleSegTpl, ctx);
        const safe = sanitizePathSegment(rendered, maxBytes);
        if (safe) return safe;
        return sanitizePathSegment(fallbackBase, maxBytes) || 'Unknown';
    };

    const renderSubDirTemplate = (template, ctx, maxDepth = MAX_SUBDIR_DEPTH, maxTotalBytes = MAX_RELATIVE_PATH_BYTES - 64) => {
        const normalized = normalizeDownloadDirTemplate(template);
        if (!normalized) return '';
        const rawSegments = normalized.split('/').filter(Boolean);
        const renderedSegments = [];
        let totalBytes = 0;

        for (const segTpl of rawSegments) {
            if (renderedSegments.length >= maxDepth) break;
            if (segTpl === '.' || segTpl === '..') continue;
            const rendered = renderSegmentRaw(segTpl, ctx);
            const safe = sanitizePathSegment(rendered, 96);
            if (!safe) continue;
            const segBytes = utf8ByteLength(safe) + (renderedSegments.length > 0 ? 1 : 0);
            if (totalBytes + segBytes > maxTotalBytes) break;
            renderedSegments.push(safe);
            totalBytes += segBytes;
        }
        return renderedSegments.join('/');
    };

    const validateNamingTemplate = (template) => {
        const warnings = [];
        if (typeof template !== 'string' || !template.trim()) {
            return { valid: false, error: '文件命名模板不能为空', warnings };
        }
        const trimmed = template.trim();
        if (trimmed.length > 300) {
            return { valid: false, error: '文件命名模板长度不能超过 300 字符', warnings };
        }
        if (/[\\/]/.test(trimmed)) {
            return { valid: false, error: '文件命名模板不能包含路径分隔符 / 或 \\，子目录请填写在“下载保存子目录模板”中', warnings };
        }
        if ((trimmed.match(/\{/g) || []).length !== (trimmed.match(/\}/g) || []).length) {
            return { valid: false, error: '模板中的花括号 { } 未成对闭合', warnings };
        }
        if ((trimmed.match(/\[/g) || []).length !== (trimmed.match(/\]/g) || []).length) {
            return { valid: false, error: '模板中的条件块方括号 [ ] 未成对闭合', warnings };
        }
        const literalOnly = trimmed.replace(TOKEN_RE, '');
        if (/[*?"<>|:\x00-\x1f]/.test(literalOnly)) {
            warnings.push('模板包含非法文件名字符（* ? " < > | :），渲染时将自动替换为 _');
        }
        let hasVariable = false;
        const unknownTokens = [];
        const probeCtx = { name: 'a', singer: 'b', albumName: 'c', source: 'tx', quality: 'flac', id: '1', songmid: '1' };
        for (const match of trimmed.matchAll(TOKEN_RE)) {
            const expr = match[1] !== undefined ? match[1] : match[2];
            const res = resolveTokenExpression(expr, probeCtx);
            if (!res.recognized) unknownTokens.push(match[0]);
            else hasVariable = true;
        }
        if (unknownTokens.length > 0) {
            return { valid: false, error: `未识别的变量占位符: ${unknownTokens.join('、')}`, warnings };
        }
        if (!hasVariable) {
            warnings.push('模板未包含任何动态变量，多首歌曲可能会因同名而自动追加 (ID) 后缀');
        }
        return { valid: true, warnings };
    };

    const validateDirTemplate = (template) => {
        const warnings = [];
        if (template === undefined || template === null || String(template).trim() === '') {
            return { valid: true, warnings };
        }
        const raw = String(template).trim();
        if (raw.length > 300) {
            return { valid: false, error: '保存路径模板长度不能超过 300 字符', warnings };
        }
        if (/^[a-zA-Z]:/.test(raw) || raw.startsWith('/') || raw.startsWith('\\')) {
            return { valid: false, error: '保存路径模板仅支持相对子目录（不能以 /、\\ 或盘符开头）', warnings };
        }
        const segments = raw.replace(/\\/g, '/').split('/').filter(Boolean);
        if (segments.some(seg => seg === '.' || seg === '..' || seg.includes('..'))) {
            return { valid: false, error: '保存路径模板不允许包含 . 或 .. 路径段', warnings };
        }
        if (segments.length > MAX_SUBDIR_DEPTH) {
            return { valid: false, error: `保存路径层级不能超过 ${MAX_SUBDIR_DEPTH} 级`, warnings };
        }
        if ((raw.match(/\{/g) || []).length !== (raw.match(/\}/g) || []).length) {
            return { valid: false, error: '目录模板中的花括号 { } 未成对闭合', warnings };
        }
        if ((raw.match(/\[/g) || []).length !== (raw.match(/\]/g) || []).length) {
            return { valid: false, error: '目录模板中的条件块方括号 [ ] 未成对闭合', warnings };
        }
        const unknownTokens = [];
        const probeCtx = { name: 'a', singer: 'b', albumName: 'c', source: 'tx', quality: 'flac', id: '1', songmid: '1' };
        for (const match of raw.matchAll(TOKEN_RE)) {
            const expr = match[1] !== undefined ? match[1] : match[2];
            const res = resolveTokenExpression(expr, probeCtx);
            if (!res.recognized) unknownTokens.push(match[0]);
        }
        if (unknownTokens.length > 0) {
            return { valid: false, error: `未识别的变量占位符: ${unknownTokens.join('、')}`, warnings };
        }
        return { valid: true, warnings };
    };

    const renderBaseNameBySettings = (songInfo, quality, cfg, inspection) => {
        const pattern = normalizeNamingPattern(cfg?.serverCacheNamingPattern || cfg?.namingPattern || 'simple');
        if (pattern === 'custom') {
            const ctx = extractContext(songInfo, quality, inspection);
            const fallback = `${ctx.name || 'Unknown'} - ${ctx.singer || 'Unknown'}`;
            const tpl = normalizeCustomNamingTemplate(cfg?.serverCacheCustomNamingTemplate || cfg?.customNamingTemplate || DEFAULT_CUSTOM_TEMPLATE);
            return renderFileNameTemplate(tpl, ctx, fallback);
        }
        return renderPresetBaseName(pattern, songInfo, quality);
    };

    const renderEffectiveFileName = (songInfo, quality, cfg = {}, inspection) => {
        return renderBaseNameBySettings(songInfo, quality, cfg, inspection);
    };

    const renderBrowserFileName = (songInfo, quality, cfg) => {
        const s = cfg || (typeof window !== 'undefined' && window.settings) || {};
        const base = renderBaseNameBySettings(songInfo, quality, s);
        const safe = sanitizePathSegment(base, MAX_SEGMENT_BYTES);
        if (safe) return safe;
        const fallback = sanitizePathSegment(`${songInfo?.singer || 'Unknown'} - ${songInfo?.name || 'Unknown'}`);
        return fallback || 'Unknown';
    };

    // =========================================================================
    // 可视化 Tag 令牌双向解析与序列化引擎（无需手写 {var|fallback} 语法）
    // =========================================================================

    const parseSingleVarExpr = (expr) => {
        const trimmed = String(expr || '').trim();
        const pipeIdx = trimmed.indexOf('|');
        const keyPart = (pipeIdx >= 0 ? trimmed.slice(0, pipeIdx) : trimmed).trim();
        const fallback = pipeIdx >= 0 ? trimmed.slice(pipeIdx + 1) : '';

        let transform = '';
        let rawKey = keyPart;
        const colonModMatch = rawKey.match(/^\$(upper|lower):(.+)$/i);
        if (colonModMatch) {
            transform = colonModMatch[1].toLowerCase();
            rawKey = colonModMatch[2].trim();
        } else {
            const prefixModMatch = rawKey.match(/^\$(upper|lower)(.+)$/i);
            if (prefixModMatch) {
                transform = prefixModMatch[1].toLowerCase();
                rawKey = prefixModMatch[2].trim();
            }
        }
        const canonical = VARIABLE_ALIASES[rawKey.toLowerCase()];
        return {
            key: canonical || rawKey,
            unknown: !canonical,
            fallback,
            transform,
        };
    };

    const parseSegmentIntoTokens = (segStr) => {
        const tokens = [];
        if (!segStr) return tokens;

        // 匹配条件块 [...] 或单变量 {var} / %var%
        const partRe = /\[([^\[\]]+)\]|\{([^{}]+)\}|%([^%\s/\\]+)%/g;
        let lastIndex = 0;
        let match;

        while ((match = partRe.exec(segStr)) !== null) {
            if (match.index > lastIndex) {
                const literal = segStr.slice(lastIndex, match.index);
                if (literal) tokens.push({ type: 'text', value: literal });
            }

            if (match[1] !== undefined) {
                // 条件块 [inner]：若内部刚好包含 1 个变量，拆解为可配置的条件变量 Tag
                const inner = match[1];
                const innerMatches = Array.from(inner.matchAll(TOKEN_RE));
                if (innerMatches.length === 1) {
                    const m = innerMatches[0];
                    const expr = m[1] !== undefined ? m[1] : m[2];
                    const parsed = parseSingleVarExpr(expr);
                    const prefix = inner.slice(0, m.index);
                    const suffix = inner.slice(m.index + m[0].length);
                    tokens.push({
                        type: 'var',
                        key: parsed.key,
                        unknown: parsed.unknown,
                        fallback: parsed.fallback,
                        transform: parsed.transform,
                        optional: true,
                        prefix,
                        suffix,
                    });
                } else {
                    // 复杂多变量条件块原样保留为 text 令牌避免破坏
                    tokens.push({ type: 'text', value: match[0] });
                }
            } else {
                const expr = match[2] !== undefined ? match[2] : match[3];
                const parsed = parseSingleVarExpr(expr);
                tokens.push({
                    type: 'var',
                    key: parsed.key,
                    unknown: parsed.unknown,
                    fallback: parsed.fallback,
                    transform: parsed.transform,
                    optional: false,
                    prefix: '',
                    suffix: '',
                });
            }
            lastIndex = partRe.lastIndex;
        }

        if (lastIndex < segStr.length) {
            const tail = segStr.slice(lastIndex);
            if (tail) tokens.push({ type: 'text', value: tail });
        }

        return tokens;
    };

    const parseTemplateToTokens = (templateStr, isDirMode = false) => {
        const raw = String(templateStr ?? '');
        if (!raw) return [];
        if (!isDirMode) {
            return parseSegmentIntoTokens(raw);
        }
        // 目录模式：按 / 切分为层级段，插入 sep 令牌
        const normalized = raw.replace(/\\/g, '/');
        const parts = normalized.split('/');
        const tokens = [];
        parts.forEach((seg, idx) => {
            if (idx > 0) tokens.push({ type: 'sep' });
            if (seg) tokens.push(...parseSegmentIntoTokens(seg));
        });
        return tokens;
    };

    const serializeVarToken = (token) => {
        const key = String(token.key || '').trim();
        if (!key) return '';
        let expr = key;
        if (token.transform === 'upper') expr = `$upper:${expr}`;
        else if (token.transform === 'lower') expr = `$lower:${expr}`;
        if (token.fallback !== undefined && token.fallback !== '') {
            expr = `${expr}|${String(token.fallback).replace(/[{}]/g, '')}`;
        }
        const core = `{${expr}}`;
        if (token.optional) {
            const safePrefix = String(token.prefix || '').replace(/[\[\]]/g, '');
            const safeSuffix = String(token.suffix || '').replace(/[\[\]]/g, '');
            return `[${safePrefix}${core}${safeSuffix}]`;
        }
        return core;
    };

    const serializeTokensToTemplate = (tokens, isDirMode = false) => {
        if (!Array.isArray(tokens) || tokens.length === 0) return '';
        return tokens.map((tok) => {
            if (!tok) return '';
            if (tok.type === 'sep') return isDirMode ? '/' : '';
            if (tok.type === 'text') return String(tok.value ?? '');
            if (tok.type === 'var') return serializeVarToken(tok);
            return '';
        }).join('');
    };

    const suggestPresetName = (templateStr, isDirMode = false) => {
        const tokens = parseTemplateToTokens(templateStr, isDirMode);
        if (!tokens.length) return isDirMode ? '不分子目录' : '自定义命名';
        const parts = [];
        tokens.forEach((tok) => {
            if (tok.type === 'sep') parts.push('/');
            else if (tok.type === 'var') {
                const def = getVariableDef(tok.key);
                parts.push(def ? def.label : tok.key);
            } else if (tok.type === 'text') {
                const t = tok.value.trim();
                if (t && t.length <= 4 && !parts[parts.length - 1]?.endsWith(t)) {
                    parts.push(t === '-' ? '-' : t);
                }
            }
        });
        return parts.join('').replace(/\/+/g, '/').slice(0, 24) || (isDirMode ? '自定义目录' : '自定义命名');
    };

    // =========================================================================
    // 多平台真实预览示例（覆盖 QQ / 网易云 / 酷狗 / 酷我 常见字段差异）
    // =========================================================================

    const PREVIEW_SAMPLES = [
        {
            key: 'standard',
            label: 'QQ音乐 · 标准专辑',
            platformBadge: 'tx',
            song: {
                name: '七里香',
                singer: '周杰伦',
                albumName: '七里香',
                albumArtist: '周杰伦',
                albumId: '003DFQB8300001',
                source: 'tx',
                platform: 'QQ音乐',
                sourceName: 'QQ音乐',
                quality: 'flac',
                id: 'tx_004Z8Ihr0JIu5s',
                songmid: '004Z8Ihr0JIu5s',
                interval: '04:59',
                track: 2,
                disc: 1,
                year: '2004',
                genre: 'Pop',
                language: '国语',
                company: '杰威尔音乐有限公司',
                bitrate: 980,
                sampleRate: 44100,
                bitDepth: 16,
                ext: 'flac',
            },
            ext: 'flac',
        },
        {
            key: 'special',
            label: '网易云 · 特殊字符',
            platformBadge: 'wy',
            song: {
                name: 'Back In Black: Live?',
                singer: 'AC/DC',
                albumName: 'Back In Black (Deluxe)',
                albumArtist: 'AC/DC',
                albumId: '188749',
                source: 'wy',
                platform: '网易云音乐',
                sourceName: '网易云音乐',
                quality: '320k',
                id: 'wy_1868553',
                songmid: '1868553',
                interval: '04:15',
                track: 6,
                disc: 1,
                year: '1980',
                genre: 'Rock',
                bitrate: 320,
                sampleRate: 44100,
                bitDepth: '',
                ext: 'mp3',
            },
            ext: 'mp3',
        },
        {
            key: 'empty',
            label: '酷狗 · 无专辑单曲',
            platformBadge: 'kg',
            song: {
                name: '起风了',
                singer: '买辣椒也用券',
                albumName: '',
                albumArtist: '',
                albumId: '',
                source: 'kg',
                platform: '酷狗音乐',
                sourceName: '酷狗音乐',
                quality: 'flac24bit',
                id: 'kg_998120',
                songmid: '998120',
                interval: '05:25',
                track: '',
                disc: '',
                year: '',
                genre: '',
                bitrate: 1720,
                sampleRate: 96000,
                bitDepth: 24,
                ext: 'flac',
            },
            ext: 'flac',
        },
        {
            key: 'kw_partial',
            label: '酷我 · 缺年份音轨',
            platformBadge: 'kw',
            song: {
                name: '晴天',
                singer: '周杰伦',
                albumName: '叶惠美',
                albumArtist: '',
                albumId: '11234',
                source: 'kw',
                platform: '酷我音乐',
                sourceName: '酷我音乐',
                quality: 'flac',
                id: 'kw_228908',
                songmid: '228908',
                interval: '04:29',
                track: '',
                disc: '',
                year: '',
                genre: '',
                bitrate: 960,
                sampleRate: 44100,
                bitDepth: 16,
                ext: 'flac',
            },
            ext: 'flac',
        },
    ];

    const PREVIEW_SAMPLE_MAP = {};
    PREVIEW_SAMPLES.forEach((s) => {
        PREVIEW_SAMPLE_MAP[s.key] = s;
    });
    // 兼容旧 key 'minimal'
    PREVIEW_SAMPLE_MAP.minimal = PREVIEW_SAMPLE_MAP.empty;

    root.LxNamingTemplate = {
        CACHE_NAMING_PATTERNS,
        DEFAULT_CUSTOM_TEMPLATE,
        DEFAULT_CUSTOM_NAMING_TEMPLATE,
        VALID_PATTERNS,
        MAX_SUBDIR_DEPTH,
        MAX_SEGMENT_BYTES,
        MAX_RELATIVE_PATH_BYTES,
        SOURCE_PLATFORM_NAMES,
        getPlatformDisplayName,
        VARIABLE_CATALOG,
        VARIABLE_MAP,
        PLATFORM_LIST,
        PLATFORM_NATIVE_FIELDS,
        getFieldPlatformStatus,
        getVariableDef,
        PREVIEW_SAMPLES,
        PREVIEW_SAMPLE_MAP,
        normalizeNamingPattern,
        normalizeCustomNamingTemplate,
        normalizeDownloadDirTemplate,
        sanitizePathSegment,
        extractContext,
        extractTemplateContext: extractContext,
        renderPresetFileName,
        renderPresetBaseName,
        renderFileNameTemplate,
        renderSubDirTemplate,
        renderBaseNameBySettings,
        renderEffectiveFileName,
        renderBrowserFileName,
        validateNamingTemplate,
        validateDirTemplate,
        parseTemplateToTokens,
        serializeTokensToTemplate,
        serializeVarToken,
        suggestPresetName,
    };
})(typeof window !== 'undefined' ? window : globalThis);
