import { formatPlayTime } from '@/modules/utils/index.js'
import type { DiscoverArtist, DiscoverMv, DiscoverPlaylist, DiscoverSong, DiscoverToplist } from '../types'
import { normalizePlayableSong } from '../songConverter'
import { fillToplistPreviewTracks, httpFetchAny, KW_HEADERS, safeCoverUrl } from './shared'

export async function fetchKwRecommendPlaylists(page = 1): Promise<DiscoverPlaylist[]> {
  const pn = Math.max(Number(page) || 1, 1)
  const { statusCode, body } = await httpFetchAny(
    `http://wapi.kuwo.cn/api/pc/classify/playlist/getRcmPlayList?loginUid=0&loginSid=0&appUid=76039576&pn=${pn}&rn=12&order=hot`,
    { method: 'GET', timeout: 6000, read_timeout: 6000 }
  ).promise
  if (statusCode !== 200 || !body?.data?.data) return []
  return body.data.data.map((p: any) => ({
    id: String(p.id || ''),
    name: String(p.name || ''),
    author: String(p.uname || '酷我精选'),
    img: String(p.img || ''),
    playCount: p.listencnt,
    total: Number(p.total || 0) || undefined,
    source: 'kw' as const,
  })).filter((p: DiscoverPlaylist) => p.id && p.name)
}

export async function fetchKwNewSongs(page = 1): Promise<DiscoverSong[]> {
  const pn = Math.max(Number(page) || 1, 1)
  const { statusCode, body } = await httpFetchAny(
    `http://wapi.kuwo.cn/api/www/bang/bang/musicList?bangId=93&pn=${pn}&rn=20`,
    { method: 'GET', timeout: 6000, headers: KW_HEADERS }
  ).promise
  if (statusCode !== 200 || body?.code !== 200) return []
  return (body.data?.musicList || []).map((m: any) => normalizePlayableSong({
    id: String(m.rid || ''),
    songId: String(m.rid || ''),
    name: String(m.name || ''),
    singer: String(m.artist || ''),
    albumName: String(m.album || ''),
    interval: m.duration ? formatPlayTime(Number(m.duration)) : '',
    img: safeCoverUrl(m.pic || m.albumpic),
    source: 'kw',
  }, 'kw')).filter((s: DiscoverSong | null): s is DiscoverSong => s !== null)
}

export async function fetchKwArtists(category = 0, page = 1): Promise<DiscoverArtist[]> {
  const pn = Math.max(Number(page) || 1, 1)
  const { statusCode, body } = await httpFetchAny(
    `http://wapi.kuwo.cn/api/www/artist/artistInfo?category=${Number(category) || 0}&pn=${pn}&rn=18`,
    { method: 'GET', timeout: 6000, headers: KW_HEADERS }
  ).promise
  if (statusCode !== 200 || body?.code !== 200) return []
  return (body.data?.artistList || []).map((a: any) => ({
    id: String(a.id || ''),
    name: String(a.name || ''),
    img: safeCoverUrl(a.pic300 || a.pic),
    albumSize: Number(a.albumNum || 0) || undefined,
    musicSize: Number(a.musicNum || 0) || undefined,
    source: 'kw' as const,
  })).filter((a: DiscoverArtist) => a.id && a.name)
}

export async function fetchKwArtistSongs(artistId: string): Promise<DiscoverSong[]> {
  const { statusCode, body } = await httpFetchAny(
    `http://wapi.kuwo.cn/api/www/artist/artistMusic?artistid=${encodeURIComponent(artistId)}&pn=1&rn=30`,
    { method: 'GET', timeout: 6000, headers: KW_HEADERS }
  ).promise
  if (statusCode !== 200 || body?.code !== 200) return []
  return (body.data?.list || []).map((m: any) => normalizePlayableSong({
    id: String(m.rid || ''),
    songId: String(m.rid || ''),
    name: String(m.name || ''),
    singer: String(m.artist || ''),
    albumName: String(m.album || ''),
    interval: m.duration ? formatPlayTime(Number(m.duration)) : '',
    img: safeCoverUrl(m.pic || m.albumpic),
    source: 'kw',
  }, 'kw')).filter((s: DiscoverSong | null): s is DiscoverSong => s !== null)
}

export async function fetchKwMvs(page = 1): Promise<DiscoverMv[]> {
  const pn = Math.max(Number(page) || 1, 1)
  const { statusCode, body } = await httpFetchAny(
    `http://wapi.kuwo.cn/api/www/music/mvList?pid=236682871&pn=${pn}&rn=12`,
    { method: 'GET', timeout: 6000, headers: KW_HEADERS }
  ).promise
  if (statusCode !== 200 || body?.code !== 200) return []
  return (body.data?.mvlist || []).map((m: any) => ({
    id: String(m.id || ''),
    name: String(m.name || ''),
    artist: String(m.artist || ''),
    img: safeCoverUrl(m.pic),
    playCount: Number(m.mvPlayCnt || 0) || undefined,
    duration: Number(m.duration || 0) || undefined,
    source: 'kw' as const,
  })).filter((m: DiscoverMv) => m.id && m.name)
}

export async function fetchKwMvDetail(mvId: string): Promise<{ id: string; url: string } | null> {
  const { statusCode, body } = await httpFetchAny(
    `http://wapi.kuwo.cn/api/v1/www/music/playUrl?mid=${encodeURIComponent(mvId)}&type=mv&httpsStatus=1`,
    { method: 'GET', timeout: 6000, headers: KW_HEADERS }
  ).promise
  if (statusCode !== 200 || body?.code !== 200 || !body?.data?.url) return null
  return { id: String(mvId), url: safeCoverUrl(body.data.url) }
}

export async function fetchKwToplistPreviewById(id: string): Promise<Array<{ name: string; singer: string }>> {
  const cleanId = String(id || '').trim()
  if (!cleanId) return []
  const { statusCode, body } = await httpFetchAny(
    `http://wapi.kuwo.cn/api/www/bang/bang/musicList?bangId=${encodeURIComponent(cleanId)}&pn=1&rn=3`,
    { method: 'GET', timeout: 3500, read_timeout: 3500, headers: KW_HEADERS }
  ).promise
  if (statusCode !== 200 || body?.code !== 200) return []
  return (body.data?.musicList || [])
    .slice(0, 3)
    .map((m: any) => ({
      name: String(m?.name || '').trim(),
      singer: String(m?.artist || '').trim(),
    }))
    .filter((tr: { name: string; singer: string }) => tr.name)
}

export async function fetchKwToplists(): Promise<DiscoverToplist[]> {
  const { statusCode, body } = await httpFetchAny(
    'http://qukudata.kuwo.cn/q.k?op=query&cont=tree&node=2&pn=0&rn=1000&fmt=json&level=2',
    { method: 'GET', timeout: 6000, headers: KW_HEADERS }
  ).promise
  if (statusCode !== 200 || !Array.isArray(body?.child)) return []
  const out: DiscoverToplist[] = []
  const seen = new Set<string>()
  for (const board of body.child) {
    if (board?.source != '1' || !board?.sourceid || !board?.name) continue
    const id = String(board.sourceid)
    if (seen.has(id)) continue
    seen.add(id)
    out.push({
      id,
      name: String(board.name),
      img: safeCoverUrl(board.pic || board.pic2 || ''),
      updateFrequency: String(board.info || ''),
      tracks: [],
      source: 'kw',
    })
  }
  return fillToplistPreviewTracks(out, (b) => fetchKwToplistPreviewById(b.id), { concurrency: 6, maxCount: 12 })
}
