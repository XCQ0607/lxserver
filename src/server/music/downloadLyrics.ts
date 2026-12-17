import * as OpenCC from 'opencc-js'
import { buildLyrics } from '../../utils/lrcTool'
import { fetchExtendedLyric } from '../discover/extendedLyrics'

export type LyricScriptTarget = 's' | 't' | 'none'

const toSimplified = OpenCC.Converter({ from: 't', to: 'cn' })
const toTraditional = OpenCC.Converter({ from: 'cn', to: 't' })

export function normalizeLyricScript(raw: unknown): LyricScriptTarget {
  const v = String(raw ?? '').trim().toLowerCase()
  if (v === 's' || v === 'sc' || v === 'simplified' || v === 'cn') return 's'
  if (v === 't' || v === 'tc' || v === 'traditional' || v === 'tw' || v === 'hk') return 't'
  return 'none'
}

export function convertLyricTextScript(text: unknown, script: LyricScriptTarget): string {
  const raw = String(text ?? '')
  if (!raw || script === 'none') return raw
  const fn = script === 's' ? toSimplified : toTraditional
  return raw
    .split('\n')
    .map((line) => {
      // Preserve LRC header metadata tags like [ti:...], [ar:...], [al:...], [by:...], [offset:...]
      if (/^\s*\[(?:ti|ar|al|by|offset|re|ve):/i.test(line)) {
        const idx = line.indexOf(':')
        const end = line.lastIndexOf(']')
        if (idx !== -1 && end > idx) {
          return `${line.slice(0, idx + 1)}${fn(line.slice(idx + 1, end))}${line.slice(end)}`
        }
      }
      return fn(line)
    })
    .join('\n')
}

export function convertLyricPayloadScript<T extends Record<string, any> | null | undefined>(payload: T, script: LyricScriptTarget): T {
  if (!payload || script === 'none') return payload
  const out: any = { ...payload }
  for (const key of ['lyric', 'lrc', 'tlyric', 'klyric', 'lxlyric']) {
    if (typeof out[key] === 'string' && out[key]) {
      out[key] = convertLyricTextScript(out[key], script)
    }
  }
  return out
}

export function normalizeDownloadLyricSong(song: any) {
  const meta = song.meta || {}
  const source = String(song.source || meta.source || '')
  let songmid = String(song.songmid || meta.songmid || song.songId || meta.songId || song.id || '')
  if (source && songmid.startsWith(`${source}_`)) songmid = songmid.slice(source.length + 1)
  const normalized: any = { ...meta, ...song, source, songmid, id: songmid }
  if (source === 'tx') {
    const rawSongId = song.songId ?? meta.songId
    const numericId = Number(rawSongId)
    if (rawSongId !== undefined && rawSongId !== null && rawSongId !== '' && Number.isSafeInteger(numericId) && numericId > 0) {
      normalized.songId = numericId
    } else {
      delete normalized.songId
    }
  }
  for (const key of ['hash', 'interval', 'copyrightId', 'albumId', 'lrcUrl', 'mrcUrl', 'trcUrl']) {
    normalized[key] = song[key] || meta[key] || ''
  }
  return normalized
}

/** Use the authenticated owner's existing lyrics before requesting the source. */
export async function resolveSongLyricData(song: any, owner: string, lookup: (song: any, owner: string) => any, sdk: any, preferLocal = true, strictIdentity = true, allowPublicFallback = true): Promise<any> {
  const normalized = normalizeDownloadLyricSong(song)
  if (!normalized.source || !normalized.songmid) throw new Error('缺少歌曲平台或 ID')
  const local = (includeEmbedded = false) => {
    if (!preferLocal) return null
    try {
      const found = lookup({ ...normalized, strictIdentity, includeEmbedded }, owner)
      return found.exists && (found.content?.lyric || found.content?.lrc)?.trim() ? { ...found.content, _fromLocalCache: true } : null
    } catch { return null }
  }
  if (!sdk[normalized.source]?.getLyric) {
    const fallback = local(true)
    if (fallback) return fallback
    if (allowPublicFallback) {
      const ext = await fetchExtendedLyric(normalized)
      if (ext && (ext.lyric || '').trim()) return ext
    }
    throw new Error('音源不支持歌词')
  }
  const cached = local()
  if (cached) return cached
  try {
    const request = sdk[normalized.source].getLyric(normalized)
    const result = await (request.promise || request)
    if (!(result?.lyric || result?.lrc)?.trim()) throw new Error('音源未返回歌词')
    return result
  } catch (error) {
    const fallback = local(true)
    if (fallback) return fallback
    if (allowPublicFallback) {
      const ext = await fetchExtendedLyric(normalized)
      if (ext && (ext.lyric || '').trim()) return ext
    }
    throw error
  }
}

export async function resolveDownloadLyrics(song: any, owner: string, lookup: (song: any, owner: string) => any, sdk: any): Promise<string> {
  const result = await resolveSongLyricData(song, owner, lookup, sdk)
  // Standard timed text remains readable by third-party players; omit the private awlrc payload.
  return buildLyrics(result, false)
}
