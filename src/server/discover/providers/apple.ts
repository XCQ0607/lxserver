import { formatPlayTime } from '@/modules/utils/index.js'
import type { DiscoverAlbum, DiscoverSong, DiscoverToplist } from '../types'
import { fetchJsonWithAppProxy } from './shared'

const APPLE_COUNTRIES = ['cn', 'us', 'jp', 'kr', 'hk', 'tw', 'gb'] as const
const APPLE_COUNTRY_LABELS: Record<string, string> = {
  cn: '中国',
  us: '美国',
  jp: '日本',
  kr: '韩国',
  hk: '香港',
  tw: '台湾',
  gb: '英国',
}

export function normalizeAppleCountry(country?: string): string {
  const code = String(country || 'cn').trim().toLowerCase()
  return (APPLE_COUNTRIES as readonly string[]).includes(code) ? code : 'cn'
}

export function upscaleAppleArtwork(url: unknown): string {
  return String(url || '')
    .trim()
    .replace(/\/\d+x\d+bb\./, '/400x400bb.')
    .replace(/^http:/, 'https:')
}

export async function fetchAppleNewSongs(country = 'cn', limit = 25): Promise<DiscoverSong[]> {
  const safeCountry = normalizeAppleCountry(country)
  const safeLimit = Math.min(Math.max(Number(limit) || 25, 1), 100)
  const { statusCode, body } = await fetchJsonWithAppProxy(
    `https://rss.marketingtools.apple.com/api/v2/${safeCountry}/music/most-played/${safeLimit}/songs.json`,
    8000
  )
  if (statusCode !== 200 || !Array.isArray(body?.feed?.results)) return []
  return body.feed.results
    .map((item: any): DiscoverSong => ({
      id: `apple_${item.id}`,
      songId: String(item.id || ''),
      name: String(item.name || ''),
      singer: String(item.artistName || ''),
      albumName: String(item.collectionName || ''),
      img: upscaleAppleArtwork(item.artworkUrl100),
      source: 'apple',
      needsConvert: true,
      _discoverSource: 'apple',
      ...(item.url ? { url: String(item.url) } : {}),
    }))
    .filter((s: DiscoverSong) => s.songId && s.name)
}

export async function fetchAppleNewAlbums(country = 'cn', limit = 20): Promise<DiscoverAlbum[]> {
  const safeCountry = normalizeAppleCountry(country)
  const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 100)
  const { statusCode, body } = await fetchJsonWithAppProxy(
    `https://rss.marketingtools.apple.com/api/v2/${safeCountry}/music/most-played/${safeLimit}/albums.json`,
    8000
  )
  if (statusCode !== 200 || !Array.isArray(body?.feed?.results)) return []
  return body.feed.results
    .map((item: any): DiscoverAlbum => ({
      id: String(item.id || ''),
      name: String(item.name || ''),
      singer: String(item.artistName || ''),
      img: upscaleAppleArtwork(item.artworkUrl100),
      releaseTime: item.releaseDate ? String(item.releaseDate) : undefined,
      source: 'apple',
    }))
    .filter((a: DiscoverAlbum) => a.id && a.name)
}

export async function fetchAppleToplists(countries: string[] = ['cn', 'us', 'jp', 'kr']): Promise<DiscoverToplist[]> {
  const safeCountries = [...new Set(countries.map((c) => normalizeAppleCountry(c)))]
  const results = await Promise.allSettled(
    safeCountries.map(async (c): Promise<DiscoverToplist | null> => {
      const songs = await fetchAppleNewSongs(c, 10)
      if (!songs.length) return null
      return {
        id: `apple_${c}_songs`,
        name: `Apple Music ${APPLE_COUNTRY_LABELS[c] || c.toUpperCase()}热歌榜`,
        img: songs[0]?.img || '',
        updateFrequency: '每日更新',
        tracks: songs.slice(0, 3).map((s) => ({ name: s.name, singer: s.singer })),
        source: 'apple',
      }
    })
  )
  return results
    .filter((r): r is PromiseFulfilledResult<DiscoverToplist | null> => r.status === 'fulfilled' && r.value !== null)
    .map((r) => r.value!)
}

export async function fetchAppleAlbumSongs(id: string, country = 'cn'): Promise<DiscoverSong[]> {
  const safeCountry = normalizeAppleCountry(country)
  const { statusCode, body } = await fetchJsonWithAppProxy(
    `https://itunes.apple.com/lookup?id=${encodeURIComponent(id)}&entity=song&country=${safeCountry}&limit=50`,
    8000
  )
  if (statusCode !== 200 || !Array.isArray(body?.results)) return []
  const tracks = body.results
    .filter((item: any) => item?.wrapperType === 'track' && item?.trackName)
    .map((item: any): DiscoverSong => ({
      id: `apple_${item.trackId}`,
      songId: String(item.trackId || ''),
      name: String(item.trackName || ''),
      singer: String(item.artistName || ''),
      albumName: String(item.collectionName || ''),
      interval: item.trackTimeMillis ? formatPlayTime(Math.floor(Number(item.trackTimeMillis) / 1000)) : '',
      img: upscaleAppleArtwork(item.artworkUrl100),
      source: 'apple',
      needsConvert: true,
      _discoverSource: 'apple',
      ...(item.trackViewUrl ? { url: String(item.trackViewUrl) } : {}),
    }))
  if (tracks.length > 0) return tracks

  const collection = body.results.find((item: any) => item?.wrapperType === 'collection' && item?.collectionViewUrl)
  if (!collection?.collectionViewUrl) return []

  const page = await fetchJsonWithAppProxy(String(collection.collectionViewUrl), 8000)
  const html = typeof page.body === 'string' ? page.body : ''
  const match = html.match(/<script[^>]*id=["']serialized-server-data["'][^>]*>([\s\S]*?)<\/script>/)
  if (!match?.[1]) return []

  try {
    const parsed = JSON.parse(match[1])
    const sections = parsed?.data?.[0]?.data?.sections || []
    const trackSec = sections.find((s: any) => s?.itemKind === 'trackLockup' && Array.isArray(s?.items))
    if (!trackSec) return []
    const fallbackArtist = String(collection.artistName || '')
    const fallbackAlbum = String(collection.collectionName || '')
    const fallbackImg = upscaleAppleArtwork(collection.artworkUrl100)
    return trackSec.items
      .filter((t: any) => t?.title)
      .map((t: any, idx: number): DiscoverSong => {
        const songId = String(t?.contentDescriptor?.identifiers?.storeAdamID || `${id}_${idx + 1}`)
        const artistFromLinks = Array.isArray(t?.subtitleLinks)
          ? t.subtitleLinks.map((l: any) => l?.title).filter(Boolean).join('、')
          : ''
        const singer = String(t?.artistName || artistFromLinks || fallbackArtist)
        const durationMs = Number(t?.duration || 0)
        const trackUrl = t?.contentDescriptor?.url ? String(t.contentDescriptor.url) : ''
        return {
          id: `apple_${songId}`,
          songId,
          name: String(t.title),
          singer,
          albumName: fallbackAlbum,
          interval: durationMs > 0 ? formatPlayTime(Math.floor(durationMs / 1000)) : '',
          img: fallbackImg,
          source: 'apple',
          needsConvert: true,
          _discoverSource: 'apple',
          ...(trackUrl ? { url: trackUrl } : {}),
        }
      })
  } catch {
    return []
  }
}
