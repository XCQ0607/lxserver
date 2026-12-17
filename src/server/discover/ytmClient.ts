import https from 'node:https'
import {
  getProxyAgent,
  isNetworkFailureError,
  markHostProxyResult,
  resolveProxyAddress,
  resolveSmartProxyAgent,
} from '@/modules/utils/proxy.js'
import type { DiscoverAlbum, DiscoverMv, DiscoverPlaylist, DiscoverScene, DiscoverSong, DiscoverToplist } from './types'

const YTM_HOST = 'music.youtube.com'
const YTM_CLIENT_VERSION = '1.20261101.01.00'
const YTM_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

export function isYtmProxyConfigured(): boolean {
  if (resolveProxyAddress('app')) return true
  return !!(process.env.HTTPS_PROXY || process.env.https_proxy)
}

let ytmDirectProbeCache: { ok: boolean; expires: number; pending?: Promise<boolean> } | null = null

export async function isYtmAvailable(): Promise<boolean> {
  if (isYtmProxyConfigured()) return true
  const now = Date.now()
  if (ytmDirectProbeCache && ytmDirectProbeCache.expires > now) {
    return ytmDirectProbeCache.ok
  }
  if (ytmDirectProbeCache?.pending) return ytmDirectProbeCache.pending

  const pending = new Promise<boolean>((resolve) => {
    const req = https.request(
      {
        hostname: YTM_HOST,
        port: 443,
        path: '/generate_204',
        method: 'HEAD',
        timeout: 2500,
        headers: { 'User-Agent': YTM_UA },
      },
      (res) => {
        res.resume()
        const ok = (res.statusCode || 0) > 0 && (res.statusCode || 0) < 500
        ytmDirectProbeCache = { ok, expires: Date.now() + 10 * 60 * 1000 }
        resolve(ok)
      }
    )
    req.on('timeout', () => {
      req.destroy()
      ytmDirectProbeCache = { ok: false, expires: Date.now() + 10 * 60 * 1000 }
      resolve(false)
    })
    req.on('error', () => {
      ytmDirectProbeCache = { ok: false, expires: Date.now() + 10 * 60 * 1000 }
      resolve(false)
    })
    req.end()
  })

  ytmDirectProbeCache = { ok: false, expires: 0, pending }
  return pending
}

function textOf(runsObj: any): string {
  if (!runsObj) return ''
  if (typeof runsObj.simpleText === 'string') return runsObj.simpleText
  if (Array.isArray(runsObj.runs)) return runsObj.runs.map((r: any) => r?.text || '').join('')
  return ''
}

function pickThumb(thumbs: any): string {
  if (!Array.isArray(thumbs) || !thumbs.length) return ''
  return String(thumbs[thumbs.length - 1]?.url || thumbs[0]?.url || '')
}

function doPostYtmRequest(endpoint: string, payload: string, agent: any, timeoutMs: number): Promise<any> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: YTM_HOST,
        port: 443,
        path: `/youtubei/v1/${endpoint}?prettyPrint=false`,
        method: 'POST',
        agent,
        timeout: timeoutMs,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          'User-Agent': YTM_UA,
          Origin: `https://${YTM_HOST}`,
          Referer: `https://${YTM_HOST}/`,
          'X-YouTube-Client-Name': '67',
          'X-YouTube-Client-Version': YTM_CLIENT_VERSION,
        },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8')
          if ((res.statusCode || 0) < 200 || (res.statusCode || 0) >= 300) {
            return reject(new Error(`YTM ${endpoint} HTTP ${res.statusCode}`))
          }
          try {
            resolve(JSON.parse(raw))
          } catch {
            reject(new Error(`YTM ${endpoint} invalid JSON`))
          }
        })
      }
    )
    req.on('error', reject)
    req.on('timeout', () => {
      req.destroy()
      reject(new Error(`YTM ${endpoint} timeout`))
    })
    req.write(payload)
    req.end()
  })
}

export async function postYtm(endpoint: string, body: Record<string, unknown>, timeoutMs = 12000): Promise<any> {
  if (!(await isYtmAvailable())) {
    throw new Error('YouTube Music is unreachable (configure app proxy if needed)')
  }

  const url = `https://${YTM_HOST}/youtubei/v1/${endpoint}?prettyPrint=false`
  const payload = JSON.stringify({
    context: {
      client: {
        clientName: 'WEB_REMIX',
        clientVersion: YTM_CLIENT_VERSION,
        hl: 'zh-CN',
        gl: 'HK',
      },
      user: { lockedSafetyMode: false },
    },
    ...body,
  })

  const { agent, mode } = await resolveSmartProxyAgent(url, 'app')
  if (mode !== 'auto-direct') {
    return doPostYtmRequest(endpoint, payload, agent, timeoutMs)
  }
  try {
    const res = await doPostYtmRequest(endpoint, payload, undefined, Math.min(timeoutMs, 3500))
    markHostProxyResult(url, 'app', 'direct')
    return res
  } catch (err) {
    if (!isNetworkFailureError(err)) throw err
    markHostProxyResult(url, 'app', 'proxy')
    const proxyAgent = await getProxyAgent(url, 'app')
    return doPostYtmRequest(endpoint, payload, proxyAgent, timeoutMs)
  }
}

function getBrowseSections(json: any): any[] {
  return (
    json?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents ||
    json?.contents?.twoColumnBrowseResultsRenderer?.secondaryContents?.sectionListRenderer?.contents ||
    json?.contents?.tabbedSearchResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents ||
    []
  )
}

function parseDurationText(text: string): string {
  const m = text.match(/(\d{1,2}:\d{2}(?::\d{2})?)/)
  return m ? m[1] : ''
}

function makeYtmSong(params: {
  videoId: string
  name: string
  singer: string
  albumName?: string
  interval?: string
  img?: string
}): DiscoverSong | null {
  const videoId = String(params.videoId || '').trim()
  const name = String(params.name || '').trim()
  if (!videoId || !name) return null
  return {
    id: `ytm_${videoId}`,
    songId: videoId,
    name,
    singer: String(params.singer || '未知歌手').trim(),
    albumName: String(params.albumName || '').trim(),
    interval: String(params.interval || '').trim(),
    img: String(params.img || '').trim(),
    source: 'ytm',
    needsConvert: true,
    _discoverSource: 'ytm',
  }
}

function parseResponsiveRowToSong(respItem: any): DiscoverSong | null {
  const cols = respItem?.flexColumns || []
  const title = textOf(cols[0]?.musicResponsiveListItemFlexColumnRenderer?.text)
  const sub = textOf(cols[1]?.musicResponsiveListItemFlexColumnRenderer?.text)
  const videoId =
    respItem?.playlistItemData?.videoId ||
    cols[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs?.[0]?.navigationEndpoint?.watchEndpoint?.videoId ||
    respItem?.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint?.videoId ||
    ''
  if (!videoId || !title) return null
  const parts = sub.split('•').map((s) => s.trim()).filter(Boolean)
  const singer = parts[0] || ''
  const albumName = parts.length >= 3 ? parts[1] : ''
  const interval = parseDurationText(parts[parts.length - 1] || '') || parseDurationText(textOf(respItem?.fixedColumns?.[0]?.musicResponsiveListItemFixedColumnRenderer?.text))
  const img = pickThumb(respItem?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails)
  return makeYtmSong({ videoId, name: title, singer, albumName, interval, img })
}

function parseTwoRowItem(twoRow: any): {
  kind: 'song' | 'playlist' | 'album' | 'other'
  song?: DiscoverSong
  playlist?: DiscoverPlaylist
  album?: DiscoverAlbum
} {
  const nav = twoRow?.navigationEndpoint
  const title = textOf(twoRow?.title)
  const subtitle = textOf(twoRow?.subtitle)
  const img = pickThumb(twoRow?.thumbnailRenderer?.musicThumbnailRenderer?.thumbnail?.thumbnails)
  const videoId = nav?.watchEndpoint?.videoId
  const browseId = String(nav?.browseEndpoint?.browseId || '')
  const watchPlaylistId = String(nav?.watchEndpoint?.playlistId || '')

  if (videoId) {
    const singer = subtitle.split('•')[0]?.trim() || subtitle
    const song = makeYtmSong({ videoId, name: title, singer, img })
    return song ? { kind: 'song', song } : { kind: 'other' }
  }
  if (browseId.startsWith('MPRE')) {
    const parts = subtitle.split('•').map((s) => s.trim()).filter(Boolean)
    const singer = parts.length > 1 ? parts.slice(1).join('、') : subtitle
    if (!title) return { kind: 'other' }
    return {
      kind: 'album',
      album: {
        id: browseId,
        name: title,
        singer,
        img,
        source: 'ytm',
      },
    }
  }
  const plId = browseId.startsWith('VL') ? browseId.slice(2) : (watchPlaylistId || browseId)
  if (plId && title) {
    return {
      kind: 'playlist',
      playlist: {
        id: plId,
        name: title,
        author: subtitle || 'YouTube Music',
        img,
        source: 'ytm',
      },
    }
  }
  return { kind: 'other' }
}

export async function fetchYtmHome(): Promise<{ songs: DiscoverSong[]; playlists: DiscoverPlaylist[] }> {
  const json = await postYtm('browse', { browseId: 'FEmusic_home' })
  const songs: DiscoverSong[] = []
  const playlists: DiscoverPlaylist[] = []

  for (const sec of getBrowseSections(json)) {
    const shelf = sec?.musicCarouselShelfRenderer || sec?.musicShelfRenderer
    if (!shelf) continue
    for (const item of shelf.contents || []) {
      if (item?.musicResponsiveListItemRenderer) {
        const song = parseResponsiveRowToSong(item.musicResponsiveListItemRenderer)
        if (song) songs.push(song)
      } else if (item?.musicTwoRowItemRenderer) {
        const parsed = parseTwoRowItem(item.musicTwoRowItemRenderer)
        if (parsed.kind === 'song' && parsed.song) songs.push(parsed.song)
        else if (parsed.kind === 'playlist' && parsed.playlist) playlists.push(parsed.playlist)
      }
    }
  }
  return { songs, playlists }
}

export async function fetchYtmExplore(): Promise<{ songs: DiscoverSong[]; albums: DiscoverAlbum[] }> {
  const json = await postYtm('browse', { browseId: 'FEmusic_explore' })
  const songs: DiscoverSong[] = []
  const albums: DiscoverAlbum[] = []

  for (const sec of getBrowseSections(json)) {
    const shelf = sec?.musicCarouselShelfRenderer || sec?.musicShelfRenderer
    if (!shelf) continue
    for (const item of shelf.contents || []) {
      if (item?.musicResponsiveListItemRenderer) {
        const song = parseResponsiveRowToSong(item.musicResponsiveListItemRenderer)
        if (song) songs.push(song)
      } else if (item?.musicTwoRowItemRenderer) {
        const parsed = parseTwoRowItem(item.musicTwoRowItemRenderer)
        if (parsed.kind === 'song' && parsed.song) songs.push(parsed.song)
        else if (parsed.kind === 'album' && parsed.album) albums.push(parsed.album)
      }
    }
  }
  return { songs, albums }
}

export async function fetchYtmMoodCategories(): Promise<DiscoverScene[]> {
  const json = await postYtm('browse', { browseId: 'FEmusic_moods_and_genres' })
  const scenes: DiscoverScene[] = []
  for (const sec of getBrowseSections(json)) {
    const grid = sec?.gridRenderer
    if (!grid) continue
    const group = textOf(grid.header?.gridHeaderRenderer?.title) || 'YouTube Music'
    for (const item of grid.items || []) {
      const btn = item?.musicNavigationButtonRenderer
      if (!btn) continue
      const name = textOf(btn.buttonText).trim()
      const params = String(btn.clickCommand?.browseEndpoint?.params || '').trim()
      if (!name || !params) continue
      scenes.push({
        id: `ytm_mood:${params}`,
        name,
        group,
        source: 'ytm',
      })
    }
  }
  return scenes
}

export async function fetchYtmMoodCategoryPlaylists(params: string): Promise<DiscoverPlaylist[]> {
  const cleanParams = params.replace(/^ytm_mood:/, '')
  const json = await postYtm('browse', {
    browseId: 'FEmusic_moods_and_genres_category',
    params: cleanParams,
  })
  const playlists: DiscoverPlaylist[] = []
  for (const sec of getBrowseSections(json)) {
    const shelf = sec?.musicCarouselShelfRenderer || sec?.musicShelfRenderer
    if (!shelf) continue
    const shelfTitle = textOf(shelf.header?.musicCarouselShelfBasicHeaderRenderer?.title)
    for (const item of shelf.contents || []) {
      if (!item?.musicTwoRowItemRenderer) continue
      const parsed = parseTwoRowItem(item.musicTwoRowItemRenderer)
      if (parsed.kind === 'playlist' && parsed.playlist) {
        if (shelfTitle) parsed.playlist.tag = shelfTitle
        playlists.push(parsed.playlist)
      }
    }
  }
  return playlists
}

export async function fetchYtmPlaylistDetail(id: string, limit = 30): Promise<{
  info: { name: string; img: string; desc: string; author: string }
  list: DiscoverSong[]
}> {
  const browseId = id.startsWith('VL') || id.startsWith('MPRE') ? id : `VL${id}`
  const json = await postYtm('browse', { browseId })
  const header =
    json?.contents?.twoColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents?.[0]
      ?.musicResponsiveHeaderRenderer ||
    json?.header?.musicDetailHeaderRenderer ||
    {}

  const info = {
    name: textOf(header.title) || 'YouTube Music 歌单',
    img: pickThumb(header.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails),
    desc: textOf(header.description?.musicDescriptionShelfRenderer?.description) || '',
    author: textOf(header.straplineTextOne) || textOf(header.subtitle) || 'YouTube Music',
  }

  const list: DiscoverSong[] = []
  for (const sec of getBrowseSections(json)) {
    const shelf = sec?.musicPlaylistShelfRenderer || sec?.musicShelfRenderer
    if (!shelf) continue
    for (const item of shelf.contents || []) {
      if (!item?.musicResponsiveListItemRenderer) continue
      const song = parseResponsiveRowToSong(item.musicResponsiveListItemRenderer)
      if (song) {
        if (browseId.startsWith('MPRE')) {
          if ((!song.singer || song.singer === '未知歌手') && info.author && info.author !== 'YouTube Music') song.singer = info.author
          if (!song.albumName && info.name) song.albumName = info.name
          if (!song.img && info.img) song.img = info.img
        }
        list.push(song)
        if (list.length >= limit) break
      }
    }
    if (list.length >= limit) break
  }

  return { info, list }
}

export async function searchYtmVideoId(name: string, singer?: string): Promise<string | null> {
  const query = [name, singer].filter(Boolean).join(' ').trim()
  if (!query) return null
  const json = await postYtm('search', {
    query,
    params: 'EgWKAQIIAWoKEAMQBBAJEAoQBQ%3D%3D',
  })
  for (const sec of getBrowseSections(json)) {
    const shelf = sec?.musicShelfRenderer
    if (!shelf) continue
    for (const item of shelf.contents || []) {
      const resp = item?.musicResponsiveListItemRenderer
      if (!resp) continue
      const song = parseResponsiveRowToSong(resp)
      if (song?.songId) return String(song.songId)
    }
  }
  return null
}

export async function fetchYtmRadioByVideoId(videoId: string, limit = 30): Promise<DiscoverSong[]> {
  if (!videoId) return []
  const json = await postYtm('next', {
    enablePersistentPlaylistPanel: true,
    isAudioOnly: true,
    tunerSettingValue: 'AUTOMIX_SETTING_NORMAL',
    videoId,
    playlistId: `RDAMVM${videoId}`,
  })
  const tabs =
    json?.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer?.watchNextTabbedResultsRenderer?.tabs || []
  const contents =
    tabs[0]?.tabRenderer?.content?.musicQueueRenderer?.content?.playlistPanelRenderer?.contents || []

  const songs: DiscoverSong[] = []
  for (const entry of contents) {
    const v = entry?.playlistPanelVideoRenderer
    if (!v?.videoId) continue
    const title = textOf(v.title)
    const byline = textOf(v.longBylineText)
    const parts = byline.split('•').map((s) => s.trim()).filter(Boolean)
    const singer = parts[0] || textOf(v.shortBylineText)
    const albumName = parts[1] || ''
    const interval = textOf(v.lengthText)
    const img = pickThumb(v.thumbnail?.thumbnails)
    const song = makeYtmSong({
      videoId: v.videoId,
      name: title,
      singer,
      albumName,
      interval,
      img,
    })
    if (song) {
      songs.push(song)
      if (songs.length >= limit) break
    }
  }
  return songs
}

export async function fetchYtmSceneTracks(sceneId: string, limit = 20): Promise<DiscoverSong[]> {
  const playlists = await fetchYtmMoodCategoryPlaylists(sceneId)
  if (!playlists.length) return []
  const detail = await fetchYtmPlaylistDetail(playlists[0].id, limit)
  return detail.list
}

export async function fetchYtmToplists(country = 'ZZ'): Promise<DiscoverToplist[]> {
  if (!(await isYtmAvailable())) return []
  const json = await postYtm('browse', {
    browseId: 'FEmusic_charts',
    formData: { selectedValues: [String(country || 'ZZ').toUpperCase()] },
  })
  const out: DiscoverToplist[] = []
  const seen = new Set<string>()
  for (const sec of getBrowseSections(json)) {
    const shelf = sec?.musicCarouselShelfRenderer || sec?.musicShelfRenderer
    if (!shelf) continue
    for (const item of shelf.contents || []) {
      if (item?.musicTwoRowItemRenderer) {
        const parsed = parseTwoRowItem(item.musicTwoRowItemRenderer)
        if (parsed.kind === 'playlist' && parsed.playlist && !seen.has(parsed.playlist.id)) {
          seen.add(parsed.playlist.id)
          out.push({
            id: parsed.playlist.id,
            name: parsed.playlist.name,
            img: parsed.playlist.img,
            updateFrequency: '每周更新',
            tracks: [],
            source: 'ytm',
          })
        }
      }
    }
  }
  return out
}

export async function fetchYtmMvs(limit = 20): Promise<DiscoverMv[]> {
  if (!(await isYtmAvailable())) return []
  const json = await postYtm('browse', { browseId: 'FEmusic_explore' })
  const out: DiscoverMv[] = []
  const seen = new Set<string>()
  for (const sec of getBrowseSections(json)) {
    const shelf = sec?.musicCarouselShelfRenderer || sec?.musicShelfRenderer
    if (!shelf) continue
    for (const item of shelf.contents || []) {
      const twoRow = item?.musicTwoRowItemRenderer
      if (!twoRow) continue
      const videoId = String(twoRow?.navigationEndpoint?.watchEndpoint?.videoId || '').trim()
      const name = textOf(twoRow?.title).trim()
      if (!videoId || !name || seen.has(videoId)) continue
      seen.add(videoId)
      const subtitle = textOf(twoRow?.subtitle)
      const artist = subtitle.split('•')[0]?.trim() || subtitle
      const img = pickThumb(twoRow?.thumbnailRenderer?.musicThumbnailRenderer?.thumbnail?.thumbnails)
      out.push({
        id: videoId,
        name,
        artist,
        img,
        source: 'ytm',
      })
      if (out.length >= limit) return out
    }
  }
  return out
}
