import { appleSearchProvider } from './providers/apple'
import { deezerSearchProvider } from './providers/deezer'
import { localSearchProvider } from './providers/local'
import { qishuiSearchProvider } from './providers/qishui'
import { spotifySearchProvider } from './providers/spotify'
import { ytmSearchProvider } from './providers/ytm'
import type {
  ExtendedSearchContext,
  ExtendedSearchProvider,
  ExtendedSearchSourceDescriptor,
  ExtendedSearchSourceId,
} from './types'

const PROVIDERS: Record<ExtendedSearchSourceId, ExtendedSearchProvider> = {
  local: localSearchProvider,
  apple: appleSearchProvider,
  deezer: deezerSearchProvider,
  ytm: ytmSearchProvider,
  qishui: qishuiSearchProvider,
  spotify: spotifySearchProvider,
}

export function isExtendedSearchSource(source: unknown): source is ExtendedSearchSourceId {
  return typeof source === 'string' && Object.prototype.hasOwnProperty.call(PROVIDERS, source)
}

export function getExtendedSearchProvider(source: unknown): ExtendedSearchProvider | null {
  if (!isExtendedSearchSource(source)) return null
  return PROVIDERS[source]
}

export async function listExtendedSearchSources(
  ctx: ExtendedSearchContext
): Promise<ExtendedSearchSourceDescriptor[]> {
  const ordered: ExtendedSearchProvider[] = [
    localSearchProvider,
    appleSearchProvider,
    deezerSearchProvider,
    ytmSearchProvider,
    qishuiSearchProvider,
    spotifySearchProvider,
  ]
  const results = await Promise.all(
    ordered.map(async (provider): Promise<ExtendedSearchSourceDescriptor> => {
      let available = false
      let reason: string | undefined
      try {
        const status = await provider.checkAvailability(ctx)
        available = status.available
        reason = status.reason
      } catch (err: any) {
        available = false
        reason = err?.message || '检查可用性失败'
      }
      return {
        id: provider.id,
        name: provider.name,
        shortName: provider.shortName,
        playable: provider.playable,
        requiresProxy: provider.requiresProxy,
        requiresCredentials: provider.requiresCredentials,
        capabilities: provider.capabilities,
        missingFieldsNote: provider.missingFieldsNote,
        available,
        ...(reason ? { unavailableReason: reason } : {}),
      }
    })
  )
  return results
}

const SINGER_ENRICH_TTL = 6 * 60 * 60 * 1000
const SINGER_ENRICH_MAX = 500
const singerEnrichCache = new Map<
  string,
  { expires: number; data: { picUrl?: string; albumSize?: number; musicSize?: number } }
>()

function makeSingerCacheKey(source: string, id: string | number, appleCountry?: string): string {
  const countryKey = source === 'apple' ? `:${appleCountry || 'us'}` : ''
  return `${source}:${id}${countryKey}`
}

export function cacheSingerDetailResult(
  source: string,
  id: string | number,
  detail: any,
  appleCountry?: string
): void {
  if (!source || !id || !detail || typeof detail !== 'object') return
  const picUrl = String(detail.avatar || detail.picUrl || '')
  const albumSize = Number(detail.albumSize || 0) || 0
  const musicSize = Number(detail.musicSize || 0) || 0
  if (!picUrl && !albumSize && !musicSize) return
  if (singerEnrichCache.size >= SINGER_ENRICH_MAX) {
    const oldest = singerEnrichCache.keys().next().value
    if (oldest) singerEnrichCache.delete(oldest)
  }
  singerEnrichCache.set(makeSingerCacheKey(source, id, appleCountry), {
    expires: Date.now() + SINGER_ENRICH_TTL,
    data: { picUrl, albumSize, musicSize },
  })
}

export function applyCachedSingerEnrichment(
  list: any[],
  source: string,
  appleCountry?: string
): any[] {
  if (!Array.isArray(list) || list.length === 0) return list
  const now = Date.now()
  for (const item of list) {
    if (!item?.id) continue
    const hit = singerEnrichCache.get(makeSingerCacheKey(source, item.id, appleCountry))
    if (!hit || hit.expires <= now) continue
    const cached = hit.data
    if (!item.picUrl && cached.picUrl) item.picUrl = cached.picUrl
    if (!Number(item.albumSize) && Number(cached.albumSize) > 0) item.albumSize = Number(cached.albumSize)
    if (!Number(item.musicSize) && Number(cached.musicSize) > 0) item.musicSize = Number(cached.musicSize)
  }
  return list
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([
    promise,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), ms)),
  ]).catch(() => null)
}

export async function enrichSingerSearchResults(
  list: any[],
  source: string,
  options?: {
    ctx?: ExtendedSearchContext
    musicSdk?: any
    maxItems?: number
    concurrency?: number
    timeoutMs?: number
  }
): Promise<any[]> {
  if (!Array.isArray(list) || list.length === 0) return list
  const maxItems = Math.max(1, options?.maxItems ?? 20)
  const defaultConcurrency = source === 'apple' ? 2 : 3
  const concurrency = Math.max(1, Math.min(options?.concurrency ?? defaultConcurrency, 6))
  const timeoutMs = Math.max(1000, options?.timeoutMs ?? 8000)
  const ctx = options?.ctx || {}
  const extProvider = getExtendedSearchProvider(source)
  const domesticDetail = options?.musicSdk?.[source]?.extendDetail?.getArtistDetail

  if (!extProvider?.getArtistDetail && typeof domesticDetail !== 'function') {
    return list
  }

  const pending = list
    .slice(0, maxItems)
    .filter(
      (item) =>
        item &&
        item.id &&
        (!item.picUrl || !Number(item.albumSize) || !Number(item.musicSize))
    )
  if (!pending.length) return list

  const countryKey = source === 'apple' ? `:${ctx.appleCountry || 'us'}` : ''
  let cursor = 0
  const worker = async () => {
    while (cursor < pending.length) {
      const item = pending[cursor++]
      if (!item) continue
      const cacheKey = `${source}:${item.id}${countryKey}`
      const hit = singerEnrichCache.get(cacheKey)
      let enriched: { picUrl?: string; albumSize?: number; musicSize?: number } | null =
        hit && hit.expires > Date.now() ? hit.data : null

      if (!enriched) {
        const detailPromise = extProvider?.getArtistDetail
          ? extProvider.getArtistDetail(String(item.id), ctx)
          : domesticDetail(String(item.id))
        const detail = await withTimeout<any>(detailPromise, timeoutMs)
        if (detail) {
          enriched = {
            picUrl: String(detail.avatar || detail.picUrl || ''),
            albumSize: Number(detail.albumSize || 0) || 0,
            musicSize: Number(detail.musicSize || 0) || 0,
          }
          if (singerEnrichCache.size >= SINGER_ENRICH_MAX) {
            const oldest = singerEnrichCache.keys().next().value
            if (oldest) singerEnrichCache.delete(oldest)
          }
          singerEnrichCache.set(cacheKey, {
            expires: Date.now() + SINGER_ENRICH_TTL,
            data: enriched,
          })
        }
      }

      if (enriched) {
        if (!item.picUrl && enriched.picUrl) item.picUrl = enriched.picUrl
        if (!Number(item.albumSize) && Number(enriched.albumSize) > 0) {
          item.albumSize = Number(enriched.albumSize)
        }
        if (!Number(item.musicSize) && Number(enriched.musicSize) > 0) {
          item.musicSize = Number(enriched.musicSize)
        }
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, pending.length) }, worker))
  return list
}

export { matchLocalTrack } from './providers/local'
export * from './types'
