import musicSdkRaw from '@/modules/utils/musicSdk/index.js'
import { fetchRecommendedAlbums } from './recommendAlbums'
import { ALBUM_FETCH, ALBUM_POOL, localDateKey, pickAlbumTracks, seededShuffle } from './recommendPool'

const musicSdk = musicSdkRaw as any

// 每日推荐歌曲缓存：按「自然日」刷新一次，当天内稳定（同一天多次请求共享结果），
// 次日自动换一批。QQ 抓取失败时回退到上次成功结果（即便已跨天），避免每日推荐空白。
const recommendSongsCache = new Map<string, { date: string, songs: any[] }>()

/**
 * 获取每日推荐歌曲（歌曲级，区别于 recommendAlbums 的专辑级）。
 * 实现思路：复用已验证的推荐专辑接口(fetchRecommendedAlbums)拿到一批推荐专辑，
 * 再逐张调用 tx 平台的 getAlbumSongs 取出专辑内歌曲（单专辑限额），去重、按日期做种子洗牌后返回。
 * 全部走公开接口，无需登录。个性化编排（结合播放历史/收藏）在 SubsonicHandler 中完成。
 * @param size 返回数量，默认 20，最大 100
 */
export const fetchRecommendedSongs = async (size = 20): Promise<any[]> => {
    const safeSize = Math.min(Math.max(parseInt(String(size)) || 20, 1), 100)
    const dateKey = localDateKey()

    const cached = recommendSongsCache.get('daily')
    if (cached && cached.date === dateKey && cached.songs.length > 0) {
        return cached.songs.slice(0, safeSize)
    }

    try {
        const albums = await fetchRecommendedAlbums('random', ALBUM_FETCH)
        const mids = albums
            .map((a: any) => String(a.id || '').replace('alb_tx_', ''))
            .filter(Boolean)
            .slice(0, ALBUM_POOL)

        const songMap = new Map<string, any>()
        await Promise.all(mids.map(async (mid: string) => {
            try {
                const sdk = musicSdk?.tx?.extendDetail
                if (!sdk?.getAlbumSongs) return
                const data = await sdk.getAlbumSongs(mid)
                const list: any[] = (data as any)?.list || []
                // 单专辑限额：避免一张 70+ 首的合辑占满整个推荐池（见 recommendPool.ts）
                const picked = pickAlbumTracks(list, dateKey, mid)
                for (const s of picked) {
                    const songmid = s.songmid || s.mid
                    if (!songmid) continue
                    const id = `tx_${songmid}`
                    if (songMap.has(id)) continue
                    // filterMusicInfoItem 已是标准 LX.Music.MusicInfo，仅补齐 id(供 Subsonic 客户端定位/播放)
                    songMap.set(id, { ...s, id, source: 'tx' })
                }
            } catch (e) {
                console.error(`[歌曲推荐] 专辑 ${mid} 取歌失败:`, e)
            }
        }))

        let all = Array.from(songMap.values())

        // 按日期做种子的稳定洗牌：同一天结果一致，跨天自然变化
        all = seededShuffle(all, dateKey)

        recommendSongsCache.set('daily', { date: dateKey, songs: all })
        return all.slice(0, safeSize)
    } catch (e) {
        console.error('[歌曲推荐] 获取每日推荐歌曲出错:', e)
        // 抓取失败：回退到过期缓存（哪怕已跨天），避免每日推荐直接空白
        if (cached && cached.songs.length > 0) return cached.songs.slice(0, safeSize)
        return []
    }
}
