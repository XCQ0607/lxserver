import { formatPlayTime } from '@/modules/utils/index.js'
import type { DiscoverSong } from '../types'
import { DEFAULT_USER_AGENT, httpFetchAny, safeCoverUrl } from './shared'

export async function fetchBilibiliMusicRank(page = 1, limit = 18): Promise<DiscoverSong[]> {
  const safePage = Math.max(Number(page) || 1, 1)
  const safeLimit = Math.min(Math.max(Number(limit) || 18, 1), 50)
  const { statusCode, body } = await httpFetchAny('https://api.bilibili.com/x/web-interface/ranking/v2?rid=3&type=all', {
    method: 'GET',
    timeout: 6000,
    headers: {
      Referer: 'https://www.bilibili.com/',
      'User-Agent': DEFAULT_USER_AGENT,
    },
  }).promise
  if (statusCode !== 200 || body?.code !== 0) return []
  const start = (safePage - 1) * safeLimit
  return (body.data?.list || []).slice(start, start + safeLimit).map((v: any) => ({
    id: `bili_${v.bvid || v.aid}`,
    name: String(v.title || '').replace(/【.*?】/g, '').trim() || String(v.title || ''),
    singer: String(v.owner?.name || 'B站音乐人'),
    albumName: String(v.tname || 'B站音乐区'),
    interval: v.duration ? formatPlayTime(Number(v.duration)) : '',
    img: safeCoverUrl(v.pic),
    source: 'bili',
    needsConvert: false,
    _discoverSource: 'bili',
    bvid: v.bvid,
    url: v.bvid ? `https://www.bilibili.com/video/${v.bvid}` : (v.aid ? `https://www.bilibili.com/video/av${v.aid}` : ''),
  })).filter((s: DiscoverSong) => s.id && s.name)
}
