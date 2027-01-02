/**
 * 每日推荐池的纯函数工具（不依赖 musicSdk / 网络，便于单测）。
 */

// 推荐池构建参数。
// 之前取 8 张专辑且不限单专辑曲目数：遇到一张 70+ 首的古典/合辑（元旦期间的
// "A Classical New Year" 就贡献了 73/100 首），整个推荐池会被一张合辑淹没。
// 现在：多取专辑摊薄 + 单专辑限额 + 超大合辑只取极少量。
export const ALBUM_POOL = 20          // 每天从推荐专辑里取前 N 张，汇聚其歌曲
export const ALBUM_FETCH = 60         // 专辑列表请求量（多于 ALBUM_POOL，留出筛选余地）
export const PER_ALBUM_CAP = 3        // 普通专辑最多贡献的曲目数
export const BIG_ALBUM_TRACKS = 25    // 曲目数 >= 25 视为合辑 / 大合集
export const BIG_ALBUM_CAP = 1        // 合辑最多贡献的曲目数

/** 本地自然日 key（按服务器本地时区 0 点换批；不要用 toISOString，那是 UTC，会变成 08:00 换批） */
export const localDateKey = (d: Date = new Date()): string => {
    const y = d.getFullYear()
    const m = String(d.getMonth() + 1).padStart(2, '0')
    const day = String(d.getDate()).padStart(2, '0')
    return `${y}-${m}-${day}`
}

/** 按 key 做种子的稳定洗牌：同一 key 结果一致，换 key 自然变化 */
export const seededShuffle = <T>(items: T[], seedKey: string): T[] => {
    let seed = 0
    for (const ch of seedKey) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0
    const rand = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0
        return seed / 0xffffffff
    }
    const all = items.slice()
    for (let i = all.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1))
        ;[all[i], all[j]] = [all[j], all[i]]
    }
    return all
}

/** 伴奏/纯音乐/卡拉OK 版本：推荐池不收录（用户听歌不是听伴奏） */
const ACCOMPANIMENT_RE = /(伴奏|纯音乐|钢琴版|演奏版|instrumental|karaoke|off\s*vocal)/i
export const isAccompaniment = (name: string): boolean => ACCOMPANIMENT_RE.test(String(name || ''))

/** 去掉歌名末尾的括号后缀（(Live)/(伴奏)/(Instrumental) 等），用于跨版本去重 */
export const stripTitleSuffix = (name: string): string =>
    String(name || '')
        .replace(/\s*[（(\[【][^（()）\[\]【】]*[)）\]】]\s*$/, '')
        .trim()

/**
 * 从一张专辑的曲目列表里挑选进入推荐池的曲目：
 * 普通专辑最多 PER_ALBUM_CAP 首；曲目数 >= BIG_ALBUM_TRACKS 的合辑/大合集只取 BIG_ALBUM_CAP 首。
 * 伴奏/纯音乐版本直接剔除；挑选用日期种子，当天稳定。
 */
export const pickAlbumTracks = (list: any[], dateKey: string, mid: string): any[] => {
    if (!Array.isArray(list) || list.length === 0) return []
    const usable = list.filter(s => s && !isAccompaniment(s.name))
    if (!usable.length) return []
    const cap = usable.length >= BIG_ALBUM_TRACKS ? BIG_ALBUM_CAP : PER_ALBUM_CAP
    return seededShuffle(usable, `${dateKey}:${mid}`).slice(0, cap)
}
