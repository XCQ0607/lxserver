import { getProxyAgent } from '../../modules/utils/proxy.js'
import { VERSION_SUFFIX_RE } from '../utils/songVersion.js'

// @ts-ignore
const needle = require('needle')

export interface LyricPayload {
  lyric: string
  tlyric: string
  rlyric: string
  lxlyric: string
  _lyricSource?: string
}

const LYRIC_CACHE = new Map<string, { expires: number; value: LyricPayload | null }>()
const CACHE_TTL_MS = 10 * 60 * 1000
const REQUEST_TIMEOUT_MS = 8000

function parseDurationSeconds(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value > 10000 ? Math.round(value / 1000) : Math.round(value)
  }
  const str = String(value || '').trim()
  if (!str) return 0
  if (/^\d+$/.test(str)) {
    const n = Number(str)
    return n > 10000 ? Math.round(n / 1000) : n
  }
  const parts = str.split(':').map(Number)
  if (parts.length >= 2 && parts.every((n) => Number.isFinite(n) && n >= 0)) {
    return parts.reduce((acc, v) => acc * 60 + v, 0)
  }
  return 0
}

function formatLrcTime(ms: number): string {
  const safe = Math.max(0, Math.round(ms))
  const min = Math.floor(safe / 60000)
  const sec = Math.floor((safe % 60000) / 1000)
  const cs = Math.floor((safe % 1000) / 10)
  return `[${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(cs).padStart(2, '0')}]`
}

function normalizeText(s?: string): string {
  return String(s || '').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase()
}

function hasNonAsciiScript(s?: string): boolean {
  return /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(String(s || ''))
}

function isArtistCompatible(candidateArtist?: string, targetArtist?: string, exactTitle = false): boolean {
  const t = normalizeText(targetArtist)
  if (!t || t === '未知歌手' || t === 'unknown') return true
  const c = normalizeText(candidateArtist)
  if (!c) return false
  if (c.includes(t) || t.includes(c)) return true
  if (exactTitle && hasNonAsciiScript(targetArtist) !== hasNonAsciiScript(candidateArtist)) {
    return true
  }
  return false
}

async function httpJson(method: 'get' | 'post', url: string, body?: any, headers: Record<string, string> = {}): Promise<any> {
  const agent = await getProxyAgent(url, 'app')
  const opts: any = {
    agent,
    follow_max: 3,
    open_timeout: REQUEST_TIMEOUT_MS,
    response_timeout: REQUEST_TIMEOUT_MS,
    headers: {
      'User-Agent': 'lxserver/2.2.2 (https://github.com/XCQ0607/lxserver)',
      ...headers,
    },
  }
  if (method === 'post') {
    opts.json = true
  }
  const resp = method === 'post'
    ? await needle('post', url, body || {}, opts)
    : await needle('get', url, opts)
  if (resp.statusCode && resp.statusCode >= 400) {
    throw new Error(`HTTP ${resp.statusCode}`)
  }
  return typeof resp.body === 'string' ? JSON.parse(resp.body) : resp.body
}

async function fetchYtmLyric(videoId: string): Promise<string> {
  if (!videoId) return ''
  const context = {
    client: {
      clientName: 'WEB_REMIX',
      clientVersion: '1.20250101.01.00',
      hl: 'zh-CN',
      gl: 'US',
    },
  }
  const nextData = await httpJson('post', 'https://music.youtube.com/youtubei/v1/next?prettyPrint=false', {
    context,
    videoId,
  })
  const tabs = nextData?.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer?.watchNextTabbedResultsRenderer?.tabs
  if (!Array.isArray(tabs)) return ''
  let browseId = ''
  for (const tab of tabs) {
    const renderer = tab?.tabRenderer
    const ep = renderer?.endpoint?.browseEndpoint
    if (ep?.browseId && String(ep.browseId).startsWith('MPLYt')) {
      browseId = ep.browseId
      break
    }
  }
  if (!browseId) return ''

  const browseData = await httpJson('post', 'https://music.youtube.com/youtubei/v1/browse?prettyPrint=false', {
    context,
    browseId,
  })

  // Timed lyrics (if available)
  const timedLines =
    browseData?.contents?.elementRenderer?.newElement?.type?.componentType?.model?.timedLyricsModel?.lyricsData?.timedLyricsData
  if (Array.isArray(timedLines) && timedLines.length > 0) {
    const lines = timedLines
      .map((line: any) => {
        const text = String(line?.lyricLine || '').trim()
        const startMs = Number(line?.cueRange?.startTimeMilliseconds)
        if (!text) return ''
        return Number.isFinite(startMs) ? `${formatLrcTime(startMs)}${text}` : text
      })
      .filter(Boolean)
    if (lines.length > 0) return lines.join('\n')
  }

  // Plain lyrics fallback
  const sectionContents = browseData?.contents?.sectionListRenderer?.contents
  if (Array.isArray(sectionContents)) {
    for (const sec of sectionContents) {
      const runs = sec?.musicDescriptionShelfRenderer?.description?.runs
      if (Array.isArray(runs)) {
        const text = runs.map((r: any) => r?.text || '').join('').trim()
        if (text) return text
      }
    }
  }
  return ''
}

function extractJsonObject(text: string, startIndex: number): string {
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = startIndex; i < text.length; i++) {
    const ch = text[i]
    if (escaped) {
      escaped = false
      continue
    }
    if (ch === '\\' && inString) {
      escaped = true
      continue
    }
    if (ch === '"') {
      inString = !inString
      continue
    }
    if (inString) continue
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return text.slice(startIndex, i + 1)
    }
  }
  return ''
}

async function fetchQishuiLyric(songId: string): Promise<string> {
  if (!songId) return ''
  try {
    const shareUrl = `https://music.douyin.com/qishui/share/track?track_id=${encodeURIComponent(songId)}`
    const agent = await getProxyAgent(shareUrl, 'app')
    const resp = await needle('get', shareUrl, {
      agent,
      follow_max: 3,
      open_timeout: REQUEST_TIMEOUT_MS,
      response_timeout: REQUEST_TIMEOUT_MS,
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36' },
    })
    const html = typeof resp.body === 'string' ? resp.body : String(resp.body || '')
    const marker = '_ROUTER_DATA ='
    const idx = html.indexOf(marker)
    if (idx !== -1) {
      const jsonStart = html.indexOf('{', idx)
      if (jsonStart !== -1) {
        const rawJson = extractJsonObject(html, jsonStart)
        const parsed = rawJson ? JSON.parse(rawJson) : null
        const trackPage = parsed?.loaderData?.track_page || parsed?.loaderData?.['track/page'] || {}
        const sentences = trackPage?.audioWithLyricsOption?.lyrics?.sentences
        if (Array.isArray(sentences) && sentences.length > 0) {
          const lines = sentences
            .map((s: any) => {
              const text = String(s?.text || '').trim()
              const startMs = Number(s?.startMs ?? s?.start_ms)
              if (!text) return ''
              return Number.isFinite(startMs) ? `${formatLrcTime(startMs)}${text}` : text
            })
            .filter(Boolean)
          if (lines.length > 0) return lines.join('\n')
        }
      }
    }
  } catch {
    // Fall through to LRCLIB
  }
  return ''
}

const VARIANT_TAG_RE = /(?:^|[\s（(\[【\-_/])(live|remix|cover|instrumental|acoustic|karaoke|sped\s*up|slowed|reverb|dj|demo|off\s*vocal|伴奏|纯音乐|现场|翻唱|消音)(?:$|[\s）)\]】\-_/])/i

function hasVariantMismatch(targetTitle: string, candidateTitle: string, candidateAlbum = ''): boolean {
  const targetIsVariant = VERSION_SUFFIX_RE.test(targetTitle) || VARIANT_TAG_RE.test(targetTitle)
  if (targetIsVariant) return false
  return VERSION_SUFFIX_RE.test(candidateTitle) || VARIANT_TAG_RE.test(candidateTitle) || VARIANT_TAG_RE.test(candidateAlbum)
}

function pickLrclibBest(items: any[], name: string, singer: string, albumName: string, durationSec: number): string {
  if (!Array.isArray(items) || items.length === 0) return ''
  const targetTitle = normalizeText(name)
  const targetAlbum = normalizeText(albumName)
  const scored = items
    .map((item) => {
      if (item?.instrumental === true) return null
      const lrc = String(item?.syncedLyrics || item?.plainLyrics || '').trim()
      if (!lrc) return null
      const rawItemTitle = String(item?.trackName || item?.name || '')
      const rawItemAlbum = String(item?.albumName || '')
      if (hasVariantMismatch(name, rawItemTitle, rawItemAlbum)) return null
      const itemTitle = normalizeText(rawItemTitle)
      if (!itemTitle || (!itemTitle.includes(targetTitle) && !targetTitle.includes(itemTitle))) return null
      const exactTitle = itemTitle === targetTitle
      if (!isArtistCompatible(item?.artistName, singer, exactTitle)) return null
      const itemDur = Number(item?.duration || 0)
      if (durationSec > 0 && itemDur > 0 && Math.abs(itemDur - durationSec) > 8) return null
      let score = 0
      if (item?.syncedLyrics) score += 100
      if (exactTitle) score += 20
      if (targetAlbum && normalizeText(rawItemAlbum) === targetAlbum) score += 15
      if (durationSec > 0 && itemDur > 0) score += Math.max(0, 10 - Math.abs(itemDur - durationSec))
      return { lrc, score }
    })
    .filter((x): x is { lrc: string; score: number } => Boolean(x))
    .sort((a, b) => b.score - a.score)

  return scored[0]?.lrc || ''
}

async function fetchLrclibLyric(name: string, singer: string, albumName: string, durationSec: number): Promise<string> {
  const cleanName = String(name || '').trim()
  if (!cleanName) return ''
  const cleanSinger = String(singer || '').replace(/^(未知歌手|unknown)$/i, '').trim()

  // 1. Exact /api/get when name, singer, and duration are all known
  if (cleanSinger && durationSec > 0) {
    try {
      const params = new URLSearchParams({
        track_name: cleanName,
        artist_name: cleanSinger,
        duration: String(durationSec),
      })
      if (albumName) params.set('album_name', albumName)
      const exact = await httpJson('get', `https://lrclib.net/api/get?${params.toString()}`)
      const lrc = exact?.instrumental === true ? '' : String(exact?.syncedLyrics || exact?.plainLyrics || '').trim()
      if (lrc && !hasVariantMismatch(cleanName, String(exact?.trackName || ''), String(exact?.albumName || ''))) return lrc
    } catch {
      // Fall through to search
    }
  }

  // 2. /api/search with track_name + artist_name
  if (cleanSinger) {
    try {
      const params = new URLSearchParams({ track_name: cleanName, artist_name: cleanSinger })
      const list = await httpJson('get', `https://lrclib.net/api/search?${params.toString()}`)
      const hit = pickLrclibBest(list, cleanName, cleanSinger, albumName, durationSec)
      if (hit) return hit
    } catch {
      // Fall through to title-only search
    }
  }

  // 3. /api/search with track_name only (handles cross-language artist like 李志 <-> Li Zhi)
  try {
    const params = new URLSearchParams({ track_name: cleanName })
    const list = await httpJson('get', `https://lrclib.net/api/search?${params.toString()}`)
    const hit = pickLrclibBest(list, cleanName, cleanSinger, albumName, durationSec)
    if (hit) return hit
  } catch {
    // ignore
  }
  return ''
}

const LYRICSPLUS_MIRRORS = [
  'https://lyricsplus.binimum.org',
  'https://lyricsplus-seven.vercel.app',
  'https://lyricsplus.prjktla.workers.dev',
]

async function fetchLyricsPlusLyric(name: string, singer: string, albumName: string, durationSec: number): Promise<string> {
  const cleanName = String(name || '').trim()
  if (!cleanName) return ''
  const cleanSinger = String(singer || '').replace(/^(未知歌手|unknown)$/i, '').trim()
  if (!cleanSinger) return ''

  const params = new URLSearchParams({
    title: cleanName,
    artist: cleanSinger,
    source: 'apple,lyricsplus,musixmatch,spotify',
  })
  if (albumName) params.set('album', albumName)
  if (durationSec > 0) params.set('duration', String(durationSec))

  for (const base of LYRICSPLUS_MIRRORS) {
    try {
      const data = await httpJson('get', `${base}/v2/lyrics/get?${params.toString()}`)
      const rows = Array.isArray(data?.lyrics) ? data.lyrics : []
      if (!rows.length) continue
      const metaArtist = String(data?.metadata?.artist || '')
      const metaTitle = String(data?.metadata?.title || '')
      const metaAlbum = String(data?.metadata?.album || '')
      if (metaTitle && hasVariantMismatch(cleanName, metaTitle, metaAlbum)) {
        continue
      }
      if (metaTitle && !normalizeText(metaTitle).includes(normalizeText(cleanName)) && !normalizeText(cleanName).includes(normalizeText(metaTitle))) {
        continue
      }
      if (metaArtist && !isArtistCompatible(metaArtist, cleanSinger, true)) {
        continue
      }
      const metaDur = parseDurationSeconds(data?.metadata?.totalDuration)
      if (durationSec > 0 && metaDur > 0 && Math.abs(metaDur - durationSec) > 8) {
        continue
      }
      const lines = rows
        .map((row: any) => {
          const text = String(row?.text || '').trim()
          const startMs = Number(row?.time)
          if (!text) return ''
          return Number.isFinite(startMs) && startMs >= 0 ? `${formatLrcTime(startMs)}${text}` : text
        })
        .filter(Boolean)
      if (lines.length > 0) return lines.join('\n')
    } catch {
      // Try next mirror
    }
  }
  return ''
}

async function fetchDomesticSdkLyric(name: string, singer: string, durationSec: number): Promise<LyricPayload | null> {
  const cleanName = String(name || '').trim()
  if (!cleanName) return null
  const cleanSinger = String(singer || '').replace(/^(未知歌手|unknown)$/i, '').trim()
  const keyword = cleanSinger ? `${cleanName} ${cleanSinger}` : cleanName
  let musicSdk: any
  try {
    const mod = require('../../modules/utils/musicSdk/index.js')
    musicSdk = mod?.default || mod
  } catch {
    return null
  }
  if (!musicSdk) return null

  const order = ['wy', 'tx', 'kg', 'kw', 'mg']
  for (const src of order) {
    try {
      const sdk = musicSdk[src]
      if (!sdk?.musicSearch?.search || !sdk?.getLyric) continue
      const searchRes = await sdk.musicSearch.search(keyword, 1, 5)
      const list = Array.isArray(searchRes) ? searchRes : searchRes?.list || []
      const targetTitle = normalizeText(cleanName)
      const hit = list.find((item: any) => {
        const rawTitle = String(item?.name || '')
        if (hasVariantMismatch(cleanName, rawTitle, String(item?.albumName || ''))) return false
        const itemTitle = normalizeText(rawTitle)
        if (!itemTitle || (!itemTitle.includes(targetTitle) && !targetTitle.includes(itemTitle))) return false
        const exactTitle = itemTitle === targetTitle
        if (!isArtistCompatible(item?.singer, cleanSinger, exactTitle)) return false
        const itemDur = parseDurationSeconds(item?.interval)
        if (durationSec > 0 && itemDur > 0 && Math.abs(itemDur - durationSec) > 5) return false
        return true
      })
      if (!hit) continue
      const req = sdk.getLyric(hit)
      const res = await (req?.promise || req)
      const lrc = String(res?.lyric || res?.lrc || '').trim()
      if (lrc) {
        return {
          lyric: lrc,
          tlyric: String(res?.tlyric || ''),
          rlyric: String(res?.rlyric || ''),
          lxlyric: String(res?.lxlyric || ''),
          _lyricSource: `domestic:${src}`,
        }
      }
    } catch {
      // Try next domestic source
    }
  }
  return null
}

export async function fetchExtendedLyric(song: any): Promise<LyricPayload | null> {
  if (!song || typeof song !== 'object') return null
  const source = String(song.source || song.meta?.source || '').trim().toLowerCase()
  let songmid = String(song.songmid || song.songId || song.id || song.meta?.songmid || song.meta?.songId || '').trim()
  if (source && songmid.startsWith(`${source}_`)) songmid = songmid.slice(source.length + 1)

  const name = String(song.name || song.songname || song.meta?.songName || '').trim()
  const singer = String(song.singer || song.singername || song.meta?.singerName || '').trim()
  const albumName = String(song.albumName || song.album || song.meta?.albumName || '').trim()
  const durationSec = parseDurationSeconds(song.interval || song.duration || song.meta?.interval)

  const cacheKey = `${source}:${songmid}:${name}:${singer}:${durationSec}`
  const cached = LYRIC_CACHE.get(cacheKey)
  if (cached && cached.expires > Date.now()) return cached.value

  let lyric = ''
  let lyricSource = ''
  if (source === 'ytm' && songmid) {
    try { lyric = await fetchYtmLyric(songmid); if (lyric) lyricSource = 'ytm' } catch { /* fallback */ }
  } else if (source === 'qishui' && songmid) {
    try { lyric = await fetchQishuiLyric(songmid); if (lyric) lyricSource = 'qishui' } catch { /* fallback */ }
  }

  if (!lyric && name) {
    lyric = await fetchLyricsPlusLyric(name, singer, albumName, durationSec)
    if (lyric) lyricSource = 'lyricsplus'
  }

  if (!lyric && name) {
    lyric = await fetchLrclibLyric(name, singer, albumName, durationSec)
    if (lyric) lyricSource = 'lrclib'
  }

  let payload: LyricPayload | null = lyric.trim()
    ? { lyric: lyric.trim(), tlyric: '', rlyric: '', lxlyric: '', _lyricSource: lyricSource }
    : null

  if (!payload && name) {
    payload = await fetchDomesticSdkLyric(name, singer, durationSec)
  }

  LYRIC_CACHE.set(cacheKey, { expires: Date.now() + CACHE_TTL_MS, value: payload })
  return payload
}
