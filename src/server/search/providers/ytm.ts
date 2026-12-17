import type { DiscoverSong } from '@/server/discover/types'
import { fetchYtmPlaylistDetail, isYtmAvailable, postYtm } from '@/server/discover/ytmClient'
import type {
  ExtendedAlbumItem,
  ExtendedAlbumSongsResult,
  ExtendedArtistAlbumItem,
  ExtendedArtistDetail,
  ExtendedSearchListResult,
  ExtendedSearchProvider,
  ExtendedSingerItem,
} from '../types'

const YTM_PARAMS = {
  songs: 'EgWKAQIIAWoKEAMQBBAJEAoQBQ%3D%3D',
  artists: 'EgWKAQIgAWoKEAMQBBAJEAoQBQ%3D%3D',
  albums: 'EgWKAQIYAWoKEAMQBBAJEAoQBQ%3D%3D',
} as const

function textOf(runsObj: any): string {
  if (!runsObj) return ''
  if (typeof runsObj.simpleText === 'string') return runsObj.simpleText
  if (Array.isArray(runsObj.runs)) return runsObj.runs.map((r: any) => r?.text || '').join('')
  return ''
}

function pickThumb(thumbs: any): string {
  if (!Array.isArray(thumbs) || !thumbs.length) return ''
  const raw = String(thumbs[thumbs.length - 1]?.url || thumbs[0]?.url || '')
  return raw.replace(/=w\d+-h\d+/, '=w544-h544')
}

function getSections(json: any): any[] {
  return (
    json?.contents?.tabbedSearchResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents ||
    json?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents ||
    json?.contents?.twoColumnBrowseResultsRenderer?.secondaryContents?.sectionListRenderer?.contents ||
    []
  )
}

function parseDurationText(text: string): string {
  const m = text.match(/(\d{1,2}:\d{2}(?::\d{2})?)/)
  return m ? m[1] : ''
}

function parseYtmSongRow(resp: any): DiscoverSong | null {
  const cols = resp?.flexColumns || []
  const title = textOf(cols[0]?.musicResponsiveListItemFlexColumnRenderer?.text).trim()
  const sub = textOf(cols[1]?.musicResponsiveListItemFlexColumnRenderer?.text)
  const videoId =
    resp?.playlistItemData?.videoId ||
    cols[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs?.[0]?.navigationEndpoint?.watchEndpoint?.videoId ||
    resp?.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint?.videoId ||
    ''
  if (!videoId || !title) return null
  const parts = sub.split('•').map((s) => s.trim()).filter(Boolean)
  const singer = parts[0] || '未知歌手'
  const albumName = parts.length >= 3 ? parts[1] : ''
  const interval =
    parseDurationText(parts[parts.length - 1] || '') ||
    parseDurationText(textOf(resp?.fixedColumns?.[0]?.musicResponsiveListItemFixedColumnRenderer?.text))
  const img = pickThumb(resp?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails)
  return {
    id: `ytm_${videoId}`,
    songId: String(videoId),
    name: title,
    singer,
    albumName,
    interval,
    img,
    source: 'ytm',
    needsConvert: true,
    _discoverSource: 'ytm',
    meta: {
      songId: String(videoId),
      albumName,
      picUrl: img,
    },
  }
}

export const ytmSearchProvider: ExtendedSearchProvider = {
  id: 'ytm',
  name: 'YouTube Music',
  shortName: 'YT Music',
  playable: false,
  requiresProxy: true,
  requiresCredentials: false,
  capabilities: { song: true, singer: true, album: true },
  missingFieldsNote: '支持搜索歌曲、歌手与专辑',

  async checkAvailability() {
    const ok = await isYtmAvailable()
    return ok ? { available: true } : { available: false, reason: '当前网络无法直连 YouTube Music，请确认已开启智能代理' }
  },

  async searchSongs(keyword, page, limit): Promise<ExtendedSearchListResult<DiscoverSong>> {
    if (page > 1) {
      return { list: [], total: 0, allPage: 1, pageSize: limit, fetchedPages: page, hasMore: false, source: 'ytm' }
    }
    const json = await postYtm('search', { query: keyword, params: YTM_PARAMS.songs })
    const list: DiscoverSong[] = []
    const seen = new Set<string>()
    for (const sec of getSections(json)) {
      const shelf = sec?.musicShelfRenderer
      if (!shelf) continue
      for (const item of shelf.contents || []) {
        const resp = item?.musicResponsiveListItemRenderer
        if (!resp) continue
        const song = parseYtmSongRow(resp)
        if (song && !seen.has(song.id)) {
          seen.add(song.id)
          list.push(song)
          if (list.length >= (limit || 30)) break
        }
      }
      if (list.length >= (limit || 30)) break
    }
    return {
      list,
      total: list.length,
      allPage: 1,
      pageSize: limit || 30,
      fetchedPages: 1,
      hasMore: false,
      source: 'ytm',
    }
  },

  async searchSingers(keyword, page, limit): Promise<ExtendedSearchListResult<ExtendedSingerItem>> {
    if (page > 1) {
      return { list: [], total: 0, allPage: 1, pageSize: limit, fetchedPages: page, hasMore: false, source: 'ytm' }
    }
    const json = await postYtm('search', { query: keyword, params: YTM_PARAMS.artists })
    const list: ExtendedSingerItem[] = []
    const seen = new Set<string>()
    for (const sec of getSections(json)) {
      const shelf = sec?.musicShelfRenderer
      if (!shelf) continue
      for (const item of shelf.contents || []) {
        const resp = item?.musicResponsiveListItemRenderer
        if (!resp) continue
        const browseId = String(resp?.navigationEndpoint?.browseEndpoint?.browseId || '').trim()
        const cols = resp?.flexColumns || []
        const name = textOf(cols[0]?.musicResponsiveListItemFlexColumnRenderer?.text).trim()
        if (!browseId || !name || seen.has(browseId)) continue
        seen.add(browseId)
        const sub = textOf(cols[1]?.musicResponsiveListItemFlexColumnRenderer?.text).trim()
        const picUrl = pickThumb(resp?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails)
        list.push({
          id: browseId,
          name,
          picUrl,
          source: 'ytm',
          ...(sub ? { metaNote: sub } : {}),
        })
        if (list.length >= (limit || 20)) break
      }
      if (list.length >= (limit || 20)) break
    }
    return {
      list,
      total: list.length,
      allPage: 1,
      pageSize: limit || 20,
      fetchedPages: 1,
      hasMore: false,
      source: 'ytm',
    }
  },

  async searchAlbums(keyword, page, limit): Promise<ExtendedSearchListResult<ExtendedAlbumItem>> {
    if (page > 1) {
      return { list: [], total: 0, allPage: 1, pageSize: limit, fetchedPages: page, hasMore: false, source: 'ytm' }
    }
    const json = await postYtm('search', { query: keyword, params: YTM_PARAMS.albums })
    const list: ExtendedAlbumItem[] = []
    const seen = new Set<string>()
    for (const sec of getSections(json)) {
      const shelf = sec?.musicShelfRenderer
      if (!shelf) continue
      for (const item of shelf.contents || []) {
        const resp = item?.musicResponsiveListItemRenderer
        if (!resp) continue
        const browseId = String(resp?.navigationEndpoint?.browseEndpoint?.browseId || '').trim()
        const cols = resp?.flexColumns || []
        const name = textOf(cols[0]?.musicResponsiveListItemFlexColumnRenderer?.text).trim()
        if (!browseId || !name || seen.has(browseId)) continue
        seen.add(browseId)
        const subRuns: any[] = cols[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || []
        const subText = textOf(cols[1]?.musicResponsiveListItemFlexColumnRenderer?.text)
        const parts = subText.split('•').map((s) => s.trim()).filter(Boolean)
        const year = parts.find((p) => /^\d{4}$/.test(p))
        const artistParts = parts.filter((p) => p !== year && !/^(album|single|ep|专辑|单曲)$/i.test(p))
        const artistRun = subRuns.find((r: any) => r?.navigationEndpoint?.browseEndpoint?.browseId?.startsWith('UC'))
        const picUrl = pickThumb(resp?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails)
        list.push({
          id: browseId,
          name,
          picUrl,
          artistName: artistParts.join('、') || '',
          artistId: artistRun?.navigationEndpoint?.browseEndpoint?.browseId || undefined,
          publishTime: year || undefined,
          source: 'ytm',
        })
        if (list.length >= (limit || 20)) break
      }
      if (list.length >= (limit || 20)) break
    }
    return {
      list,
      total: list.length,
      allPage: 1,
      pageSize: limit || 20,
      fetchedPages: 1,
      hasMore: false,
      source: 'ytm',
    }
  },

  async getArtistDetail(id): Promise<ExtendedArtistDetail> {
    const json = await postYtm('browse', { browseId: id })
    const header =
      json?.header?.musicImmersiveHeaderRenderer ||
      json?.header?.musicVisualHeaderRenderer ||
      json?.header?.musicHeaderRenderer ||
      {}
    const name = textOf(header.title).trim() || '未知歌手'
    const desc = textOf(header.description).trim()
    const avatar = pickThumb(
      header.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails ||
        header.foregroundThumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails
    )
    const albumIds = new Set<string>()
    const songIds = new Set<string>()
    for (const sec of getSections(json)) {
      const shelf = sec?.musicCarouselShelfRenderer || sec?.musicShelfRenderer
      if (!shelf) continue
      for (const item of shelf.contents || []) {
        const browseId = String(item?.musicTwoRowItemRenderer?.navigationEndpoint?.browseEndpoint?.browseId || '').trim()
        if (browseId.startsWith('MPRE')) albumIds.add(browseId)
        const resp = item?.musicResponsiveListItemRenderer
        const videoId = String(
          resp?.playlistItemData?.videoId ||
            resp?.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint?.videoId ||
            ''
        ).trim()
        if (videoId) songIds.add(videoId)
      }
    }
    return {
      source: 'ytm',
      id,
      name,
      desc: desc || 'YouTube Music 歌手资料',
      avatar,
      musicSize: songIds.size,
      albumSize: albumIds.size,
    }
  },

  async getArtistAlbums(id, page): Promise<{ source: 'ytm'; list: ExtendedArtistAlbumItem[]; total: number }> {
    if (page > 1) return { source: 'ytm', list: [], total: 0 }
    const json = await postYtm('browse', { browseId: id })
    const header =
      json?.header?.musicImmersiveHeaderRenderer ||
      json?.header?.musicVisualHeaderRenderer ||
      {}
    const artistName = textOf(header.title).trim()
    const list: ExtendedArtistAlbumItem[] = []
    const seen = new Set<string>()
    for (const sec of getSections(json)) {
      const shelf = sec?.musicCarouselShelfRenderer || sec?.musicShelfRenderer
      if (!shelf) continue
      for (const item of shelf.contents || []) {
        const twoRow = item?.musicTwoRowItemRenderer
        if (!twoRow) continue
        const browseId = String(twoRow?.navigationEndpoint?.browseEndpoint?.browseId || '').trim()
        if (!browseId.startsWith('MPRE') || seen.has(browseId)) continue
        seen.add(browseId)
        const name = textOf(twoRow.title).trim()
        const sub = textOf(twoRow.subtitle).trim()
        const yearMatch = sub.match(/\b(19|20)\d{2}\b/)
        list.push({
          id: browseId,
          name,
          img: pickThumb(twoRow?.thumbnailRenderer?.musicThumbnailRenderer?.thumbnail?.thumbnails),
          singer: artistName,
          publishTime: yearMatch ? yearMatch[0] : undefined,
          source: 'ytm',
        })
      }
    }
    return { source: 'ytm', list, total: list.length }
  },

  async getArtistSongs(id, page, limit): Promise<{ source: 'ytm'; list: DiscoverSong[]; total: number }> {
    if (page > 1) return { source: 'ytm', list: [], total: 0 }
    const json = await postYtm('browse', { browseId: id })
    const list: DiscoverSong[] = []
    const seen = new Set<string>()
    for (const sec of getSections(json)) {
      const shelf = sec?.musicShelfRenderer
      if (!shelf) continue
      for (const item of shelf.contents || []) {
        const resp = item?.musicResponsiveListItemRenderer
        if (!resp) continue
        const song = parseYtmSongRow(resp)
        if (song && !seen.has(song.id)) {
          seen.add(song.id)
          list.push(song)
          if (list.length >= (limit || 50)) break
        }
      }
      // If there's a "more songs" playlist browseId on the shelf bottom endpoint, fetch it for more tracks
      if (list.length < 15) {
        const moreBrowseId = shelf?.bottomEndpoint?.browseEndpoint?.browseId
        if (moreBrowseId && String(moreBrowseId).startsWith('VL')) {
          try {
            const pl = await fetchYtmPlaylistDetail(String(moreBrowseId), Math.min(limit || 50, 50))
            for (const s of pl.list) {
              if (!seen.has(s.id)) {
                seen.add(s.id)
                list.push(s)
              }
            }
          } catch {
            // keep initial songs
          }
        }
      }
    }
    return { source: 'ytm', list, total: list.length }
  },

  async getAlbumSongs(id): Promise<ExtendedAlbumSongsResult> {
    const detail = await fetchYtmPlaylistDetail(id, 100)
    return {
      source: 'ytm',
      list: detail.list,
      total: detail.list.length,
      name: detail.info.name,
      artistName: detail.info.author !== 'YouTube Music' ? detail.info.author : undefined,
      desc: detail.info.desc || '',
      img: detail.info.img || undefined,
      picUrl: detail.info.img || undefined,
    }
  },
}
