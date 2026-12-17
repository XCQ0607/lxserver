import { formatPlayTime } from '@/modules/utils/index.js'
import type { DiscoverSong } from '@/server/discover/types'
import { fetchAppleAlbumSongs, normalizeAppleCountry, upscaleAppleArtwork } from '@/server/discover/providers/apple'
import { fetchJsonWithAppProxy } from '@/server/discover/providers/shared'
import type {
  ExtendedAlbumItem,
  ExtendedAlbumSongsResult,
  ExtendedArtistAlbumItem,
  ExtendedArtistDetail,
  ExtendedSearchContext,
  ExtendedSearchListResult,
  ExtendedSearchProvider,
  ExtendedSingerItem,
} from '../types'

const ITUNES_API = 'https://itunes.apple.com'

function resolveCountry(ctx?: ExtendedSearchContext): string {
  return normalizeAppleCountry(ctx?.appleCountry || 'us')
}

function normalizeAppleTrack(item: any): DiscoverSong | null {
  if (!item?.trackId || !item?.trackName) return null
  const img = upscaleAppleArtwork(item.artworkUrl100 || item.artworkUrl60 || '')
  const albumName = String(item.collectionName || '')
  const albumId = item.collectionId ? String(item.collectionId) : undefined
  return {
    id: `apple_${item.trackId}`,
    songId: String(item.trackId),
    name: String(item.trackName),
    singer: String(item.artistName || ''),
    albumName,
    ...(albumId ? { albumId } : {}),
    interval: item.trackTimeMillis ? formatPlayTime(Math.floor(Number(item.trackTimeMillis) / 1000)) : '',
    img,
    source: 'apple',
    needsConvert: true,
    _discoverSource: 'apple',
    ...(item.trackViewUrl ? { url: String(item.trackViewUrl) } : {}),
    meta: {
      songId: String(item.trackId),
      albumName,
      picUrl: img,
      ...(albumId ? { albumId } : {}),
    },
  }
}

export const appleSearchProvider: ExtendedSearchProvider = {
  id: 'apple',
  name: 'Apple Music',
  shortName: 'Apple',
  playable: false,
  requiresProxy: false,
  requiresCredentials: false,
  capabilities: { song: true, singer: true, album: true },
  missingFieldsNote: '支持搜索歌曲、歌手与专辑，可切换地区',

  async checkAvailability() {
    return { available: true }
  },

  async searchSongs(keyword, page, limit, ctx): Promise<ExtendedSearchListResult<DiscoverSong>> {
    const country = resolveCountry(ctx)
    const safeLimit = Math.min(Math.max(Number(limit) || 30, 1), 100)
    const safePage = Math.max(1, Number(page) || 1)
    const offset = (safePage - 1) * safeLimit
    const { statusCode, body } = await fetchJsonWithAppProxy(
      `${ITUNES_API}/search?term=${encodeURIComponent(keyword)}&media=music&entity=song&country=${country}&limit=${safeLimit}&offset=${offset}`,
      10000
    )
    if (statusCode !== 200 || !Array.isArray(body?.results)) {
      throw new Error(`Apple Music song search failed (HTTP ${statusCode})`)
    }
    const list = body.results
      .map(normalizeAppleTrack)
      .filter((s: DiscoverSong | null): s is DiscoverSong => s !== null)
    const hasMore = list.length >= safeLimit && safePage < 5
    return {
      list,
      total: offset + list.length + (hasMore ? safeLimit : 0),
      allPage: hasMore ? safePage + 1 : safePage,
      pageSize: safeLimit,
      fetchedPages: safePage,
      hasMore,
      source: 'apple',
    }
  },

  async searchSingers(keyword, page, limit, ctx): Promise<ExtendedSearchListResult<ExtendedSingerItem>> {
    const country = resolveCountry(ctx)
    const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 50)
    const safePage = Math.max(1, Number(page) || 1)
    const offset = (safePage - 1) * safeLimit
    const { statusCode, body } = await fetchJsonWithAppProxy(
      `${ITUNES_API}/search?term=${encodeURIComponent(keyword)}&media=music&entity=musicArtist&country=${country}&limit=${safeLimit}&offset=${offset}`,
      10000
    )
    if (statusCode !== 200 || !Array.isArray(body?.results)) {
      throw new Error(`Apple Music artist search failed (HTTP ${statusCode})`)
    }
    const list: ExtendedSingerItem[] = body.results
      .filter((a: any) => a?.artistId && a?.artistName)
      .map((a: any): ExtendedSingerItem => ({
        id: String(a.artistId),
        name: String(a.artistName),
        picUrl: '',
        source: 'apple',
        metaNote: a.primaryGenreName ? String(a.primaryGenreName) : undefined,
      }))
    const hasMore = list.length >= safeLimit && safePage < 5
    return {
      list,
      total: offset + list.length + (hasMore ? safeLimit : 0),
      allPage: hasMore ? safePage + 1 : safePage,
      pageSize: safeLimit,
      fetchedPages: safePage,
      hasMore,
      source: 'apple',
    }
  },

  async searchAlbums(keyword, page, limit, ctx): Promise<ExtendedSearchListResult<ExtendedAlbumItem>> {
    const country = resolveCountry(ctx)
    const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 50)
    const safePage = Math.max(1, Number(page) || 1)
    const offset = (safePage - 1) * safeLimit
    const { statusCode, body } = await fetchJsonWithAppProxy(
      `${ITUNES_API}/search?term=${encodeURIComponent(keyword)}&media=music&entity=album&country=${country}&limit=${safeLimit}&offset=${offset}`,
      10000
    )
    if (statusCode !== 200 || !Array.isArray(body?.results)) {
      throw new Error(`Apple Music album search failed (HTTP ${statusCode})`)
    }
    const list: ExtendedAlbumItem[] = body.results
      .filter((a: any) => a?.collectionId && a?.collectionName)
      .map((a: any): ExtendedAlbumItem => ({
        id: String(a.collectionId),
        name: String(a.collectionName),
        picUrl: upscaleAppleArtwork(a.artworkUrl100 || a.artworkUrl60 || ''),
        artistName: String(a.artistName || ''),
        artistId: a.artistId ? String(a.artistId) : undefined,
        size: Number(a.trackCount || 0) || 0,
        publishTime: a.releaseDate ? String(a.releaseDate).slice(0, 10) : undefined,
        source: 'apple',
      }))
    const hasMore = list.length >= safeLimit && safePage < 5
    return {
      list,
      total: offset + list.length + (hasMore ? safeLimit : 0),
      allPage: hasMore ? safePage + 1 : safePage,
      pageSize: safeLimit,
      fetchedPages: safePage,
      hasMore,
      source: 'apple',
    }
  },

  async getArtistDetail(id, ctx): Promise<ExtendedArtistDetail> {
    const country = resolveCountry(ctx)
    const [albumRes, songRes] = await Promise.all([
      fetchJsonWithAppProxy(
        `${ITUNES_API}/lookup?id=${encodeURIComponent(id)}&entity=album&country=${country}&limit=50`,
        10000
      ),
      fetchJsonWithAppProxy(
        `${ITUNES_API}/lookup?id=${encodeURIComponent(id)}&entity=song&country=${country}&limit=50`,
        8000
      ).catch(() => ({ statusCode: 0, body: null })),
    ])
    const { statusCode, body } = albumRes
    if (statusCode !== 200 || !Array.isArray(body?.results)) {
      throw new Error(`Apple Music artist ${id} failed (HTTP ${statusCode})`)
    }
    const artist = body.results.find((r: any) => r?.wrapperType === 'artist') || {}
    const albums = body.results.filter((r: any) => r?.wrapperType === 'collection')
    const songs = songRes?.statusCode === 200 && Array.isArray(songRes.body?.results)
      ? songRes.body.results.filter((r: any) => r?.wrapperType === 'track' && r?.trackId)
      : []
    const rawArt = albums[0]?.artworkUrl100 || songs[0]?.artworkUrl100 || ''
    const fallbackAvatar = rawArt ? upscaleAppleArtwork(rawArt) : ''
    return {
      source: 'apple',
      id: String(artist.artistId || id),
      name: String(artist.artistName || albums[0]?.artistName || '未知歌手'),
      desc: artist.primaryGenreName
        ? `Apple Music (${country.toUpperCase()}) · 流派：${artist.primaryGenreName}`
        : `Apple Music (${country.toUpperCase()})`,
      avatar: fallbackAvatar,
      musicSize: songs.length,
      albumSize: albums.length,
    }
  },

  async getArtistAlbums(id, page, limit, ctx) {
    if (page > 1) return { source: 'apple', list: [], total: 0 }
    const country = resolveCountry(ctx)
    const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 100)
    const { statusCode, body } = await fetchJsonWithAppProxy(
      `${ITUNES_API}/lookup?id=${encodeURIComponent(id)}&entity=album&country=${country}&limit=${safeLimit}`,
      10000
    )
    if (statusCode !== 200 || !Array.isArray(body?.results)) {
      return { source: 'apple', list: [], total: 0 }
    }
    const list: ExtendedArtistAlbumItem[] = body.results
      .filter((r: any) => r?.wrapperType === 'collection' && r?.collectionId && r?.collectionName)
      .map((r: any): ExtendedArtistAlbumItem => ({
        id: String(r.collectionId),
        name: String(r.collectionName),
        img: upscaleAppleArtwork(r.artworkUrl100 || r.artworkUrl60 || ''),
        singer: String(r.artistName || ''),
        publishTime: r.releaseDate ? String(r.releaseDate).slice(0, 10) : undefined,
        total: Number(r.trackCount || 0) || undefined,
        source: 'apple',
      }))
    return { source: 'apple', list, total: list.length }
  },

  async getArtistSongs(id, page, limit, _order, ctx) {
    if (page > 1) return { source: 'apple', list: [], total: 0 }
    const country = resolveCountry(ctx)
    const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 200)
    const { statusCode, body } = await fetchJsonWithAppProxy(
      `${ITUNES_API}/lookup?id=${encodeURIComponent(id)}&entity=song&country=${country}&limit=${safeLimit}`,
      10000
    )
    if (statusCode !== 200 || !Array.isArray(body?.results)) {
      return { source: 'apple', list: [], total: 0 }
    }
    const list = body.results
      .filter((r: any) => r?.wrapperType === 'track')
      .map(normalizeAppleTrack)
      .filter((s: DiscoverSong | null): s is DiscoverSong => s !== null)
    return { source: 'apple', list, total: list.length }
  },

  async getAlbumSongs(id, ctx): Promise<ExtendedAlbumSongsResult> {
    const country = resolveCountry(ctx)
    const { statusCode, body } = await fetchJsonWithAppProxy(
      `${ITUNES_API}/lookup?id=${encodeURIComponent(id)}&entity=song&country=${country}&limit=100`,
      10000
    )
    const collection = statusCode === 200 && Array.isArray(body?.results)
      ? body.results.find((r: any) => r?.wrapperType === 'collection')
      : null
    let list: DiscoverSong[] = statusCode === 200 && Array.isArray(body?.results)
      ? body.results
          .filter((r: any) => r?.wrapperType === 'track')
          .map(normalizeAppleTrack)
          .filter((s: DiscoverSong | null): s is DiscoverSong => s !== null)
      : []

    if (!list.length) {
      list = await fetchAppleAlbumSongs(id, country)
    }

    const img = collection?.artworkUrl100
      ? upscaleAppleArtwork(collection.artworkUrl100)
      : (list[0]?.img || '')
    return {
      source: 'apple',
      list,
      total: list.length,
      name: collection?.collectionName ? String(collection.collectionName) : (list[0]?.albumName || undefined),
      artistName: collection?.artistName ? String(collection.artistName) : (list[0]?.singer || undefined),
      artistId: collection?.artistId ? String(collection.artistId) : undefined,
      desc: collection?.copyright ? String(collection.copyright) : '',
      img,
      picUrl: img,
      publishTime: collection?.releaseDate ? String(collection.releaseDate).slice(0, 10) : undefined,
    }
  },
}
