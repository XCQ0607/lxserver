import { formatPlayTime } from '@/modules/utils/index.js'
import type { DiscoverSong } from '@/server/discover/types'
import { fetchJsonWithAppProxy, safeCoverUrl } from '@/server/discover/providers/shared'
import type {
  ExtendedAlbumItem,
  ExtendedAlbumSongsResult,
  ExtendedArtistAlbumItem,
  ExtendedArtistDetail,
  ExtendedSearchListResult,
  ExtendedSearchProvider,
  ExtendedSingerItem,
} from '../types'

const DEEZER_API = 'https://api.deezer.com'

function normalizeDeezerSong(t: any, albumFallback?: { id?: string; title?: string; cover?: string }): DiscoverSong | null {
  if (!t?.id || !(t?.title || t?.title_short)) return null
  const durationSec = Number(t.duration || 0)
  const img = safeCoverUrl(
    t.album?.cover_big ||
      t.album?.cover_medium ||
      albumFallback?.cover ||
      t.artist?.picture_big ||
      t.artist?.picture_medium ||
      ''
  )
  const albumName = String(t.album?.title || albumFallback?.title || '')
  const albumId = t.album?.id ? String(t.album.id) : albumFallback?.id
  return {
    id: `deezer_${t.id}`,
    songId: String(t.id),
    name: String(t.title || t.title_short || ''),
    singer: String(t.artist?.name || ''),
    albumName,
    ...(albumId ? { albumId } : {}),
    interval: durationSec > 0 ? formatPlayTime(durationSec) : '',
    img,
    source: 'deezer',
    needsConvert: true,
    _discoverSource: 'deezer',
    ...(t.link ? { url: String(t.link) } : {}),
    meta: {
      songId: String(t.id),
      albumName,
      picUrl: img,
      ...(albumId ? { albumId } : {}),
    },
  }
}

export const deezerSearchProvider: ExtendedSearchProvider = {
  id: 'deezer',
  name: 'Deezer',
  shortName: 'Deezer',
  playable: false,
  requiresProxy: true,
  requiresCredentials: false,
  capabilities: { song: true, singer: true, album: true },
  missingFieldsNote: '支持搜索歌曲、歌手与专辑',

  async checkAvailability() {
    return { available: true }
  },

  async searchSongs(keyword, page, limit): Promise<ExtendedSearchListResult<DiscoverSong>> {
    const safeLimit = Math.min(Math.max(Number(limit) || 30, 1), 50)
    const safePage = Math.max(1, Number(page) || 1)
    const index = (safePage - 1) * safeLimit
    const { statusCode, body } = await fetchJsonWithAppProxy(
      `${DEEZER_API}/search/track?q=${encodeURIComponent(keyword)}&index=${index}&limit=${safeLimit}`,
      10000
    )
    if (statusCode !== 200 || !Array.isArray(body?.data)) {
      throw new Error(`Deezer search track failed (HTTP ${statusCode})`)
    }
    const list = body.data
      .map((item: any) => normalizeDeezerSong(item))
      .filter((s: DiscoverSong | null): s is DiscoverSong => s !== null)
    const total = Number(body.total || list.length)
    const allPage = Math.max(1, Math.ceil(total / safeLimit))
    return {
      list,
      total,
      allPage,
      pageSize: safeLimit,
      fetchedPages: safePage,
      hasMore: Boolean(body.next) && safePage < allPage,
      source: 'deezer',
    }
  },

  async searchSingers(keyword, page, limit): Promise<ExtendedSearchListResult<ExtendedSingerItem>> {
    const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 50)
    const safePage = Math.max(1, Number(page) || 1)
    const index = (safePage - 1) * safeLimit
    const { statusCode, body } = await fetchJsonWithAppProxy(
      `${DEEZER_API}/search/artist?q=${encodeURIComponent(keyword)}&index=${index}&limit=${safeLimit}`,
      10000
    )
    if (statusCode !== 200 || !Array.isArray(body?.data)) {
      throw new Error(`Deezer search artist failed (HTTP ${statusCode})`)
    }
    const list: ExtendedSingerItem[] = body.data
      .filter((a: any) => a?.id && a?.name)
      .map((a: any): ExtendedSingerItem => ({
        id: String(a.id),
        name: String(a.name),
        picUrl: safeCoverUrl(a.picture_big || a.picture_medium || a.picture || ''),
        albumSize: Number(a.nb_album || 0) || 0,
        source: 'deezer',
      }))
    const total = Number(body.total || list.length)
    const allPage = Math.max(1, Math.ceil(total / safeLimit))
    return {
      list,
      total,
      allPage,
      pageSize: safeLimit,
      fetchedPages: safePage,
      hasMore: Boolean(body.next) && safePage < allPage,
      source: 'deezer',
    }
  },

  async searchAlbums(keyword, page, limit): Promise<ExtendedSearchListResult<ExtendedAlbumItem>> {
    const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 50)
    const safePage = Math.max(1, Number(page) || 1)
    const index = (safePage - 1) * safeLimit
    const { statusCode, body } = await fetchJsonWithAppProxy(
      `${DEEZER_API}/search/album?q=${encodeURIComponent(keyword)}&index=${index}&limit=${safeLimit}`,
      10000
    )
    if (statusCode !== 200 || !Array.isArray(body?.data)) {
      throw new Error(`Deezer search album failed (HTTP ${statusCode})`)
    }
    const list: ExtendedAlbumItem[] = body.data
      .filter((a: any) => a?.id && a?.title)
      .map((a: any): ExtendedAlbumItem => ({
        id: String(a.id),
        name: String(a.title),
        picUrl: safeCoverUrl(a.cover_big || a.cover_medium || a.cover || ''),
        artistName: String(a.artist?.name || ''),
        artistId: a.artist?.id ? String(a.artist.id) : undefined,
        size: Number(a.nb_tracks || 0) || 0,
        source: 'deezer',
      }))
    const total = Number(body.total || list.length)
    const allPage = Math.max(1, Math.ceil(total / safeLimit))
    return {
      list,
      total,
      allPage,
      pageSize: safeLimit,
      fetchedPages: safePage,
      hasMore: Boolean(body.next) && safePage < allPage,
      source: 'deezer',
    }
  },

  async getArtistDetail(id): Promise<ExtendedArtistDetail> {
    const [detailRes, topRes] = await Promise.all([
      fetchJsonWithAppProxy(`${DEEZER_API}/artist/${encodeURIComponent(id)}`, 10000),
      fetchJsonWithAppProxy(`${DEEZER_API}/artist/${encodeURIComponent(id)}/top?limit=1`, 8000).catch(() => ({ statusCode: 0, body: null })),
    ])
    const { statusCode, body } = detailRes
    if (statusCode !== 200 || !body?.id) {
      throw new Error(`Deezer artist ${id} failed (HTTP ${statusCode})`)
    }
    const fans = Number(body.nb_fan || 0)
    const musicSize = topRes?.statusCode === 200 ? (Number(topRes.body?.total || 0) || 0) : 0
    return {
      source: 'deezer',
      id: String(body.id),
      name: String(body.name || '未知歌手'),
      desc: fans > 0 ? `Deezer 粉丝数：${fans.toLocaleString()}` : 'Deezer 歌手资料',
      avatar: safeCoverUrl(body.picture_xl || body.picture_big || body.picture_medium || ''),
      musicSize,
      albumSize: Number(body.nb_album || 0) || 0,
    }
  },

  async getArtistAlbums(id, page, limit) {
    const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 100)
    const safePage = Math.max(1, Number(page) || 1)
    const index = (safePage - 1) * safeLimit
    const { statusCode, body } = await fetchJsonWithAppProxy(
      `${DEEZER_API}/artist/${encodeURIComponent(id)}/albums?index=${index}&limit=${safeLimit}`,
      10000
    )
    if (statusCode !== 200 || !Array.isArray(body?.data)) {
      return { source: 'deezer', list: [], total: 0 }
    }
    const list: ExtendedArtistAlbumItem[] = body.data
      .filter((a: any) => a?.id && a?.title)
      .map((a: any): ExtendedArtistAlbumItem => ({
        id: String(a.id),
        name: String(a.title),
        img: safeCoverUrl(a.cover_big || a.cover_medium || ''),
        singer: String(a.artist?.name || ''),
        publishTime: a.release_date ? String(a.release_date) : undefined,
        total: Number(a.nb_tracks || 0) || undefined,
        source: 'deezer',
      }))
    return {
      source: 'deezer',
      list,
      total: Number(body.total || list.length),
    }
  },

  async getArtistSongs(id, page, limit) {
    const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 100)
    const safePage = Math.max(1, Number(page) || 1)
    const index = (safePage - 1) * safeLimit
    const { statusCode, body } = await fetchJsonWithAppProxy(
      `${DEEZER_API}/artist/${encodeURIComponent(id)}/top?index=${index}&limit=${safeLimit}`,
      10000
    )
    if (statusCode !== 200 || !Array.isArray(body?.data)) {
      return { source: 'deezer', list: [], total: 0 }
    }
    const list = body.data
      .map((item: any) => normalizeDeezerSong(item))
      .filter((s: DiscoverSong | null): s is DiscoverSong => s !== null)
    return {
      source: 'deezer',
      list,
      total: Number(body.total || list.length),
    }
  },

  async getAlbumSongs(id): Promise<ExtendedAlbumSongsResult> {
    const { statusCode, body } = await fetchJsonWithAppProxy(
      `${DEEZER_API}/album/${encodeURIComponent(id)}`,
      10000
    )
    if (statusCode !== 200 || !body?.id) {
      throw new Error(`Deezer album ${id} failed (HTTP ${statusCode})`)
    }
    const img = safeCoverUrl(body.cover_xl || body.cover_big || body.cover_medium || '')
    const rawTracks: any[] = Array.isArray(body.tracks?.data) ? body.tracks.data : []
    const list = rawTracks
      .map((t: any) => normalizeDeezerSong(t, { id: String(body.id), title: String(body.title || ''), cover: img }))
      .filter((s: DiscoverSong | null): s is DiscoverSong => s !== null)
    return {
      source: 'deezer',
      list,
      total: list.length,
      name: String(body.title || ''),
      artistName: String(body.artist?.name || ''),
      artistId: body.artist?.id ? String(body.artist.id) : undefined,
      desc: body.label ? `厂牌：${body.label}` : '',
      img,
      picUrl: img,
      publishTime: body.release_date ? String(body.release_date) : undefined,
    }
  },
}
