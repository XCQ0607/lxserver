import { filterMusicInfoItem } from '@/modules/utils/musicSdk/tx/singer.js'
import type { DiscoverAlbum, DiscoverArtist, DiscoverBanner, DiscoverMv, DiscoverPlaylist, DiscoverScene, DiscoverSong, DiscoverTag, DiscoverToplist } from '../types'
import { normalizePlayableSong } from '../songConverter'
import { httpFetchAny, safeCoverUrl, TX_HEADERS } from './shared'

export async function fetchTxNewSongs(type = 5, limit = 40): Promise<DiscoverSong[]> {
  const { statusCode, body } = await httpFetchAny('https://u.y.qq.com/cgi-bin/musicu.fcg', {
    method: 'POST',
    timeout: 6000,
    read_timeout: 6000,
    headers: TX_HEADERS,
    body: {
      comm: { ct: 24 },
      newSong: { module: 'newsong.NewSongServer', method: 'get_new_song_info', param: { type: Number(type) || 5 } },
    },
  }).promise
  if (statusCode !== 200 || body?.newSong?.code !== 0) return []
  const list: any[] = body.newSong?.data?.songlist || []
  const songs: DiscoverSong[] = []
  for (const row of list.slice(0, limit)) {
    try {
      const parsed = (filterMusicInfoItem as any)(row)
      const norm = normalizePlayableSong({ ...parsed, source: 'tx' }, 'tx')
      if (norm) songs.push(norm)
    } catch { /* skip malformed row */ }
  }
  return songs
}

export async function fetchTxRecommendPlaylists(): Promise<DiscoverPlaylist[]> {
  const { statusCode, body } = await httpFetchAny('https://u.y.qq.com/cgi-bin/musicu.fcg', {
    method: 'POST',
    timeout: 6000,
    read_timeout: 6000,
    headers: TX_HEADERS,
    body: {
      comm: { ct: 24 },
      recomPlaylist: { module: 'playlist.HotRecommendServer', method: 'get_hot_recommend', param: { async: 1, cmd: 2 } },
    },
  }).promise
  if (statusCode !== 200 || body?.recomPlaylist?.code !== 0) return []
  return (body.recomPlaylist?.data?.v_hot || []).map((p: any) => ({
    id: String(p.content_id),
    name: String(p.title || ''),
    author: String(p.username || 'QQ音乐'),
    img: String(p.cover || ''),
    playCount: p.listen_num,
    source: 'tx' as const,
  })).filter((p: DiscoverPlaylist) => p.id && p.name)
}

export async function fetchTxNewAlbums(area = 1, sin = 0): Promise<DiscoverAlbum[]> {
  const safeSin = Math.max(Number(sin) || 0, 0)
  const { statusCode, body } = await httpFetchAny('https://u.y.qq.com/cgi-bin/musicu.fcg', {
    method: 'POST',
    timeout: 6000,
    read_timeout: 6000,
    headers: TX_HEADERS,
    body: {
      comm: { ct: 24 },
      newAlbum: { module: 'newalbum.NewAlbumServer', method: 'get_new_album_info', param: { area: Number(area) || 1, sin: safeSin, num: 12 } },
    },
  }).promise
  if (statusCode !== 200 || body?.newAlbum?.code !== 0) return []
  return (body.newAlbum?.data?.albums || []).map((a: any) => ({
    id: String(a.mid || a.id || ''),
    name: String(a.name || ''),
    singer: Array.isArray(a.singers) ? a.singers.map((s: any) => s?.name).filter(Boolean).join('、') : '',
    img: a.mid ? `https://y.qq.com/music/photo_new/T002R300x300M000${a.mid}.jpg` : '',
    releaseTime: a.release_time || undefined,
    source: 'tx' as const,
  })).filter((a: DiscoverAlbum) => a.id && a.name)
}

export async function fetchTxAlbumSongs(id: string): Promise<DiscoverSong[]> {
  const param = /^\d+$/.test(id)
    ? { albumId: Number(id), begin: 0, num: 60, order: 2 }
    : { albumMid: id, begin: 0, num: 60, order: 2 }
  const { statusCode, body } = await httpFetchAny('https://u.y.qq.com/cgi-bin/musicu.fcg', {
    method: 'POST',
    timeout: 6000,
    read_timeout: 6000,
    headers: TX_HEADERS,
    body: {
      comm: { ct: 24, cv: 10000 },
      albumSonglist: { module: 'music.musichallAlbum.AlbumSongList', method: 'GetAlbumSongList', param },
    },
  }).promise
  if (statusCode !== 200 || body?.albumSonglist?.code !== 0) return []
  const out: DiscoverSong[] = []
  for (const row of body.albumSonglist?.data?.songList || []) {
    const info = row?.songInfo || row
    if (!info?.mid || !info?.file) continue
    try {
      const parsed = (filterMusicInfoItem as any)(info)
      const norm = normalizePlayableSong({ ...parsed, source: 'tx' }, 'tx')
      if (norm) out.push(norm)
    } catch { /* skip */ }
  }
  return out
}

export async function fetchTxFocusBanners(): Promise<DiscoverBanner[]> {
  const { statusCode, body } = await httpFetchAny('https://u.y.qq.com/cgi-bin/musicu.fcg', {
    method: 'POST',
    timeout: 6000,
    headers: TX_HEADERS,
    body: {
      comm: { ct: 24 },
      focus: { module: 'music.musicHall.MusicHallPlatform', method: 'GetFocus', param: {} },
    },
  }).promise
  if (statusCode !== 200 || body?.focus?.code !== 0) return []
  const niches: any[] = body.focus?.data?.shelf?.v_niche || []
  const cards: any[] = niches[0]?.v_card || []
  const out: DiscoverBanner[] = []
  for (const c of cards.slice(0, 16)) {
    if (!c?.cover || !c?.title) continue
    const jType = Number(c.jumptype)
    const targetType: DiscoverBanner['targetType'] = jType === 10002 ? 'album' : (jType === 10014 ? 'playlist' : (jType === 10001 ? 'song' : 'url'))
    const rawSubId = String(c.subid || '')
    const httpUrl = /^https?:\/\//i.test(rawSubId) ? rawSubId : undefined
    out.push({
      id: `tx_focus_${c.id || out.length}`,
      title: String(c.title),
      subtitle: String(c.subtitle || 'QQ音乐焦点推荐'),
      tag: String(c.miscellany?.tag || '焦点'),
      img: safeCoverUrl(c.cover),
      source: 'tx',
      targetType,
      targetId: String(c.subid || c.id || ''),
      ...(httpUrl ? { url: httpUrl } : {}),
    })
  }
  return out
}

export async function fetchTxPlaylistCategories(): Promise<DiscoverTag[]> {
  const { statusCode, body } = await httpFetchAny('https://u.y.qq.com/cgi-bin/musicu.fcg', {
    method: 'POST',
    timeout: 6000,
    headers: TX_HEADERS,
    body: {
      comm: { ct: 24 },
      cat: { module: 'music.web_category_svr', method: 'get_hot_category', param: { qq: '' } },
    },
  }).promise
  if (statusCode !== 200 || body?.cat?.code !== 0) return []
  const groups: any[] = body.cat?.data?.category || []
  const out: DiscoverTag[] = []
  const seen = new Set<number>()
  for (const g of groups) {
    for (const item of g?.items || []) {
      const id = Number(item?.category_id)
      const name = String(item?.category_name || '').trim()
      if (!id || !name || seen.has(id) || id === 10000000) continue
      seen.add(id)
      out.push({ id, name, category: g.group_id })
    }
  }
  return out.slice(0, 18)
}

export async function fetchTxPlaylistsByCategory(categoryId: number, page = 1): Promise<DiscoverPlaylist[]> {
  const { statusCode, body } = await httpFetchAny('https://u.y.qq.com/cgi-bin/musicu.fcg', {
    method: 'POST',
    timeout: 6000,
    headers: TX_HEADERS,
    body: {
      comm: { ct: 24 },
      pl: {
        module: 'playlist.PlayListPlazaServer',
        method: 'get_playlist_by_category',
        param: { id: Number(categoryId) || 8, curPage: Math.max(1, Number(page) || 1), size: 12, order: 5 },
      },
    },
  }).promise
  if (statusCode !== 200 || body?.pl?.code !== 0) return []
  return (body.pl?.data?.v_playlist || []).map((p: any) => ({
    id: String(p.tid || ''),
    name: String(p.title || ''),
    author: String(p.creator_info?.nick || 'QQ音乐'),
    img: safeCoverUrl(p.cover_url_medium || p.cover_url_big),
    playCount: p.access_num,
    total: p.song_ids?.length || undefined,
    source: 'tx' as const,
  })).filter((p: DiscoverPlaylist) => p.id && p.name)
}

export async function fetchTxToplists(): Promise<DiscoverToplist[]> {
  const { statusCode, body } = await httpFetchAny('https://u.y.qq.com/cgi-bin/musicu.fcg', {
    method: 'POST',
    timeout: 6000,
    headers: TX_HEADERS,
    body: {
      comm: { ct: 24 },
      toplist: { module: 'musicToplist.ToplistInfoServer', method: 'GetAll', param: {} },
    },
  }).promise
  if (statusCode !== 200 || body?.toplist?.code !== 0) return []
  const groups: any[] = body.toplist?.data?.group || []
  const out: DiscoverToplist[] = []
  const seen = new Set<string>()
  for (const g of groups) {
    for (const item of g?.toplist || []) {
      const id = String(item?.topId || '')
      if (!id || !item?.title || seen.has(id)) continue
      seen.add(id)
      out.push({
        id,
        name: String(item.title),
        img: safeCoverUrl(item.frontPicUrl || item.headPicUrl),
        updateFrequency: String(item.updateTips || ''),
        tracks: Array.isArray(item.song)
          ? item.song.slice(0, 3).map((s: any) => ({ name: String(s.title || ''), singer: String(s.singerName || '') })).filter((tr: any) => tr.name)
          : [],
        source: 'tx',
      })
    }
  }
  return out
}

export async function fetchTxRadioScenes(): Promise<DiscoverScene[]> {
  const { statusCode, body } = await httpFetchAny('https://c.y.qq.com/v8/fcg-bin/fcg_v8_radiolist.fcg?format=json&outCharset=utf-8&channel=radio&page=index&tpl=wk&new=1&p=1', {
    method: 'GET',
    timeout: 6000,
    headers: TX_HEADERS,
  }).promise
  if (statusCode !== 200 || body?.code !== 0) return []
  const groups: any[] = body?.data?.data?.groupList || []
  const out: DiscoverScene[] = []
  for (const g of groups) {
    const groupName = String(g?.name || 'QQ电台')
    for (const r of g?.radioList || []) {
      if (!r?.radioId || !r?.radioName) continue
      out.push({
        id: String(r.radioId),
        name: String(r.radioName),
        group: groupName,
        img: String(r.radioImg || ''),
        source: 'tx',
      })
    }
  }
  return out
}

export async function fetchTxSimilarBySongId(songId: string | number): Promise<DiscoverSong[]> {
  const numId = Number(songId)
  if (!Number.isFinite(numId) || numId <= 0) return []
  const { statusCode, body } = await httpFetchAny('https://u.y.qq.com/cgi-bin/musicu.fcg', {
    method: 'POST',
    timeout: 6000,
    read_timeout: 6000,
    headers: TX_HEADERS,
    body: {
      comm: { cv: 4747474, ct: 24, format: 'json', inCharset: 'utf-8', outCharset: 'utf-8', uin: 0 },
      req: { module: 'music.recommend.TrackRelationServer', method: 'GetSimilarSongs', param: { songid: numId } },
    },
  }).promise
  if (statusCode !== 200 || body?.code !== 0 || body?.req?.code !== 0) return []
  const out: DiscoverSong[] = []
  for (const row of body.req?.data?.vecSong || []) {
    const track = row?.track || row
    if (!track?.mid || !track?.file) continue
    try {
      const parsed = (filterMusicInfoItem as any)(track)
      const norm = normalizePlayableSong({ ...parsed, source: 'tx' }, 'tx')
      if (norm) out.push(norm)
    } catch { /* skip */ }
  }
  return out
}

export async function fetchTxMvs(offset = 0, area = ''): Promise<DiscoverMv[]> {
  const areaMap: Record<string, number> = { '': 15, 内地: 16, 港台: 17, 欧美: 18, 韩国: 19, 日本: 20 }
  const areaId = areaMap[area] ?? 15
  const { statusCode, body } = await httpFetchAny('https://u.y.qq.com/cgi-bin/musicu.fcg', {
    method: 'POST',
    timeout: 6000,
    headers: TX_HEADERS,
    body: {
      comm: { ct: 24 },
      mv: {
        module: 'MvService.MvInfoProServer',
        method: 'GetAllocMvInfo',
        param: { order: 1, start: Math.max(0, Number(offset) || 0), size: 12, version_id: 7, area_id: areaId },
      },
    },
  }).promise
  if (statusCode !== 200 || body?.mv?.code !== 0) return []
  return (body.mv?.data?.list || []).map((m: any) => ({
    id: String(m?.vid || ''),
    name: String(m?.title || ''),
    artist: Array.isArray(m?.singers) ? m.singers.map((s: any) => s?.name).filter(Boolean).join('、') : '',
    img: safeCoverUrl(m?.picurl),
    playCount: Number(m?.playcnt || 0) || undefined,
    duration: Number(m?.duration || 0) || undefined,
    source: 'tx' as const,
  })).filter((m: DiscoverMv) => m.id && m.name)
}

export async function fetchTxMvDetail(vid: string): Promise<{ id: string; url: string; brs: Record<string, string> } | null> {
  if (!vid) return null
  const { statusCode, body } = await httpFetchAny('https://u.y.qq.com/cgi-bin/musicu.fcg', {
    method: 'POST',
    timeout: 6000,
    headers: TX_HEADERS,
    body: {
      comm: { ct: 24 },
      getMvUrl: {
        module: 'gosrf.Stream.MvUrlProxy',
        method: 'GetMvUrls',
        param: { vids: [vid], request_typet: 10001 },
      },
    },
  }).promise
  if (statusCode !== 200 || body?.getMvUrl?.code !== 0) return null
  const mp4List: any[] = body.getMvUrl?.data?.[vid]?.mp4 || []
  const brs: Record<string, string> = {}
  const qualityNames: Record<number, string> = { 10: '240', 20: '480', 30: '720', 40: '1080', 50: '2160' }
  let bestUrl = ''
  let bestRank = -1
  let bestSize = -1
  for (const item of mp4List) {
    const rawUrl = Array.isArray(item?.freeflow_url) ? item.freeflow_url[0] : ''
    if (!rawUrl) continue
    const safeUrl = safeCoverUrl(rawUrl)
    if (!safeUrl) continue
    const filetype = Number(item?.filetype || 0)
    const label = qualityNames[filetype] || String(filetype || '480')
    brs[label] = safeUrl
    const rank = Number(label) || filetype
    const size = Number(item?.fileSize || 0)
    if (rank > bestRank || (rank === bestRank && size > bestSize)) {
      bestRank = rank
      bestSize = size
      bestUrl = safeUrl
    }
  }
  if (!bestUrl) return null
  return { id: vid, url: bestUrl, brs }
}

export async function fetchTxArtists(
  area = -100,
  sex = -100,
  genre = -100,
  index = -100,
  page = 1
): Promise<DiscoverArtist[]> {
  const pn = Math.max(Number(page) || 1, 1)
  const pageSize = 24
  const { statusCode, body } = await httpFetchAny('https://u.y.qq.com/cgi-bin/musicu.fcg', {
    method: 'POST',
    timeout: 6000,
    read_timeout: 6000,
    headers: TX_HEADERS,
    body: {
      comm: { ct: 24, cv: 0 },
      singerList: {
        module: 'music.singerListServer',
        method: 'get_singer_list',
        param: {
          area: Number.isFinite(Number(area)) ? Number(area) : -100,
          sex: Number.isFinite(Number(sex)) ? Number(sex) : -100,
          genre: Number.isFinite(Number(genre)) ? Number(genre) : -100,
          index: Number.isFinite(Number(index)) ? Number(index) : -100,
          sin: (pn - 1) * pageSize,
          cur_page: pn,
        },
      },
    },
  }).promise
  if (statusCode !== 200 || body?.singerList?.code !== 0) return []
  const list: any[] = body.singerList?.data?.singerlist || []
  return list
    .map((s: any): DiscoverArtist => {
      const mid = String(s?.singer_mid || '').trim()
      const id = mid || String(s?.singer_id || '')
      return {
        id,
        name: String(s?.singer_name || ''),
        img: safeCoverUrl(s?.singer_pic || (mid ? `https://y.gtimg.cn/music/photo_new/T001R300x300M000${mid}.jpg` : '')),
        source: 'tx',
      }
    })
    .filter((a: DiscoverArtist) => a.id && a.name)
}

export async function fetchTxArtistSongs(artistMid: string, page = 1, limit = 30): Promise<DiscoverSong[]> {
  const id = String(artistMid || '').trim()
  if (!id) return []
  const pn = Math.max(Number(page) || 1, 1)
  const num = Math.min(Math.max(Number(limit) || 30, 1), 60)
  const { statusCode, body } = await httpFetchAny('https://u.y.qq.com/cgi-bin/musicu.fcg', {
    method: 'POST',
    timeout: 6000,
    read_timeout: 6000,
    headers: TX_HEADERS,
    body: {
      comm: { cv: 4747474, ct: 24, format: 'json', inCharset: 'utf-8', outCharset: 'utf-8', uin: 0 },
      req: {
        module: 'musichall.song_list_server',
        method: 'GetSingerSongList',
        param: {
          singerMid: id,
          order: 1,
          begin: (pn - 1) * num,
          num,
        },
      },
    },
  }).promise
  if (statusCode !== 200 || body?.req?.code !== 0) return []
  const list: any[] = body.req?.data?.songList || []
  const songs: DiscoverSong[] = []
  for (const row of list) {
    const info = row?.songInfo || row
    if (!info?.mid || !info?.file) continue
    try {
      const parsed = (filterMusicInfoItem as any)(info)
      const norm = normalizePlayableSong({ ...parsed, source: 'tx' }, 'tx')
      if (norm) songs.push(norm)
    } catch { /* skip malformed row */ }
  }
  return songs
}
