import { formatPlayTime } from '@/modules/utils/index.js'
import type { DiscoverAlbum, DiscoverArtist, DiscoverBanner, DiscoverMv, DiscoverPlaylist, DiscoverPodcast, DiscoverSong, DiscoverTag, DiscoverToplist } from '../types'
import { normalizePlayableSong } from '../songConverter'
import { httpFetchAny, safeCoverUrl, WY_HEADERS } from './shared'

export function normalizeWyTrack(raw: any): DiscoverSong | null {
  const song = raw?.song || raw
  if (!song?.id || !song?.name) return null
  const artists = Array.isArray(song.artists) ? song.artists : (Array.isArray(song.ar) ? song.ar : [])
  const singer = artists.map((a: any) => a?.name).filter(Boolean).join('、')
  const album = song.album || song.al || {}
  const durationSec = Math.floor(Number(song.duration ?? song.dt ?? 0) / 1000)
  return normalizePlayableSong({
    id: String(song.id),
    songmid: String(song.id),
    mvId: song.mv ? String(song.mv) : undefined,
    hasMv: Boolean(song.mv),
    name: String(song.name),
    singer,
    albumName: String(album.name || ''),
    albumId: album.id,
    interval: durationSec > 0 ? formatPlayTime(durationSec) : '',
    img: raw?.picUrl || album.picUrl || '',
    source: 'wy',
  }, 'wy')
}

export async function fetchWyNewSongs(): Promise<DiscoverSong[]> {
  const { statusCode, body } = await httpFetchAny('https://music.163.com/api/personalized/newsong?limit=20', {
    method: 'GET',
    timeout: 6000,
    read_timeout: 6000,
    headers: WY_HEADERS,
  }).promise
  if (statusCode !== 200 || body?.code !== 200) return []
  return (body.result || []).map(normalizeWyTrack).filter((s: DiscoverSong | null): s is DiscoverSong => s !== null)
}

export async function fetchWyTopSongs(type = 0, limit = 25): Promise<DiscoverSong[]> {
  const { statusCode, body } = await httpFetchAny(`https://music.163.com/api/v1/discovery/new/songs?areaId=${type}`, {
    method: 'GET',
    timeout: 6000,
    read_timeout: 6000,
    headers: WY_HEADERS,
  }).promise
  if (statusCode !== 200 || body?.code !== 200) return []
  return (body.data || []).slice(0, limit).map(normalizeWyTrack).filter((s: DiscoverSong | null): s is DiscoverSong => s !== null)
}

export async function fetchWyRecommendPlaylists(cat = '全部', offset = 0): Promise<DiscoverPlaylist[]> {
  const encodedCat = encodeURIComponent(cat || '全部')
  const [r1, r2] = await Promise.all([
    (cat === '全部' && offset === 0)
      ? httpFetchAny('https://music.163.com/api/personalized/playlist?limit=12', { method: 'GET', timeout: 6000, headers: WY_HEADERS }).promise.catch(() => null)
      : Promise.resolve(null),
    httpFetchAny(`https://music.163.com/api/playlist/highquality/list?cat=${encodedCat}&limit=12&offset=${Math.max(0, offset)}`, { method: 'GET', timeout: 6000, headers: WY_HEADERS }).promise.catch(() => null),
  ])
  const out: DiscoverPlaylist[] = []
  const seen = new Set<string>()
  for (const p of r1?.body?.result || []) {
    const id = String(p.id || '')
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push({ id, name: String(p.name || ''), author: '网易云推荐', img: p.picUrl, playCount: p.playCount, total: p.trackCount, source: 'wy' })
  }
  for (const p of r2?.body?.playlists || []) {
    const id = String(p.id || '')
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push({ id, name: String(p.name || ''), author: p.creator?.nickname || '网易云精品', img: p.coverImgUrl, playCount: p.playCount, total: p.trackCount, source: 'wy', tag: p.tag })
  }
  return out
}

export async function fetchWyPrivateContent(): Promise<Array<{ id: string; name: string; img: string; copywriter?: string; type?: number; url?: string; source: 'wy' }>> {
  const { statusCode, body } = await httpFetchAny('https://music.163.com/api/personalized/privatecontent', {
    method: 'GET',
    timeout: 6000,
    headers: WY_HEADERS,
  }).promise
  if (statusCode !== 200 || body?.code !== 200) return []
  return (body.result || []).slice(0, 8).map((item: any) => ({
    id: String(item.id || ''),
    name: String(item.name || ''),
    img: safeCoverUrl(item.sPicUrl || item.picUrl),
    copywriter: String(item.copywriter || ''),
    type: Number(item.type || 0),
    ...(item.url ? { url: String(item.url) } : {}),
    source: 'wy' as const,
  })).filter((x: any) => x.id && x.name)
}

export async function fetchWyNewAlbums(area = 'ALL', offset = 0): Promise<DiscoverAlbum[]> {
  const safeArea = ['ALL', 'ZH', 'EA', 'KR', 'JP'].includes(area) ? area : 'ALL'
  const safeOffset = Math.max(Number(offset) || 0, 0)
  const { statusCode, body } = await httpFetchAny(`https://music.163.com/api/album/new?area=${safeArea}&limit=12&offset=${safeOffset}`, {
    method: 'GET',
    timeout: 6000,
    read_timeout: 6000,
    headers: WY_HEADERS,
  }).promise
  if (statusCode !== 200 || body?.code !== 200) return []
  return (body.albums || []).map((a: any) => ({
    id: String(a.id || ''),
    name: String(a.name || ''),
    singer: Array.isArray(a.artists) ? a.artists.map((ar: any) => ar?.name).filter(Boolean).join('、') : (a.artist?.name || ''),
    img: String(a.picUrl || ''),
    releaseTime: a.publishTime ? new Date(a.publishTime).toISOString().slice(0, 10) : undefined,
    source: 'wy' as const,
  })).filter((a: DiscoverAlbum) => a.id && a.name)
}

export async function fetchWyAlbumSongs(id: string): Promise<DiscoverSong[]> {
  const { statusCode, body } = await httpFetchAny(`https://music.163.com/api/v1/album/${encodeURIComponent(id)}`, {
    method: 'GET',
    timeout: 6000,
    read_timeout: 6000,
    headers: WY_HEADERS,
  }).promise
  if (statusCode !== 200 || body?.code !== 200) return []
  return (body.songs || []).map(normalizeWyTrack).filter((s: DiscoverSong | null): s is DiscoverSong => s !== null)
}

export async function fetchWyBanners(): Promise<DiscoverBanner[]> {
  const { statusCode, body } = await httpFetchAny('https://music.163.com/api/v2/banner/get?clientType=pc', {
    method: 'GET',
    timeout: 6000,
    headers: WY_HEADERS,
  }).promise
  if (statusCode !== 200 || body?.code !== 200) return []
  const out: DiscoverBanner[] = []
  const missingSongIds: string[] = []
  for (const b of body.banners || []) {
    if (!b?.imageUrl) continue
    const tType = Number(b.targetType)
    const targetType: DiscoverBanner['targetType'] = tType === 10 ? 'album' : (tType === 1 ? 'song' : (tType === 1000 ? 'playlist' : 'url'))
    const targetId = String(b.targetId || '')
    const song = b.song ? normalizeWyTrack(b.song) : null
    if (targetType === 'song' && targetId && !song) {
      missingSongIds.push(targetId)
    }
    out.push({
      id: `wy_banner_${targetId || out.length}`,
      title: String(song?.name || b.song?.name || b.typeTitle || '网易云精选'),
      subtitle: song?.singer || b.song?.ar?.map((a: any) => a.name).join('、') || (b.typeTitle ? `网易云 · ${b.typeTitle}` : '网易云音乐封面推荐'),
      tag: String(b.typeTitle || '推荐'),
      img: safeCoverUrl(b.imageUrl),
      source: 'wy',
      targetType,
      targetId,
      url: b.url || undefined,
      ...(song ? { song } : {}),
    })
  }

  if (missingSongIds.length) {
    try {
      const idsParam = encodeURIComponent(JSON.stringify(missingSongIds.map((id) => Number(id) || id)))
      const { statusCode: dStatus, body: dBody } = await httpFetchAny(`https://music.163.com/api/song/detail/?ids=${idsParam}`, {
        method: 'GET',
        timeout: 5000,
        headers: WY_HEADERS,
      }).promise
      if (dStatus === 200 && Array.isArray(dBody?.songs)) {
        const songMap = new Map<string, DiscoverSong>()
        for (const raw of dBody.songs) {
          const normalized = normalizeWyTrack(raw)
          if (normalized) songMap.set(String(raw.id), normalized)
        }
        for (const item of out) {
          if (item.targetType === 'song' && !item.song) {
            const matched = songMap.get(item.targetId)
            if (matched) {
              item.song = matched
              item.title = matched.name
              item.subtitle = matched.singer || item.subtitle
            }
          }
        }
      }
    } catch {
      // 补全失败不影响基础海报展示
    }
  }

  return out
}

export async function fetchWyHqTags(): Promise<DiscoverTag[]> {
  const { statusCode, body } = await httpFetchAny('https://music.163.com/api/playlist/highquality/tags', {
    method: 'GET',
    timeout: 6000,
    headers: WY_HEADERS,
  }).promise
  if (statusCode !== 200 || body?.code !== 200) return []
  return (body.tags || []).slice(0, 18).map((t: any) => ({
    id: t.id,
    name: String(t.name || ''),
    category: t.category,
  })).filter((t: DiscoverTag) => t.name)
}

function mapWyDjRadio(d: any): DiscoverPodcast {
  return {
    id: String(d.id || ''),
    name: String(d.name || ''),
    author: String(d.dj?.nickname || '网易云播客'),
    desc: String(d.rcmdtext || d.desc || ''),
    img: safeCoverUrl(d.picUrl),
    playCount: Number(d.playCount || d.subCount || 0) || undefined,
    source: 'wy' as const,
  }
}

export async function fetchWyDjPrograms(): Promise<DiscoverPodcast[]> {
  const { statusCode, body } = await httpFetchAny('https://music.163.com/api/personalized/djprogram', {
    method: 'GET',
    timeout: 6000,
    headers: WY_HEADERS,
  }).promise
  if (statusCode !== 200 || body?.code !== 200) return []
  return (body.result || []).slice(0, 12).map((d: any) => ({
    id: String(d.id || ''),
    name: String(d.name || ''),
    author: String(d.program?.dj?.nickname || d.copywriter || '网易云播客'),
    desc: String(d.copywriter || d.program?.description || ''),
    img: safeCoverUrl(d.picUrl),
    playCount: d.program?.listenerCount || undefined,
    source: 'wy' as const,
  })).filter((d: DiscoverPodcast) => d.id && d.name)
}

export async function fetchWyDjToplist(type: 'hot' | 'new' = 'hot', limit = 12, offset = 0): Promise<DiscoverPodcast[]> {
  const safeType = type === 'new' ? 'new' : 'hot'
  const safeLimit = Math.min(Math.max(Number(limit) || 12, 1), 50)
  const safeOffset = Math.max(Number(offset) || 0, 0)
  const { statusCode, body } = await httpFetchAny(
    `https://music.163.com/api/dj/toplist?type=${safeType}&limit=${safeLimit}&offset=${safeOffset}`,
    { method: 'GET', timeout: 6000, headers: WY_HEADERS }
  ).promise
  if (statusCode !== 200 || body?.code !== 200) return []
  return (body.toplist || []).map(mapWyDjRadio).filter((d: DiscoverPodcast) => d.id && d.name)
}

export async function fetchWyDjCatelist(): Promise<DiscoverTag[]> {
  const { statusCode, body } = await httpFetchAny('https://music.163.com/api/dj/catelist', {
    method: 'GET',
    timeout: 6000,
    headers: WY_HEADERS,
  }).promise
  if (statusCode !== 200 || body?.code !== 200) return []
  return (body.categories || []).map((c: any) => ({
    id: c.id,
    name: String(c.name || ''),
  })).filter((c: DiscoverTag) => c.id && c.name)
}

export async function fetchWyDjByCategory(cateId: string | number, limit = 12, offset = 0): Promise<DiscoverPodcast[]> {
  const cid = String(cateId || '').trim()
  if (!cid) return []
  const safeLimit = Math.min(Math.max(Number(limit) || 12, 1), 50)
  const safeOffset = Math.max(Number(offset) || 0, 0)
  const { statusCode, body } = await httpFetchAny(
    `https://music.163.com/api/dj/radio/hot?cateId=${encodeURIComponent(cid)}&limit=${safeLimit}&offset=${safeOffset}`,
    { method: 'GET', timeout: 6000, headers: WY_HEADERS }
  ).promise
  if (statusCode === 200 && body?.code === 200 && Array.isArray(body.djRadios) && body.djRadios.length) {
    return body.djRadios.map(mapWyDjRadio).filter((d: DiscoverPodcast) => d.id && d.name)
  }
  if (safeOffset === 0) {
    const fallback = await httpFetchAny(
      `https://music.163.com/api/dj/recommend/type?type=${encodeURIComponent(cid)}`,
      { method: 'GET', timeout: 6000, headers: WY_HEADERS }
    ).promise
    if (fallback.statusCode === 200 && fallback.body?.code === 200 && Array.isArray(fallback.body.djRadios)) {
      return fallback.body.djRadios.slice(0, safeLimit).map(mapWyDjRadio).filter((d: DiscoverPodcast) => d.id && d.name)
    }
  }
  return []
}

export async function fetchWyArtists(type = -1, area = 7, offset = 0, initial = -1): Promise<DiscoverArtist[]> {
  const initVal = Number(initial)
  const initialParam = Number.isFinite(initVal) && initVal !== -1 ? `&initial=${initVal}` : ''
  const { statusCode, body } = await httpFetchAny(
    `https://music.163.com/api/v1/artist/list?type=${Number(type)}&area=${Number(area)}${initialParam}&limit=18&offset=${Math.max(0, Number(offset) || 0)}`,
    { method: 'GET', timeout: 6000, headers: WY_HEADERS }
  ).promise
  if (statusCode !== 200 || body?.code !== 200) return []
  return (body.artists || []).map((a: any) => ({
    id: String(a.id || ''),
    name: String(a.name || ''),
    img: safeCoverUrl(a.img1v1Url || a.picUrl),
    albumSize: a.albumSize,
    musicSize: a.musicSize,
    source: 'wy' as const,
  })).filter((a: DiscoverArtist) => a.id && a.name)
}

export async function fetchWyArtistTopSongs(artistId: string): Promise<DiscoverSong[]> {
  const { statusCode, body } = await httpFetchAny(
    `https://music.163.com/api/artist/top/song?id=${encodeURIComponent(artistId)}`,
    { method: 'GET', timeout: 6000, headers: WY_HEADERS }
  ).promise
  if (statusCode !== 200 || body?.code !== 200) return []
  return (body.songs || []).slice(0, 30).map(normalizeWyTrack).filter((s: DiscoverSong | null): s is DiscoverSong => s !== null)
}

export async function fetchWyMvs(offset = 0, area = '', channel = 'first'): Promise<DiscoverMv[]> {
  const validAreas = ['内地', '港台', '欧美', '日本', '韩国']
  const safeArea = validAreas.includes(area) ? area : ''
  const areaParam = safeArea ? `&area=${encodeURIComponent(safeArea)}` : ''
  const safeOffset = Math.max(0, Number(offset) || 0)
  if (channel === 'toplist') {
    const { statusCode, body } = await httpFetchAny(
      `https://music.163.com/api/mv/toplist?limit=12&offset=${safeOffset}${areaParam}`,
      { method: 'GET', timeout: 6000, headers: WY_HEADERS }
    ).promise.catch(() => ({ statusCode: 0, body: null }))
    if (statusCode !== 200 || body?.code !== 200) return []
    return (body.data || []).map((m: any) => ({
      id: String(m?.id || ''),
      name: String(m?.name || ''),
      artist: String(m?.artistName || (Array.isArray(m?.artists) ? m.artists.map((a: any) => a.name).join('、') : '')),
      img: safeCoverUrl(m?.cover || m?.picUrl),
      playCount: m?.playCount,
      duration: m?.duration,
      source: 'wy' as const,
    })).filter((m: DiscoverMv) => m.id && m.name)
  }
  if (channel === 'exclusive') {
    const { statusCode, body } = await httpFetchAny(
      `https://music.163.com/api/mv/exclusive/rcmd?limit=12&offset=${safeOffset}`,
      { method: 'GET', timeout: 6000, headers: WY_HEADERS }
    ).promise.catch(() => ({ statusCode: 0, body: null }))
    if (statusCode !== 200 || body?.code !== 200) return []
    return (body.data || []).map((m: any) => ({
      id: String(m?.id || ''),
      name: String(m?.name || ''),
      artist: String(m?.artistName || (Array.isArray(m?.artists) ? m.artists.map((a: any) => a.name).join('、') : '')),
      img: safeCoverUrl(m?.cover || m?.picUrl),
      playCount: m?.playCount,
      duration: m?.duration,
      source: 'wy' as const,
    })).filter((m: DiscoverMv) => m.id && m.name)
  }
  const [r1, r2] = await Promise.all([
    safeOffset === 0 && !safeArea
      ? httpFetchAny('https://music.163.com/api/personalized/mv', { method: 'GET', timeout: 6000, headers: WY_HEADERS }).promise.catch(() => null)
      : Promise.resolve(null),
    httpFetchAny(`https://music.163.com/api/mv/first?limit=12&offset=${safeOffset}${areaParam}`, { method: 'GET', timeout: 6000, headers: WY_HEADERS }).promise.catch(() => null),
  ])
  const out: DiscoverMv[] = []
  const seen = new Set<string>()
  for (const m of [...(r1?.body?.result || []), ...(r2?.body?.data || [])]) {
    const id = String(m?.id || '')
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push({
      id,
      name: String(m.name || ''),
      artist: String(m.artistName || (Array.isArray(m.artists) ? m.artists.map((a: any) => a.name).join('、') : '')),
      img: safeCoverUrl(m.picUrl || m.cover),
      playCount: m.playCount,
      duration: m.duration,
      source: 'wy',
    })
  }
  return out
}

export async function fetchWyMvDetail(mvId: string): Promise<{ id: string; name: string; artist: string; cover: string; url: string; brs: Record<string, string> } | null> {
  const { statusCode, body } = await httpFetchAny(
    `https://music.163.com/api/mv/detail?id=${encodeURIComponent(mvId)}`,
    { method: 'GET', timeout: 6000, headers: WY_HEADERS }
  ).promise
  if (statusCode !== 200 || body?.code !== 200 || !body?.data) return null
  const rawBrs: Record<string, string> = body.data.brs || {}
  const brs: Record<string, string> = {}
  for (const [k, v] of Object.entries(rawBrs)) {
    const safeUrl = safeCoverUrl(v)
    if (safeUrl) brs[k] = safeUrl
  }
  const sortedEntries = Object.entries(brs).sort((a, b) => (Number(b[0]) || 0) - (Number(a[0]) || 0))
  const bestUrl = sortedEntries[0]?.[1] || ''
  return {
    id: String(body.data.id || mvId),
    name: String(body.data.name || ''),
    artist: String(body.data.artistName || ''),
    cover: safeCoverUrl(body.data.cover),
    url: bestUrl,
    brs,
  }
}

export async function fetchWyToplists(): Promise<DiscoverToplist[]> {
  const { statusCode, body } = await httpFetchAny('https://music.163.com/api/toplist/detail', {
    method: 'GET',
    timeout: 6000,
    headers: WY_HEADERS,
  }).promise
  if (statusCode !== 200 || body?.code !== 200) return []
  return (body.list || []).map((t: any) => ({
    id: String(t.id || ''),
    name: String(t.name || ''),
    img: safeCoverUrl(t.coverImgUrl),
    updateFrequency: String(t.updateFrequency || ''),
    tracks: Array.isArray(t.tracks)
      ? t.tracks.slice(0, 3).map((tr: any) => ({ name: String(tr.first || ''), singer: String(tr.second || '') })).filter((tr: any) => tr.name)
      : [],
    source: 'wy' as const,
  })).filter((t: DiscoverToplist) => t.id && t.name)
}
