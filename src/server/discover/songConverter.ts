import * as OpenCC from 'opencc-js'
import musicSdkRaw from '@/modules/utils/musicSdk/index.js'
import { normalizeSongName, VERSION_SUFFIX_RE } from '@/server/utils/songVersion'
import { PLAYABLE_SOURCES, type DiscoverSong, type PlayableSourceId } from './types'

const musicSdk = musicSdkRaw as any

export const DEFAULT_CONVERT_ORDER: PlayableSourceId[] = ['tx', 'wy', 'kw', 'kg', 'mg']

const CONVERT_CACHE_TTL = 6 * 60 * 60 * 1000
const CONVERT_CACHE_MAX = 500
const convertCache = new Map<string, { expires: number; value: DiscoverSong | null }>()

export function normalizeConvertOrder(order?: unknown): PlayableSourceId[] {
  const list = Array.isArray(order)
    ? order
    : (typeof order === 'string' ? order.split(',').map((s) => s.trim()) : [])
  const valid = list.filter((s): s is PlayableSourceId =>
    (PLAYABLE_SOURCES as readonly string[]).includes(s)
  )
  const seen = new Set(valid)
  for (const src of DEFAULT_CONVERT_ORDER) {
    if (!seen.has(src)) valid.push(src)
  }
  return valid
}

export function isPlayableSource(source: unknown): source is PlayableSourceId {
  return (PLAYABLE_SOURCES as readonly string[]).includes(String(source || ''))
}

function parseDurationSec(interval: unknown): number {
  if (typeof interval === 'number') return Number.isFinite(interval) ? interval : 0
  const text = String(interval || '').trim()
  if (!text) return 0
  const parts = text.split(':').map(Number)
  if (!parts.length || parts.some(Number.isNaN)) return 0
  return parts.reduce((acc, p) => acc * 60 + p, 0)
}

const t2sConverter = OpenCC.Converter({ from: 't', to: 'cn' })

function toSimplifiedChinese(text: string): string {
  return text ? t2sConverter(text) : ''
}

function compactText(value: unknown): string {
  return toSimplifiedChinese(String(value ?? '').normalize('NFKC'))
    .toLowerCase()
    .replace(/[（(\[【].*?[）)\]】]/g, '')
    .replace(/[\s·・,，.。!！?？:：;；'"‘’“”《》<>\-_/\\]/g, '')
}

function splitArtists(singer: unknown): string[] {
  return toSimplifiedChinese(String(singer ?? '').normalize('NFKC'))
    .toLowerCase()
    .split(/[、,，/&／|;；]+|\s+(?:feat\.?|ft\.?|和)\s+/i)
    .map((s) => s.replace(/[\s·・.。!！?？'"‘’“”\-_]/g, '').trim())
    .filter(Boolean)
}

function artistMatchScore(a: unknown, b: unknown): number {
  const left = splitArtists(a)
  const right = splitArtists(b)
  if (!left.length || !right.length) return 0
  if (left[0] === right[0]) return 10
  if (left.some((x) => right.some((y) => x === y || (x.length >= 2 && y.length >= 2 && (x.includes(y) || y.includes(x)))))) {
    return 6
  }
  return -1
}

function buildSearchTitle(rawName: unknown, rawSinger: unknown): string {
  let title = toSimplifiedChinese(String(rawName || '').normalize('NFKC'))
    .replace(/[（(\[【].*?[）)\]】]/g, ' ')
    .replace(/\s+(?:feat\.?|ft\.?|with)\s+.+$/i, '')
    .replace(/\s+\/\s+(?:THE FIRST TAKE|LIVE|ACOUSTIC|REMIX).*$/i, '')
    .trim()
  const lead = splitArtists(rawSinger)[0] || ''
  if (lead) {
    const sepIdx = title.indexOf(' - ')
    if (sepIdx > 0) {
      const prefix = toSimplifiedChinese(title.slice(0, sepIdx)).toLowerCase().replace(/[\s·・.。!！?？'"‘’“”\-_]/g, '')
      if (prefix === lead || prefix.includes(lead) || lead.includes(prefix)) {
        title = title.slice(sepIdx + 3).trim()
      }
    }
  }
  return title.replace(/\s+/g, ' ').trim()
}

function scoreCandidate(candidate: any, target: DiscoverSong, allowRelaxedArtist = false): number {
  if (!candidate?.name || !candidate?.source) return -1
  const targetTitle = compactText(normalizeSongName(buildSearchTitle(target.name, target.singer) || target.name))
  const candTitle = compactText(normalizeSongName(candidate.name))
  if (!targetTitle || !candTitle) return -1

  // Reject live/remix/instrumental variants unless the original itself is one.
  const targetIsVariant = VERSION_SUFFIX_RE.test(String(target.name || ''))
  const candIsVariant = VERSION_SUFFIX_RE.test(String(candidate.name || ''))
  if (candIsVariant && !targetIsVariant) return -1

  let titleScore = 0
  if (candTitle === targetTitle) titleScore = 20
  else if (candTitle.includes(targetTitle) || targetTitle.includes(candTitle)) titleScore = 10
  else return -1

  const targetSec = parseDurationSec(target.interval)
  const candSec = parseDurationSec(candidate.interval)
  let durationScore = 0
  if (targetSec > 0 && candSec > 0) {
    const diff = Math.abs(targetSec - candSec)
    if (diff > 10) return -1
    durationScore = 10 - diff
  }

  let singerScore = artistMatchScore(candidate.singer, target.singer)
  if (singerScore < 0) {
    // Fallback: if title is an exact match and duration matches within 5s, allow cross-language artist differences (e.g. Joey Yung vs 容祖儿)
    if (allowRelaxedArtist && titleScore === 20 && targetSec > 0 && candSec > 0 && Math.abs(targetSec - candSec) <= 5) {
      singerScore = 0
    } else {
      return -1
    }
  }

  const sameAlbum = target.albumName && candidate.albumName &&
    compactText(target.albumName) === compactText(candidate.albumName)

  return titleScore + singerScore + durationScore + (sameAlbum ? 3 : 0)
}

/** Normalize a raw musicSdk / provider track into lxserver's native song format. */
export function normalizePlayableSong(raw: any, sourceOverride?: PlayableSourceId): DiscoverSong | null {
  if (!raw || !raw.name) return null
  const source = (sourceOverride || raw.source) as string
  if (!isPlayableSource(source)) return null

  const meta = { ...(raw.meta || {}) }
  let songId = meta.songId || raw.songId || raw.songmid || raw.id
  if (source === 'tx' && raw.songmid) songId = raw.songmid
  if (!songId && source === 'kg') songId = raw.hash
  if (!songId && source === 'mg') songId = raw.copyrightId
  if (!songId) return null

  const cleanId = String(songId).startsWith(`${source}_`) ? String(songId) : `${source}_${songId}`
  const img = raw.img || meta.picUrl || raw.picUrl || raw.albumImg || ''
  const albumName = raw.albumName || meta.albumName || ''

  return {
    ...raw,
    id: cleanId,
    source,
    name: String(raw.name),
    singer: String(raw.singer || ''),
    albumName,
    interval: raw.interval || '',
    img,
    meta: {
      ...meta,
      songId: String(songId).replace(new RegExp(`^${source}_`), ''),
      albumName,
      picUrl: img,
      qualitys: meta.qualitys || raw.qualitys || raw.types,
      _qualitys: meta._qualitys || raw._qualitys || raw._types,
      albumId: meta.albumId || raw.albumId,
      ...(source === 'kg' ? { hash: meta.hash || raw.hash } : {}),
      ...(source === 'tx' ? {
        strMediaMid: meta.strMediaMid || raw.strMediaMid || raw.mediaMid,
        id: meta.id || raw.songId || raw.id,
        albumMid: meta.albumMid || raw.albumMid,
      } : {}),
      ...(source === 'mg' ? {
        copyrightId: meta.copyrightId || raw.copyrightId || songId,
      } : {}),
    },
  }
}

async function searchPlatform(source: PlayableSourceId, keyword: string): Promise<DiscoverSong[]> {
  const api = musicSdk?.[source]?.musicSearch
  if (!api?.search) return []
  try {
    const res = await Promise.race([
      api.search(keyword, 1, 10),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('search timeout')), 4500)),
    ])
    return (res?.list || [])
      .map((item: any) => normalizePlayableSong(item, source))
      .filter((s: DiscoverSong | null): s is DiscoverSong => s !== null)
  } catch {
    return []
  }
}

export async function convertSongToPlayable(
  song: DiscoverSong,
  order: PlayableSourceId[] = DEFAULT_CONVERT_ORDER,
  attachAlternates = true,
  skipCache = false
): Promise<DiscoverSong | null> {
  if (isPlayableSource(song.source) && !song.needsConvert) {
    return normalizePlayableSong(song, song.source)
  }
  const sources = normalizeConvertOrder(order)
  const cacheKey = `${song.name}||${song.singer}||${song.interval || ''}||${sources.join(',')}`
  if (!skipCache) {
    const hit = convertCache.get(cacheKey)
    if (hit && hit.expires > Date.now()) {
      return hit.value
    }
  }

  const leadSinger = splitArtists(song.singer)[0] || toSimplifiedChinese(String(song.singer || '').normalize('NFKC'))
  const cleanTitle = buildSearchTitle(song.name, song.singer)
  const keyword = `${cleanTitle} ${leadSinger}`.trim()
  if (!keyword) return null

  // Search up to top 3 configured platforms in parallel first, then remaining if needed
  const primaryBatch = sources.slice(0, 3)
  const secondaryBatch = sources.slice(3)

  const collectMatches = async (batch: PlayableSourceId[], query: string, allowRelaxedArtist = false) => {
    const results = await Promise.all(batch.map((src) => searchPlatform(src, query)))
    const bestPerSource: DiscoverSong[] = []
    for (let i = 0; i < batch.length; i++) {
      const candidates = results[i]
      let best: DiscoverSong | null = null
      let bestScore = -1
      for (const cand of candidates) {
        const sc = scoreCandidate(cand, song, allowRelaxedArtist)
        if (sc > bestScore) {
          bestScore = sc
          best = cand
        }
      }
      if (best) bestPerSource.push(best)
    }
    return bestPerSource
  }

  let matched = await collectMatches(primaryBatch, keyword)
  if (!matched.length && secondaryBatch.length) {
    matched = await collectMatches(secondaryBatch, keyword)
  } else if (attachAlternates && matched.length < 2 && secondaryBatch.length) {
    matched = [...matched, ...(await collectMatches(secondaryBatch, keyword))]
  }

  // Fallback: title-only search when artist name differs across platforms (e.g. romanized/English vs Chinese)
  if (!matched.length && cleanTitle.length >= 2 && cleanTitle !== keyword) {
    matched = await collectMatches(primaryBatch, cleanTitle, true)
    if (!matched.length && secondaryBatch.length) {
      matched = await collectMatches(secondaryBatch, cleanTitle, true)
    }
  }

  let converted: DiscoverSong | null = null
  if (matched.length) {
    const primary = { ...matched[0] }
    primary._discoverSource = song._discoverSource || song.source
    if (song._recommendEngine) primary._recommendEngine = song._recommendEngine
    if (song.reason) primary.reason = song.reason
    const qishuiTrackId = song.meta?.qishuiTrackId || (song.source === 'qishui' ? String(song.songId || song.id || '').replace(/^qishui_/, '') : '')
    if (qishuiTrackId) {
      primary.meta = { ...(primary.meta || {}), qishuiTrackId }
    }
    if (!primary.img && song.img) {
      primary.img = song.img
      if (primary.meta) primary.meta.picUrl = song.img
    }
    if (attachAlternates && matched.length > 1) {
      primary._alternates = matched.slice(1)
    }
    converted = primary
  }

  if (convertCache.size >= CONVERT_CACHE_MAX) {
    const oldest = convertCache.keys().next().value
    if (oldest) convertCache.delete(oldest)
  }
  convertCache.set(cacheKey, {
    expires: Date.now() + (converted ? CONVERT_CACHE_TTL : 60_000),
    value: converted,
  })
  return converted
}

export async function convertSongsBatch(
  songs: DiscoverSong[],
  order: PlayableSourceId[] = DEFAULT_CONVERT_ORDER,
  concurrency = 5,
  maxItems = 30
): Promise<DiscoverSong[]> {
  const slice = songs.slice(0, maxItems)
  const out: Array<DiscoverSong | null> = new Array(slice.length).fill(null)
  let cursor = 0

  const worker = async () => {
    while (cursor < slice.length) {
      const idx = cursor++
      const item = slice[idx]
      if (!item) continue
      if (isPlayableSource(item.source) && !item.needsConvert) {
        out[idx] = normalizePlayableSong(item, item.source)
      } else {
        out[idx] = await convertSongToPlayable(item, order, true)
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, slice.length || 1) }, worker))
  return out.filter((s): s is DiscoverSong => s !== null)
}

export async function convertSongsBatchKeepFailed(
  songs: DiscoverSong[],
  order: PlayableSourceId[] = DEFAULT_CONVERT_ORDER,
  concurrency = 5,
  maxItems = 30
): Promise<DiscoverSong[]> {
  const slice = songs.slice(0, maxItems)
  const out: DiscoverSong[] = new Array(slice.length)
  let cursor = 0

  const worker = async () => {
    while (cursor < slice.length) {
      const idx = cursor++
      const item = slice[idx]
      if (!item) continue
      if (isPlayableSource(item.source) && !item.needsConvert) {
        out[idx] = normalizePlayableSong(item, item.source) || item
      } else {
        const converted = await convertSongToPlayable(item, order, true)
        out[idx] = converted || { ...item, needsConvert: true, _convertFailed: true } as any
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, slice.length || 1) }, worker))
  return out.filter(Boolean)
}
