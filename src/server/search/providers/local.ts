import * as OpenCC from 'opencc-js'
import type { DiscoverSong } from '@/server/discover/types'
import {
  customIndexManager,
  getCustomMusicDir,
  getCustomMusicList,
  type CustomCacheItem,
} from '@/server/music/customMusicManager'
import { getCacheList } from '@/server/music/fileCache'
import { normalizeSongName, VERSION_SUFFIX_RE } from '@/server/utils/songVersion'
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

const t2s = OpenCC.Converter({ from: 't', to: 'cn' })
const PLAYABLE_DOMESTIC = new Set(['tx', 'wy', 'kg', 'kw', 'mg'])

function foldText(value: unknown): string {
  return t2s(String(value ?? '').normalize('NFKC')).trim().toLowerCase()
}

function compactText(value: unknown): string {
  return foldText(value)
    .replace(/[（(\[【].*?[）)\]】]/g, '')
    .replace(/[\s·・,，.。!！?？:：;；'"‘’“”《》<>\-_/\\]/g, '')
}

function splitSingers(singer: unknown): string[] {
  const raw = String(singer ?? '').trim()
  if (!raw) return []
  return raw
    .split(/[、,，/&／|;；]+|\s+(?:feat\.?|ft\.?|and|&)\s+/i)
    .map((s) => s.trim())
    .filter(Boolean)
}

function encodeLocalId(prefix: 'artist' | 'album', key: string): string {
  return `${prefix}:${Buffer.from(key, 'utf8').toString('base64url')}`
}

function decodeLocalId(id: string, expectedPrefix: 'artist' | 'album'): string {
  const raw = String(id || '')
  const prefix = `${expectedPrefix}:`
  if (!raw.startsWith(prefix)) return raw
  try {
    return Buffer.from(raw.slice(prefix.length), 'base64url').toString('utf8')
  } catch {
    return raw.slice(prefix.length)
  }
}

type LocalLibraryItem = CustomCacheItem & {
  _origin?: 'cache' | 'custom'
}

const UNLINKED_SOURCES = new Set(['', 'local', 'custom'])

function isCustomOrigin(item: LocalLibraryItem): boolean {
  return item._origin === 'custom' || item.folder === 'custom'
}

function buildLocalCoverUrl(item: LocalLibraryItem, username: string): string {
  if (item.hasCover) {
    if (isCustomOrigin(item)) {
      return `/api/music/custom/cover?filename=${encodeURIComponent(item.filename)}&user=${encodeURIComponent(username)}`
    }
    return `/api/music/cache/cover?filename=${encodeURIComponent(item.filename)}&user=${encodeURIComponent(username)}`
  }
  return item.img || ''
}

function buildLocalFileUrl(item: LocalLibraryItem, username: string): string {
  if (isCustomOrigin(item)) {
    return `/api/music/custom/file?filename=${encodeURIComponent(item.filename)}&user=${encodeURIComponent(username)}`
  }
  return `/api/music/cache/file?filename=${encodeURIComponent(item.filename)}&user=${encodeURIComponent(username)}`
}

export function customItemToDiscoverSong(item: LocalLibraryItem, username: string): DiscoverSong {
  const coverUrl = buildLocalCoverUrl(item, username)
  const fileUrl = buildLocalFileUrl(item, username)
  const rawSource = String(item.source || '').trim()
  const isLinkedPlatform = !UNLINKED_SOURCES.has(rawSource) && Boolean(item.songmid || item.id)
  const isLinkedDomestic = PLAYABLE_DOMESTIC.has(rawSource) && Boolean(item.songmid || item.id)
  const effectiveSource = isLinkedPlatform ? rawSource : 'local'
  const rawSongId = isLinkedPlatform
    ? String(item.songmid || item.id).replace(new RegExp(`^${rawSource}_`), '')
    : item.id

  return {
    id: isLinkedPlatform ? `${rawSource}_${rawSongId}` : `local_${item.id}`,
    songId: rawSongId,
    songmid: isLinkedPlatform ? rawSongId : item.id,
    name: item.name || item.filename,
    singer: item.singer || '未知歌手',
    albumName: item.album || '',
    albumId: item.albumId,
    interval: item.interval || '',
    img: coverUrl,
    source: effectiveSource,
    isLocal: true,
    _localLibraryItem: true,
    _localFilename: item.filename,
    _localFolder: isCustomOrigin(item) ? 'custom' : (item.folder || 'music'),
    _localUser: username,
    _localQuality: item.quality,
    _localExt: item.ext,
    _linkedDomestic: isLinkedDomestic,
    _linkedPlatform: isLinkedPlatform ? rawSource : undefined,
    _discoverSource: 'local',
    needsConvert: !isLinkedDomestic,
    url: fileUrl,
    quality: item.quality,
    meta: {
      songId: rawSongId,
      albumName: item.album || '',
      picUrl: coverUrl,
      ...(item.albumId ? { albumId: item.albumId } : {}),
    },
  }
}

async function loadUserLocalItems(username?: string): Promise<LocalLibraryItem[]> {
  if (!username) return []
  const merged: LocalLibraryItem[] = []
  const seen = new Set<string>()
  const pushUnique = (item: any, origin: 'cache' | 'custom') => {
    if (!item || !item.filename) return
    const key = `${origin}:${item.filename}`
    if (seen.has(key)) return
    seen.add(key)
    merged.push({ ...item, _origin: origin })
  }

  try {
    const cacheItems = await getCacheList(username)
    if (Array.isArray(cacheItems)) {
      for (const item of cacheItems) pushUnique(item, 'cache')
    }
  } catch {
    // ignore cache list errors
  }

  if (getCustomMusicDir(username)) {
    const cached = customIndexManager.getAll(username)
    if (cached.length > 0) {
      for (const item of cached) pushUnique(item, 'custom')
    } else {
      try {
        const list = await getCustomMusicList(username)
        if (Array.isArray(list)) {
          for (const item of list) pushUnique(item, 'custom')
        }
      } catch {
        // ignore custom dir errors
      }
    }
  }

  return merged
}

function parseDurationSec(interval: unknown): number {
  if (typeof interval === 'number') return Number.isFinite(interval) ? interval : 0
  const text = String(interval || '').trim()
  if (!text) return 0
  const parts = text.split(':').map(Number)
  if (!parts.length || parts.some(Number.isNaN)) return 0
  return parts.reduce((acc, p) => acc * 60 + p, 0)
}

/**
 * Fallback matcher: tries to match a non-playable song against the user's local NAS/custom library.
 */
export async function matchLocalTrack(song: DiscoverSong, username?: string): Promise<DiscoverSong | null> {
  if (!username || !song?.name) return null
  const items = await loadUserLocalItems(username)
  if (!items.length) return null

  const targetTitle = compactText(normalizeSongName(song.name))
  if (!targetTitle) return null
  const targetIsVariant = VERSION_SUFFIX_RE.test(String(song.name || ''))
  const targetSingers = splitSingers(song.singer).map(compactText).filter(Boolean)
  const targetSec = parseDurationSec(song.interval)
  const targetAlbum = compactText(song.albumName || '')

  let bestItem: CustomCacheItem | null = null
  let bestScore = -1

  for (const item of items) {
    const candTitle = compactText(normalizeSongName(item.name || item.filename))
    if (!candTitle) continue
    const candIsVariant = VERSION_SUFFIX_RE.test(String(item.name || ''))
    if (candIsVariant && !targetIsVariant) continue

    let titleScore = 0
    if (candTitle === targetTitle) titleScore = 20
    else if (candTitle.includes(targetTitle) || targetTitle.includes(candTitle)) titleScore = 10
    else continue

    const candSingers = splitSingers(item.singer).map(compactText).filter(Boolean)
    let singerScore = 0
    if (targetSingers.length && candSingers.length) {
      if (targetSingers[0] === candSingers[0]) {
        singerScore = 10
      } else if (
        targetSingers.some((a) =>
          candSingers.some((b) => a === b || (a.length >= 2 && b.length >= 2 && (a.includes(b) || b.includes(a))))
        )
      ) {
        singerScore = 6
      } else {
        const candSec = parseDurationSec(item.interval)
        if (!(titleScore === 20 && targetSec > 0 && candSec > 0 && Math.abs(targetSec - candSec) <= 5)) {
          continue
        }
      }
    }

    let durationScore = 0
    const candSec = parseDurationSec(item.interval)
    if (targetSec > 0 && candSec > 0) {
      const diff = Math.abs(targetSec - candSec)
      if (diff > 10) continue
      durationScore = 10 - diff
    }

    const albumBonus = targetAlbum && compactText(item.album) === targetAlbum ? 3 : 0
    const score = titleScore + singerScore + durationScore + albumBonus
    if (score > bestScore) {
      bestScore = score
      bestItem = item
    }
  }

  if (!bestItem) return null
  const matched = customItemToDiscoverSong(bestItem, username)
  matched._discoverSource = song._discoverSource || song.source
  matched._convertedFromLocal = true
  if (!matched.img && song.img) {
    matched.img = song.img
    if (matched.meta) matched.meta.picUrl = song.img
  }
  return matched
}

export const localSearchProvider: ExtendedSearchProvider = {
  id: 'local',
  name: '本地歌曲',
  shortName: '本地歌曲',
  playable: true,
  requiresProxy: false,
  requiresCredentials: false,
  capabilities: { song: true, singer: true, album: true },
  missingFieldsNote: '本地曲库（含自定义目录），支持按元信息搜索歌曲、歌手与专辑',

  async checkAvailability(ctx: ExtendedSearchContext) {
    if (!ctx.username) return { available: false, reason: '请先登录账号以访问本地歌曲库' }
    return { available: true }
  },

  async searchSongs(keyword, page, limit, ctx): Promise<ExtendedSearchListResult<DiscoverSong>> {
    const items = await loadUserLocalItems(ctx.username)
    const q = foldText(keyword)
    const tokens = q.split(/\s+/).filter(Boolean)
    const scored = items
      .map((item) => {
        const name = foldText(item.name)
        const singer = foldText(item.singer)
        const album = foldText(item.album)
        const filename = foldText(item.filename)
        const hay = `${name} ${singer} ${album} ${filename}`
        if (!tokens.every((t) => hay.includes(t))) return null
        let score = 1
        if (name === q) score = 100
        else if (name.includes(q)) score = 60
        else if (singer === q || singer.includes(q)) score = 40
        else if (album.includes(q)) score = 20
        return { item, score }
      })
      .filter((x): x is { item: CustomCacheItem; score: number } => x !== null)
      .sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name))

    const total = scored.length
    const safeLimit = Math.max(1, limit || 30)
    const safePage = Math.max(1, page || 1)
    const start = (safePage - 1) * safeLimit
    const slice = scored.slice(start, start + safeLimit)
    const username = ctx.username || ''

    return {
      list: slice.map(({ item }) => customItemToDiscoverSong(item, username)),
      total,
      allPage: Math.max(1, Math.ceil(total / safeLimit)),
      pageSize: safeLimit,
      fetchedPages: safePage,
      hasMore: start + slice.length < total,
      source: 'local',
    }
  },

  async searchSingers(keyword, page, limit, ctx): Promise<ExtendedSearchListResult<ExtendedSingerItem>> {
    const items = await loadUserLocalItems(ctx.username)
    const username = ctx.username || ''
    const q = foldText(keyword)
    const map = new Map<string, { name: string; songs: number; albums: Set<string>; picUrl: string }>()

    for (const item of items) {
      const names = splitSingers(item.singer)
      const list = names.length ? names : [item.singer || '未知歌手']
      for (const artistName of list) {
        const norm = foldText(artistName)
        if (!norm || !norm.includes(q)) continue
        let entry = map.get(norm)
        if (!entry) {
          entry = { name: artistName, songs: 0, albums: new Set<string>(), picUrl: '' }
          map.set(norm, entry)
        }
        entry.songs++
        if (item.album) entry.albums.add(foldText(item.album))
        if (!entry.picUrl) {
          const cover = buildLocalCoverUrl(item, username)
          if (cover) entry.picUrl = cover
        }
      }
    }

    const all: ExtendedSingerItem[] = [...map.entries()]
      .sort((a, b) => {
        const exactA = a[0] === q ? 1 : 0
        const exactB = b[0] === q ? 1 : 0
        return exactB - exactA || b[1].songs - a[1].songs
      })
      .map(([norm, entry]) => ({
        id: encodeLocalId('artist', norm),
        name: entry.name,
        picUrl: entry.picUrl,
        albumSize: entry.albums.size,
        musicSize: entry.songs,
        source: 'local',
      }))

    const total = all.length
    const safeLimit = Math.max(1, limit || 20)
    const safePage = Math.max(1, page || 1)
    const start = (safePage - 1) * safeLimit
    const list = all.slice(start, start + safeLimit)
    return {
      list,
      total,
      allPage: Math.max(1, Math.ceil(total / safeLimit)),
      pageSize: safeLimit,
      fetchedPages: safePage,
      hasMore: start + list.length < total,
      source: 'local',
    }
  },

  async searchAlbums(keyword, page, limit, ctx): Promise<ExtendedSearchListResult<ExtendedAlbumItem>> {
    const items = await loadUserLocalItems(ctx.username)
    const username = ctx.username || ''
    const q = foldText(keyword)
    const map = new Map<string, { name: string; artistName: string; count: number; picUrl: string }>()

    for (const item of items) {
      const albumName = String(item.album || '').trim()
      if (!albumName) continue
      const normAlbum = foldText(albumName)
      const normSinger = foldText(item.singer)
      if (!normAlbum.includes(q) && !normSinger.includes(q)) continue
      const key = `${normAlbum}::${normSinger}`
      let entry = map.get(key)
      if (!entry) {
        entry = {
          name: albumName,
          artistName: item.singer || '未知歌手',
          count: 0,
          picUrl: '',
        }
        map.set(key, entry)
      }
      entry.count++
      if (!entry.picUrl) {
        const cover = buildLocalCoverUrl(item, username)
        if (cover) entry.picUrl = cover
      }
    }

    const all: ExtendedAlbumItem[] = [...map.entries()]
      .sort((a, b) => b[1].count - a[1].count)
      .map(([key, entry]) => ({
        id: encodeLocalId('album', key),
        name: entry.name,
        picUrl: entry.picUrl,
        artistName: entry.artistName,
        artistId: encodeLocalId('artist', foldText(splitSingers(entry.artistName)[0] || entry.artistName)),
        size: entry.count,
        source: 'local',
      }))

    const total = all.length
    const safeLimit = Math.max(1, limit || 20)
    const safePage = Math.max(1, page || 1)
    const start = (safePage - 1) * safeLimit
    const list = all.slice(start, start + safeLimit)
    return {
      list,
      total,
      allPage: Math.max(1, Math.ceil(total / safeLimit)),
      pageSize: safeLimit,
      fetchedPages: safePage,
      hasMore: start + list.length < total,
      source: 'local',
    }
  },

  async getArtistDetail(id, ctx): Promise<ExtendedArtistDetail> {
    const items = await loadUserLocalItems(ctx.username)
    const username = ctx.username || ''
    const targetNorm = foldText(decodeLocalId(id, 'artist'))
    let displayName = decodeLocalId(id, 'artist')
    let avatar = ''
    let musicSize = 0
    const albums = new Set<string>()

    for (const item of items) {
      const names = splitSingers(item.singer)
      const match = names.find((n) => foldText(n) === targetNorm) || (foldText(item.singer) === targetNorm ? item.singer : '')
      if (!match) continue
      displayName = match
      musicSize++
      if (item.album) albums.add(foldText(item.album))
      if (!avatar) avatar = buildLocalCoverUrl(item, username)
    }

    return {
      source: 'local',
      id,
      name: displayName || '本地歌手',
      desc: `来自当前用户的本地歌曲库，共收录 ${musicSize} 首曲目、${albums.size} 张专辑。`,
      avatar,
      musicSize,
      albumSize: albums.size,
    }
  },

  async getArtistAlbums(id, page, limit, ctx) {
    const items = await loadUserLocalItems(ctx.username)
    const username = ctx.username || ''
    const targetNorm = foldText(decodeLocalId(id, 'artist'))
    const map = new Map<string, ExtendedArtistAlbumItem & { count: number }>()

    for (const item of items) {
      const names = splitSingers(item.singer)
      const isMatch = names.some((n) => foldText(n) === targetNorm) || foldText(item.singer) === targetNorm
      if (!isMatch || !item.album) continue
      const key = `${foldText(item.album)}::${foldText(item.singer)}`
      let entry = map.get(key)
      if (!entry) {
        entry = {
          id: encodeLocalId('album', key),
          name: item.album,
          img: buildLocalCoverUrl(item, username),
          singer: item.singer || '未知歌手',
          total: 0,
          count: 0,
          source: 'local',
        }
        map.set(key, entry)
      }
      entry.count++
      entry.total = entry.count
      if (!entry.img) entry.img = buildLocalCoverUrl(item, username)
    }

    const all = [...map.values()].map(({ count: _c, ...rest }) => rest)
    const safeLimit = Math.max(1, limit || 50)
    const safePage = Math.max(1, page || 1)
    const start = (safePage - 1) * safeLimit
    return {
      source: 'local',
      list: all.slice(start, start + safeLimit),
      total: all.length,
    }
  },

  async getArtistSongs(id, page, limit, _order, ctx) {
    const items = await loadUserLocalItems(ctx.username)
    const username = ctx.username || ''
    const targetNorm = foldText(decodeLocalId(id, 'artist'))
    const matched = items.filter((item) => {
      const names = splitSingers(item.singer)
      return names.some((n) => foldText(n) === targetNorm) || foldText(item.singer) === targetNorm
    })
    const safeLimit = Math.max(1, limit || 100)
    const safePage = Math.max(1, page || 1)
    const start = (safePage - 1) * safeLimit
    return {
      source: 'local',
      list: matched.slice(start, start + safeLimit).map((item) => customItemToDiscoverSong(item, username)),
      total: matched.length,
    }
  },

  async getAlbumSongs(id, ctx): Promise<ExtendedAlbumSongsResult> {
    const items = await loadUserLocalItems(ctx.username)
    const username = ctx.username || ''
    const decoded = decodeLocalId(id, 'album')
    const [albumNorm, singerNorm] = decoded.split('::')
    const matched = items.filter((item) => {
      if (foldText(item.album) !== albumNorm) return false
      if (singerNorm && foldText(item.singer) !== singerNorm) return false
      return true
    })
    const songs = matched.map((item) => customItemToDiscoverSong(item, username))
    const first = matched[0]
    const img = first ? buildLocalCoverUrl(first, username) : ''
    return {
      source: 'local',
      list: songs,
      total: songs.length,
      name: first?.album || albumNorm,
      artistName: first?.singer || '',
      artistId: first?.singer ? encodeLocalId('artist', foldText(splitSingers(first.singer)[0] || first.singer)) : undefined,
      desc: '来自本地歌曲库',
      img,
      picUrl: img,
    }
  },
}
