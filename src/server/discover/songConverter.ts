import * as OpenCC from 'opencc-js'
import musicSdkRaw from '@/modules/utils/musicSdk/index.js'
import { normalizeSongName, VERSION_SUFFIX_RE } from '@/server/utils/songVersion'
import { matchLocalTrack } from '@/server/search/providers/local'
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

export type ConvertMatchMode = 'strict' | 'balanced' | 'loose'

export interface ConvertMatchOptions {
  mode?: ConvertMatchMode
  maxDurationDiff?: number
  allowCrossLangArtist?: boolean
  allowVariant?: boolean
}

export interface NormalizedConvertMatchOptions {
  mode: ConvertMatchMode
  maxDurationDiff: number
  allowCrossLangArtist: boolean
  allowVariant: boolean
  allowTitleSubstring: boolean
}

export function normalizeConvertMatchOptions(raw?: unknown): NormalizedConvertMatchOptions {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const mode: ConvertMatchMode =
    input.mode === 'strict' || input.mode === 'loose' || input.mode === 'balanced'
      ? input.mode
      : 'balanced'

  const defaultsByMode: Record<ConvertMatchMode, Omit<NormalizedConvertMatchOptions, 'mode'>> = {
    strict: {
      maxDurationDiff: 3,
      allowCrossLangArtist: false,
      allowVariant: false,
      allowTitleSubstring: false,
    },
    balanced: {
      maxDurationDiff: 5,
      allowCrossLangArtist: true,
      allowVariant: false,
      allowTitleSubstring: false,
    },
    loose: {
      maxDurationDiff: 10,
      allowCrossLangArtist: true,
      allowVariant: true,
      allowTitleSubstring: true,
    },
  }
  const base = defaultsByMode[mode]
  const rawDur = Number(input.maxDurationDiff)
  const maxDurationDiff = Number.isFinite(rawDur) && rawDur >= 1 && rawDur <= 30
    ? Math.round(rawDur)
    : base.maxDurationDiff

  return {
    mode,
    maxDurationDiff,
    allowCrossLangArtist: typeof input.allowCrossLangArtist === 'boolean'
      ? input.allowCrossLangArtist
      : base.allowCrossLangArtist,
    allowVariant: typeof input.allowVariant === 'boolean'
      ? input.allowVariant
      : base.allowVariant,
    allowTitleSubstring: base.allowTitleSubstring,
  }
}

const VARIANT_PAREN_RE =
  /[（(\[【][^）)\]】]*(?:live|remix|dj|cover|inst(?:rumental)?|karaoke|off\s*vocal|acoustic|demo|ver\.?|version|edit|mix|sped\s*up|slowed|8d|现场|伴奏|纯音乐|器乐|翻唱|原唱|演奏|古筝|钢琴|吉他|二胡|笛子|箫|琵琶|小提琴|大提琴|萨克斯|唢呐|口琴|八音盒|铃声|片段|加速|降调|女声|男声|童声|戏腔|电音|摇滚|爵士|说唱|版)[^）)\]】]*[）)\]】]/i
const VARIANT_TAIL_RE =
  /[\s\-–—_]+(?:live|remix|dj|cover|instrumental|acoustic|demo|伴奏|纯音乐|翻唱|古筝版|钢琴版|吉他版|现场版|dj版)\s*$/i
const HAS_CJK_RE = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/
const LATIN_ONLY_RE = /^[a-z0-9\s.&'\-,/()]+$/i

export function isVariantTrackName(name: unknown): boolean {
  const text = String(name || '').normalize('NFKC').trim()
  if (!text) return false
  return VERSION_SUFFIX_RE.test(text) || VARIANT_PAREN_RE.test(text) || VARIANT_TAIL_RE.test(text)
}

function isCrossScriptArtistPair(a: unknown, b: unknown): boolean {
  const sa = String(a || '').normalize('NFKC').trim()
  const sb = String(b || '').normalize('NFKC').trim()
  if (!sa || !sb) return false
  const aCjk = HAS_CJK_RE.test(sa)
  const bCjk = HAS_CJK_RE.test(sb)
  const aLatin = LATIN_ONLY_RE.test(sa)
  const bLatin = LATIN_ONLY_RE.test(sb)
  return (aCjk && bLatin) || (bCjk && aLatin)
}

export function scoreCandidate(
  candidate: any,
  target: DiscoverSong,
  allowRelaxedArtist = false,
  matchOpts: NormalizedConvertMatchOptions = normalizeConvertMatchOptions()
): number {
  if (!candidate?.name || !candidate?.source) return -1
  const targetTitle = compactText(normalizeSongName(buildSearchTitle(target.name, target.singer) || target.name))
  const candTitle = compactText(normalizeSongName(candidate.name))
  if (!targetTitle || !candTitle) return -1

  // Reject live/remix/instrumental/cover/instrument-edition variants unless the original itself is one or user allows variants.
  const targetIsVariant = isVariantTrackName(target.name)
  const candIsVariant = isVariantTrackName(candidate.name)
  if (!matchOpts.allowVariant && candIsVariant !== targetIsVariant) return -1

  let titleScore = 0
  if (candTitle === targetTitle) titleScore = 20
  else if (matchOpts.allowTitleSubstring && (candTitle.includes(targetTitle) || targetTitle.includes(candTitle))) titleScore = 10
  else return -1

  const targetSec = parseDurationSec(target.interval)
  const candSec = parseDurationSec(candidate.interval)
  let durationScore = 0
  if (targetSec > 0 && candSec > 0) {
    const diff = Math.abs(targetSec - candSec)
    if (diff > matchOpts.maxDurationDiff) return -1
    durationScore = Math.max(0, 10 - diff)
  }

  const sameAlbum = Boolean(
    target.albumName &&
    candidate.albumName &&
    compactText(target.albumName) === compactText(candidate.albumName)
  )

  let singerScore = artistMatchScore(candidate.singer, target.singer)
  if (singerScore < 0) {
    // Only relax artist matching when explicitly allowed AND there is a legitimate cross-script
    // artist difference (e.g. Jay Chou vs 周杰伦) or identical album name — never match unrelated same-script artists.
    const crossScript = isCrossScriptArtistPair(target.singer, candidate.singer)
    const tightDurationOk =
      targetSec > 0 &&
      candSec > 0 &&
      Math.abs(targetSec - candSec) <= Math.min(matchOpts.maxDurationDiff, matchOpts.mode === 'loose' ? 6 : 3)
    const canRelax =
      allowRelaxedArtist &&
      matchOpts.allowCrossLangArtist &&
      titleScore === 20 &&
      (sameAlbum || (crossScript && tightDurationOk))
    if (canRelax) {
      singerScore = sameAlbum ? 4 : 0
    } else {
      return -1
    }
  }

  return titleScore + singerScore + durationScore + (sameAlbum ? 6 : 0)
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
  skipCache = false,
  options?: { username?: string; fallbackLocal?: boolean; matchOptions?: ConvertMatchOptions }
): Promise<DiscoverSong | null> {
  if (isPlayableSource(song.source) && !song.needsConvert) {
    return normalizePlayableSong(song, song.source)
  }
  const sources = normalizeConvertOrder(order)
  const matchOpts = normalizeConvertMatchOptions(options?.matchOptions)
  const optsSig = `${matchOpts.mode}:${matchOpts.maxDurationDiff}:${matchOpts.allowCrossLangArtist ? 1 : 0}:${matchOpts.allowVariant ? 1 : 0}`
  const cacheKey = `${song.name}||${song.singer}||${song.interval || ''}||${sources.join(',')}||${optsSig}`
  if (!skipCache) {
    const hit = convertCache.get(cacheKey)
    if (hit && hit.expires > Date.now()) {
      if (hit.value) return hit.value
      if (options?.fallbackLocal && options.username) {
        return matchLocalTrack(song, options.username)
      }
      return null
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
        const sc = scoreCandidate(cand, song, allowRelaxedArtist, matchOpts)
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

  // Fallback: title-only search when cross-language artist matching is enabled (e.g. Jay Chou vs 周杰伦)
  if (!matched.length && matchOpts.allowCrossLangArtist && cleanTitle.length >= 2 && cleanTitle !== keyword) {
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
  if (!converted && options?.fallbackLocal && options.username) {
    return matchLocalTrack(song, options.username)
  }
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
