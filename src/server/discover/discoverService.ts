import musicSdkRaw from '@/modules/utils/musicSdk/index.js'
import { normalizeSongName } from '@/server/utils/songVersion'
import {
  ALL_DISCOVER_SOURCES,
  type DiscoverAlbum,
  type DiscoverArtist,
  type DiscoverBanner,
  type DiscoverMv,
  type DiscoverPlaylist,
  type DiscoverPodcast,
  type DiscoverScene,
  type DiscoverSeedInput,
  type DiscoverSong,
  type DiscoverSourceId,
  type DiscoverTag,
  type DiscoverToplist,
  type DiscoverWarning,
  type PlayableSourceId,
} from './types'
import {
  convertSongsBatch,
  convertSongToPlayable,
  DEFAULT_CONVERT_ORDER,
  normalizeConvertOrder,
  normalizePlayableSong,
} from './songConverter'
import {
  fetchAppleNewAlbums,
  fetchAppleNewSongs,
  fetchAppleToplists,
  fetchBilibiliMusicRank,
  fetchDeezerArtists,
  fetchDeezerArtistSongs,
  fetchDeezerNewAlbums,
  fetchDeezerNewSongs,
  fetchDeezerPlaylistDetail,
  fetchDeezerToplists,
  fetchDiscoverAlbumSongs,
  fetchKgArtists,
  fetchKgArtistSongs,
  fetchKgHomeDiscover,
  fetchKgNewSongs,
  fetchKgThemePlaylists,
  fetchKgToplists,
  fetchKwArtists,
  fetchKwArtistSongs,
  fetchKwMvDetail,
  fetchKwMvs,
  fetchKwNewSongs,
  fetchKwRecommendPlaylists,
  fetchKwToplistPreviewById,
  fetchKwToplists,
  fetchKgRecommendPlaylists,
  fetchMgNewSongs,
  fetchMgPlaylistTags,
  fetchMgRecommendPlaylists,
  fetchMgToplistPreviewById,
  fetchMgToplists,
  fetchQishuiFeed,
  fetchQishuiFeedModes,
  fetchQishuiPlaylists,
  fetchTxArtists,
  fetchTxArtistSongs,
  fetchTxFocusBanners,
  fetchTxMvDetail,
  fetchTxMvs,
  fetchTxNewAlbums,
  fetchTxNewSongs,
  fetchTxPlaylistCategories,
  fetchTxPlaylistsByCategory,
  fetchTxRadioScenes,
  fetchTxRecommendPlaylists,
  fetchTxSimilarBySongId,
  fetchTxToplists,
  fetchWyArtists,
  fetchWyArtistTopSongs,
  fetchWyBanners,
  fetchWyDjByCategory,
  fetchWyDjCatelist,
  fetchWyDjPrograms,
  fetchWyDjToplist,
  fetchWyHqTags,
  fetchWyMvDetail,
  fetchWyMvs,
  fetchWyNewAlbums,
  fetchWyNewSongs,
  fetchWyTopSongs,
  fetchWyPrivateContent,
  fetchWyRecommendPlaylists,
  fetchWyToplists,
  searchDeezerTracks,
} from './discoverProviders'
import { getQishuiProfile } from '@/server/task/syncDownloadTask'
import { fetchQishuiPlaylistDetail } from './qishuiClient'
import {
  fetchYtmExplore,
  fetchYtmHome,
  fetchYtmMoodCategories,
  fetchYtmMoodCategoryPlaylists,
  fetchYtmPlaylistDetail,
  fetchYtmRadioByVideoId,
  fetchYtmSceneTracks,
  isYtmAvailable,
  searchYtmVideoId,
} from './ytmClient'

const musicSdk = musicSdkRaw as any

const FEED_CACHE_TTL = 20 * 60 * 1000
const YTM_CACHE_TTL = 60 * 60 * 1000
const providerCache = new Map<string, { expires: number; data: any }>()
const inFlight = new Map<string, Promise<any>>()

async function cachedProvider<T>(key: string, loader: () => Promise<T>, ttl = FEED_CACHE_TTL): Promise<T> {
  const hit = providerCache.get(key)
  if (hit && hit.expires > Date.now()) return hit.data as T
  const pending = inFlight.get(key)
  if (pending) return pending as Promise<T>

  const task = loader()
    .then((data) => {
      const hasData = Array.isArray(data) ? data.length > 0 : !!data
      providerCache.set(key, { expires: Date.now() + (hasData ? ttl : 60_000), data })
      return data
    })
    .finally(() => inFlight.delete(key))
  inFlight.set(key, task)
  return task
}

export function normalizeSourceList(input: unknown, fallback: DiscoverSourceId[]): DiscoverSourceId[] {
  const raw = Array.isArray(input)
    ? input
    : (typeof input === 'string' ? input.split(',').map((s) => s.trim()) : [])
  const filtered = raw.filter((s): s is DiscoverSourceId =>
    (ALL_DISCOVER_SOURCES as readonly string[]).includes(s)
  )
  return filtered.length ? [...new Set(filtered)] : fallback
}

function dedupeSongs(songs: DiscoverSong[], excludeKeys = new Set<string>()): DiscoverSong[] {
  const seenIds = new Set<string>(excludeKeys)
  const seenTitles = new Set<string>(excludeKeys)
  const out: DiscoverSong[] = []
  for (const s of songs) {
    if (!s?.name) continue
    const titleKey = `${normalizeSongName(s.name)}::${String(s.singer || '').split(/[、,，/&]/)[0]?.trim().toLowerCase()}`
    if ((s.id && seenIds.has(s.id)) || seenTitles.has(titleKey)) continue
    if (s.id) seenIds.add(s.id)
    seenTitles.add(titleKey)
    out.push(s)
  }
  return out
}

function shuffleArray<T>(arr: T[]): T[] {
  const copy = [...arr]
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
  }
  return copy
}

function interleaveArrays<T>(arrays: T[][]): T[] {
  const out: T[] = []
  const maxLen = arrays.reduce((m, arr) => Math.max(m, arr.length), 0)
  for (let i = 0; i < maxLen; i++) {
    for (const arr of arrays) {
      if (i < arr.length) out.push(arr[i])
    }
  }
  return out
}

export interface DiscoverOverviewOptions {
  songSources?: DiscoverSourceId[]
  playlistSources?: DiscoverSourceId[]
  albumSources?: DiscoverSourceId[]
  sceneSources?: DiscoverSourceId[]
  toplistSources?: DiscoverSourceId[]
  mvSources?: DiscoverSourceId[]
  convertOrder?: PlayableSourceId[]
  autoConvert?: boolean
  refresh?: boolean
  sections?: string[]
  appleCountry?: string
  username?: string
}

export async function streamDiscoverOverview(
  opts: DiscoverOverviewOptions = {},
  onSection: (key: string, data: any) => void
) {
  const songSources = normalizeSourceList(opts.songSources, ['kg', 'tx', 'wy', 'qishui'])
  const playlistSources = normalizeSourceList(opts.playlistSources, ['tx', 'wy', 'kg', 'kw', 'qishui'])
  const albumSources = normalizeSourceList(opts.albumSources, ['wy'])
  const sceneSources = normalizeSourceList(opts.sceneSources, ['qishui', 'tx'])
  const toplistSources = normalizeSourceList(opts.toplistSources, ['wy', 'tx'])
  const mvSources = normalizeSourceList(opts.mvSources, ['wy', 'tx', 'kw'])
  const convertOrder = normalizeConvertOrder(opts.convertOrder)
  const autoConvert = opts.autoConvert !== false
  const appleCountry = String(opts.appleCountry || 'cn').trim().toLowerCase() || 'cn'

  const wanted = opts.sections?.length ? new Set(opts.sections) : null
  const need = (key: string) => !wanted || wanted.has(key)

  if (opts.refresh) {
    const prefixMap: Record<string, string[]> = {
      songs: ['overview:songs:', 'overview:ytm:home'],
      playlists: ['overview:pl:', 'overview:ytm:home'],
      albums: ['overview:albums:', 'overview:ytm:explore'],
      scenes: ['overview:scenes:'],
      toplists: ['overview:toplists:'],
      banners: ['overview:banners:'],
      hqTags: ['overview:tags:wy'],
      txTags: ['overview:tags:tx'],
      mgTags: ['overview:tags:mg'],
      podcasts: ['overview:podcasts:wy'],
      wyDjCatelist: ['explore:wy_dj_catelist'],
      privateContent: ['overview:private:wy'],
      artists: ['overview:artists:'],
      mvs: ['overview:mvs:'],
      biliSongs: ['overview:bili:music'],
    }
    for (const key of providerCache.keys()) {
      if (!key.startsWith('overview:')) continue
      if (!wanted) {
        providerCache.delete(key)
      } else {
        for (const sec of wanted) {
          if ((prefixMap[sec] || []).some((p) => key.startsWith(p))) {
            providerCache.delete(key)
            break
          }
        }
      }
    }
  }

  const warnings: DiscoverWarning[] = []
  const safe = async <T>(section: string, source: string, fn: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await fn()
    } catch (err: any) {
      warnings.push({
        source,
        section,
        message: err?.message || String(err),
      })
      return fallback
    }
  }

  const jobs: Promise<void>[] = []

  if (need('banners')) {
    jobs.push((async () => {
      const [wyBanners, txBanners] = await Promise.all([
        safe('banners', 'wy', () => cachedProvider('overview:banners:wy', fetchWyBanners), [] as DiscoverBanner[]),
        safe('banners', 'tx', () => cachedProvider('overview:banners:tx', fetchTxFocusBanners), [] as DiscoverBanner[]),
      ])
      onSection('banners', interleaveArrays([shuffleArray(wyBanners), shuffleArray(txBanners)]).slice(0, 14))
    })())
  }

  if (need('songs')) {
    jobs.push((async () => {
      const songBuckets = await Promise.all(songSources.map((src) => safe('songs', src, async () => {
        if (src === 'tx') return cachedProvider('overview:songs:tx', fetchTxNewSongs)
        if (src === 'wy') return cachedProvider('overview:songs:wy', fetchWyNewSongs)
        if (src === 'kw') return cachedProvider('overview:songs:kw', () => fetchKwNewSongs(1))
        if (src === 'mg') return cachedProvider('overview:songs:mg', () => fetchMgNewSongs(1))
        if (src === 'kg') {
          const [rec, fresh] = await Promise.all([
            cachedProvider('overview:songs:kg:rec', fetchKgHomeDiscover),
            cachedProvider('overview:songs:kg:new', fetchKgNewSongs),
          ])
          return interleaveArrays([rec, fresh])
        }
        if (src === 'qishui') {
          const userProfile = opts.username ? getQishuiProfile(opts.username) : null
          const raw = userProfile?.enabled
            ? await fetchQishuiFeed({ preference: 'familiar', count: 12, username: opts.username })
            : await cachedProvider('overview:songs:qishui', () => fetchQishuiFeed({ preference: 'familiar', count: 12 }))
          return autoConvert ? convertSongsBatch(raw, convertOrder, 5, 12) : raw
        }
        if (src === 'apple') {
          const raw = await cachedProvider(`overview:songs:apple:${appleCountry}`, () => fetchAppleNewSongs(appleCountry, 20))
          return autoConvert ? convertSongsBatch(raw, convertOrder, 5, 12) : raw
        }
        if (src === 'deezer') {
          const raw = await cachedProvider('overview:songs:deezer', () => fetchDeezerNewSongs(20))
          return autoConvert ? convertSongsBatch(raw, convertOrder, 5, 12) : raw
        }
        if (src === 'ytm') {
          if (!(await isYtmAvailable())) return [] as DiscoverSong[]
          const home = await cachedProvider('overview:ytm:home', fetchYtmHome, YTM_CACHE_TTL)
          const head = home.songs.slice(0, 12)
          return autoConvert ? convertSongsBatch(head, convertOrder, 5, 10) : head
        }
        return [] as DiscoverSong[]
      }, [])))
      onSection('songs', dedupeSongs(interleaveArrays(songBuckets)).slice(0, 40))
    })())
  }

  if (need('playlists')) {
    jobs.push((async () => {
      const playlistBuckets = await Promise.all(playlistSources.map((src) => safe('playlists', src, async () => {
        if (src === 'tx') return cachedProvider('overview:pl:tx', fetchTxRecommendPlaylists)
        if (src === 'wy') return cachedProvider('overview:pl:wy', fetchWyRecommendPlaylists)
        if (src === 'kg') return cachedProvider('overview:pl:kg', fetchKgThemePlaylists)
        if (src === 'kw') return cachedProvider('overview:pl:kw', fetchKwRecommendPlaylists)
        if (src === 'mg') return cachedProvider('overview:pl:mg', () => fetchMgRecommendPlaylists(1))
        if (src === 'qishui') return cachedProvider('overview:pl:qishui', () => fetchQishuiPlaylists(10))
        if (src === 'ytm') {
          if (!(await isYtmAvailable())) return [] as DiscoverPlaylist[]
          const home = await cachedProvider('overview:ytm:home', fetchYtmHome, YTM_CACHE_TTL)
          return home.playlists.slice(0, 10)
        }
        return [] as DiscoverPlaylist[]
      }, [])))
      onSection('playlists', interleaveArrays(playlistBuckets).slice(0, 36))
    })())
  }

  if (need('albums')) {
    jobs.push((async () => {
      const albumBuckets = await Promise.all(albumSources.map((src) => safe('albums', src, async () => {
        if (src === 'wy') return cachedProvider('overview:albums:wy', () => fetchWyNewAlbums('ALL'))
        if (src === 'tx') return cachedProvider('overview:albums:tx', () => fetchTxNewAlbums(1))
        if (src === 'apple') return cachedProvider(`overview:albums:apple:${appleCountry}`, () => fetchAppleNewAlbums(appleCountry, 16))
        if (src === 'deezer') return cachedProvider('overview:albums:deezer', () => fetchDeezerNewAlbums(16))
        if (src === 'ytm') {
          if (!(await isYtmAvailable())) return [] as DiscoverAlbum[]
          const explore = await cachedProvider('overview:ytm:explore', fetchYtmExplore, YTM_CACHE_TTL)
          return explore.albums.slice(0, 12)
        }
        return [] as DiscoverAlbum[]
      }, [])))
      onSection('albums', interleaveArrays(albumBuckets).slice(0, 18))
    })())
  }

  if (need('scenes')) {
    jobs.push((async () => {
      const sceneBuckets = await Promise.all(sceneSources.map((src) => safe('scenes', src, async () => {
        if (src === 'qishui') return cachedProvider('overview:scenes:qishui', fetchQishuiFeedModes, 6 * 60 * 60 * 1000)
        if (src === 'tx') return cachedProvider('overview:scenes:tx', fetchTxRadioScenes, 6 * 60 * 60 * 1000)
        if (src === 'ytm') {
          if (!(await isYtmAvailable())) return [] as DiscoverScene[]
          return cachedProvider('overview:scenes:ytm', fetchYtmMoodCategories, 6 * 60 * 60 * 1000)
        }
        return [] as DiscoverScene[]
      }, [])))
      onSection('scenes', interleaveArrays(sceneBuckets).slice(0, 54))
    })())
  }

  if (need('toplists')) {
    jobs.push((async () => {
      const toplistBuckets = await Promise.all(toplistSources.map((src) => safe('toplists', src, async () => {
        if (src === 'wy') return cachedProvider('overview:toplists:wy', fetchWyToplists)
        if (src === 'tx') return cachedProvider('overview:toplists:tx', fetchTxToplists)
        if (src === 'kg') return cachedProvider('overview:toplists:kg', fetchKgToplists)
        if (src === 'kw') return cachedProvider('overview:toplists:kw', fetchKwToplists)
        if (src === 'mg') return cachedProvider('overview:toplists:mg', fetchMgToplists)
        if (src === 'apple') return cachedProvider(`overview:toplists:apple:${appleCountry}`, () => fetchAppleToplists([appleCountry, 'cn', 'us', 'jp', 'kr']))
        if (src === 'deezer') return cachedProvider('overview:toplists:deezer', () => fetchDeezerToplists(12))
        return [] as DiscoverToplist[]
      }, [])))
      onSection('toplists', interleaveArrays(toplistBuckets))
    })())
  }

  if (need('mvs')) {
    jobs.push((async () => {
      const mvBuckets = await Promise.all(mvSources.map((src) => safe('mvs', src, async () => {
        if (src === 'wy') return cachedProvider('overview:mvs:wy', () => fetchWyMvs(0))
        if (src === 'tx') return cachedProvider('overview:mvs:tx', () => fetchTxMvs(0))
        if (src === 'kw') return cachedProvider('overview:mvs:kw', () => fetchKwMvs(1))
        return [] as DiscoverMv[]
      }, [])))
      onSection('mvs', interleaveArrays(mvBuckets))
    })())
  }

  if (need('artists')) {
    jobs.push((async () => {
      const [wyArtists, kwArtists, txArtists, kgArtists] = await Promise.all([
        safe('artists', 'wy', () => cachedProvider('overview:artists:wy', () => fetchWyArtists(-1, 7, 0)), [] as DiscoverArtist[]),
        safe('artists', 'kw', () => cachedProvider('overview:artists:kw', () => fetchKwArtists(0, 1)), [] as DiscoverArtist[]),
        safe('artists', 'tx', () => cachedProvider('overview:artists:tx', () => fetchTxArtists(-100, -100, -100, -100, 1)), [] as DiscoverArtist[]),
        safe('artists', 'kg', () => cachedProvider('overview:artists:kg', () => fetchKgArtists(0, 0, 1)), [] as DiscoverArtist[]),
      ])
      onSection('artists', interleaveArrays([wyArtists, txArtists, kgArtists, kwArtists]))
    })())
  }

  if (need('hqTags')) {
    jobs.push(safe('hqTags', 'wy', () => cachedProvider('overview:tags:wy', fetchWyHqTags, 6 * 60 * 60 * 1000), [] as DiscoverTag[]).then((d) => onSection('hqTags', d)))
  }
  if (need('txTags')) {
    jobs.push(safe('txTags', 'tx', () => cachedProvider('overview:tags:tx', fetchTxPlaylistCategories, 6 * 60 * 60 * 1000), [] as DiscoverTag[]).then((d) => onSection('txTags', d)))
  }
  if (need('mgTags')) {
    jobs.push(safe('mgTags', 'mg', () => cachedProvider('overview:tags:mg', fetchMgPlaylistTags, 6 * 60 * 60 * 1000), [] as DiscoverTag[]).then((d) => onSection('mgTags', d)))
  }
  if (need('podcasts')) {
    jobs.push(safe('podcasts', 'wy', () => cachedProvider('overview:podcasts:wy', fetchWyDjPrograms), [] as DiscoverPodcast[]).then((d) => onSection('podcasts', d)))
  }
  if (need('wyDjCatelist')) {
    jobs.push(safe('wyDjCatelist', 'wy', () => cachedProvider('explore:wy_dj_catelist', fetchWyDjCatelist, 6 * 60 * 60 * 1000), [] as DiscoverTag[]).then((d) => onSection('wyDjCatelist', d)))
  }
  if (need('privateContent')) {
    jobs.push(safe('privateContent', 'wy', () => cachedProvider('overview:private:wy', fetchWyPrivateContent), [] as any[]).then((d) => onSection('privateContent', d)))
  }
  if (need('biliSongs')) {
    jobs.push(safe('biliSongs', 'bili', () => cachedProvider('overview:bili:music', fetchBilibiliMusicRank), [] as DiscoverSong[]).then((d) => onSection('biliSongs', d)))
  }

  await Promise.all(jobs)
  return {
    sources: { songSources, playlistSources, albumSources, sceneSources, toplistSources, mvSources, convertOrder },
    ...(warnings.length ? { warnings } : {}),
  }
}

export async function getDiscoverOverview(opts: DiscoverOverviewOptions = {}) {
  const result: Record<string, any> = {}
  const meta = await streamDiscoverOverview(opts, (key, data) => {
    result[key] = data
  })
  return {
    banners: result.banners || [],
    songs: result.songs || [],
    playlists: result.playlists || [],
    albums: result.albums || [],
    scenes: result.scenes || [],
    hqTags: result.hqTags || [],
    txTags: result.txTags || [],
    mgTags: result.mgTags || [],
    podcasts: result.podcasts || [],
    wyDjCatelist: result.wyDjCatelist || [],
    privateContent: result.privateContent || [],
    artists: result.artists || [],
    mvs: result.mvs || [],
    toplists: result.toplists || [],
    biliSongs: result.biliSongs || [],
    ...meta,
  }
}

export async function exploreDiscoverSection(params: {
  kind: string
  type?: string
  cat?: string
  cateId?: string
  area?: string
  source?: string
  page?: string
  limit?: string
  offset?: string
  id?: string
  initial?: string
  appleCountry?: string
  username?: string
}) {
  const kind = params.kind
  if (kind === 'tx_newsong') {
    const type = Number(params.type) || 5
    const list = await cachedProvider(`explore:tx_newsong:${type}`, () => fetchTxNewSongs(type))
    return { kind, list }
  }
  if (kind === 'more_songs') {
    const page = Math.max(Number(params.page) || 2, 1)
    const src = params.source || 'all'
    const appleCountry = params.appleCountry || params.area || 'cn'
    const tasks: Promise<DiscoverSong[]>[] = []
    if (src === 'all' || src === 'wy') {
      const wyAreaIds = [0, 7, 96, 8, 16]
      const areaId = wyAreaIds[(page - 2) % wyAreaIds.length] ?? 0
      tasks.push(fetchWyTopSongs(areaId, 25).catch(() => []))
    }
    if (src === 'all' || src === 'kg') tasks.push(fetchKgNewSongs(page).catch(() => []))
    if (src === 'all' || src === 'kw') tasks.push(fetchKwNewSongs(page).catch(() => []))
    if (src === 'all' || src === 'mg') tasks.push(fetchMgNewSongs(page).catch(() => []))
    if (src === 'all' || src === 'qishui') {
      tasks.push(
        fetchQishuiFeed({ preference: 'fresh', count: 12, username: params.username })
          .then((raw) => convertSongsBatch(raw, DEFAULT_CONVERT_ORDER, 5, 12))
          .catch(() => [])
      )
    }
    if (src === 'tx') tasks.push(fetchTxNewSongs(Number(params.type) || 5, 68).catch(() => []))
    if (src === 'apple') {
      const appleLimit = Math.min(page * 25, 100)
      const startIdx = (page - 1) * 25
      tasks.push(
        cachedProvider(`explore:apple_songs:${appleCountry}:${appleLimit}`, () => fetchAppleNewSongs(appleCountry, appleLimit))
          .then((raw) => convertSongsBatch(raw.slice(startIdx, appleLimit), DEFAULT_CONVERT_ORDER, 5, 25))
          .catch(() => [])
      )
    }
    if (src === 'deezer') {
      const deezerLimit = Math.min(30 + Math.max(0, page - 1) * 20, 100)
      tasks.push(
        cachedProvider(`explore:deezer_songs:${deezerLimit}`, () => fetchDeezerNewSongs(deezerLimit))
          .then((raw) => convertSongsBatch(raw, DEFAULT_CONVERT_ORDER, 5, 40))
          .catch(() => [])
      )
    }
    if (src === 'ytm') {
      tasks.push(
        (page <= 2
          ? fetchYtmExplore().then((r) => r.songs)
          : fetchYtmHome().then((r) => r.songs)
        )
          .then((raw) => convertSongsBatch(raw, DEFAULT_CONVERT_ORDER, 5, 25))
          .catch(() => [])
      )
    }
    if (src === 'bili') {
      tasks.push(fetchBilibiliMusicRank(page, 18).catch(() => []))
    }
    const buckets = await Promise.all(tasks)
    return { kind, page, list: dedupeSongs(interleaveArrays(buckets)) }
  }
  if (kind === 'more_playlists') {
    const page = Math.max(Number(params.page) || 2, 1)
    const src = params.source || 'all'
    const cat = params.cat || '全部'
    const tasks: Promise<DiscoverPlaylist[]>[] = []
    if (src === 'all' || src === 'wy') tasks.push(fetchWyRecommendPlaylists(cat, (page - 1) * 12).catch(() => []))
    if (src === 'all' || src === 'tx') {
      const txCatId = /^\d+$/.test(cat) ? Number(cat) : 8
      tasks.push(fetchTxPlaylistsByCategory(txCatId, page).catch(() => []))
    }
    if (src === 'all' || src === 'kg') tasks.push(fetchKgRecommendPlaylists(page).catch(() => []))
    if (src === 'all' || src === 'kw') tasks.push(fetchKwRecommendPlaylists(page).catch(() => []))
    if (src === 'all' || src === 'mg') tasks.push(fetchMgRecommendPlaylists(page, cat === '全部' ? '' : cat).catch(() => []))
    if (src === 'all' || src === 'qishui') tasks.push(fetchQishuiPlaylists(12).catch(() => []))
    if (src === 'all' || src === 'ytm') {
      tasks.push(
        cachedProvider('ytm:mood_cats', () => fetchYtmMoodCategories())
          .then((cats) => {
            if (!cats.length) return []
            const picked = cats[Math.max(0, page - 2) % cats.length]
            return fetchYtmMoodCategoryPlaylists(picked?.id || '')
          })
          .catch(() => [])
      )
    }
    const buckets = await Promise.all(tasks)
    return { kind, page, list: interleaveArrays(buckets) }
  }
  if (kind === 'wy_hq_playlists') {
    const cat = params.cat || '全部'
    const list = await cachedProvider(`explore:wy_hq:${cat}`, () => fetchWyRecommendPlaylists(cat))
    return { kind, cat, list }
  }
  if (kind === 'tx_cat_playlists') {
    const catId = Number(params.cat) || 8
    const page = Math.max(Number(params.page) || 1, 1)
    const list = await cachedProvider(`explore:tx_cat:${catId}:${page}`, () => fetchTxPlaylistsByCategory(catId, page))
    return { kind, cat: catId, page, list }
  }
  if (kind === 'mg_tag_playlists') {
    const tagId = params.cat || ''
    const page = Math.max(Number(params.page) || 1, 1)
    const list = await cachedProvider(`explore:mg_tag:${tagId}:${page}`, () => fetchMgRecommendPlaylists(page, tagId))
    return { kind, cat: tagId, page, list }
  }
  if (kind === 'artists') {
    const src = params.source || 'wy'
    const page = Math.max(Number(params.page) || 1, 1)
    if (src === 'tx') {
      const area = Number(params.area ?? -100)
      const sex = Number(params.type ?? -100)
      const genre = Number(params.cat ?? -100)
      const index = Number(params.initial ?? -100)
      const list = await cachedProvider(`explore:tx_artists:${area}:${sex}:${genre}:${index}:${page}`, () => fetchTxArtists(area, sex, genre, index, page))
      return { kind, source: src, area, type: sex, cat: genre, initial: index, page, list }
    }
    if (src === 'kg') {
      const type = Number(params.type ?? 0)
      const sextype = Number(params.area ?? 0)
      const list = await cachedProvider(`explore:kg_artists:${type}:${sextype}:${page}`, () => fetchKgArtists(type, sextype, page))
      return { kind, source: src, type, area: sextype, page, list }
    }
    if (src === 'kw') {
      const cat = Number(params.cat ?? params.type ?? 0)
      const list = await cachedProvider(`explore:kw_artists:${cat}:${page}`, () => fetchKwArtists(cat, page))
      return { kind, source: src, cat, page, list }
    }
    if (src === 'deezer') {
      const list = await cachedProvider('explore:deezer_artists', () => fetchDeezerArtists(24))
      return { kind, source: src, page: 1, list }
    }
    const type = Number(params.type ?? -1)
    const area = Number(params.area ?? 7)
    const initial = Number(params.initial ?? -1)
    const list = await cachedProvider(`explore:wy_artists:${type}:${area}:${initial}:${page}`, () => fetchWyArtists(type, area, (page - 1) * 18, initial))
    return { kind, source: 'wy', type, area, initial, page, list }
  }
  if (kind === 'artist_songs') {
    const src = params.source || 'wy'
    const id = params.id || ''
    const page = Math.max(Number(params.page) || 1, 1)
    if (!id) throw new Error('Missing artist id')
    if (src === 'tx') {
      const list = await cachedProvider(`explore:tx_artist_songs:${id}:${page}`, () => fetchTxArtistSongs(id, page))
      return { kind, source: src, id, page, list }
    }
    if (src === 'kg') {
      const list = await cachedProvider(`explore:kg_artist_songs:${id}:${page}`, () => fetchKgArtistSongs(id, page))
      return { kind, source: src, id, page, list }
    }
    if (src === 'kw') {
      const list = await cachedProvider(`explore:kw_artist_songs:${id}`, () => fetchKwArtistSongs(id))
      return { kind, source: src, id, list }
    }
    if (src === 'deezer') {
      const raw = await cachedProvider(`explore:deezer_artist_songs:${id}`, () => fetchDeezerArtistSongs(id))
      const list = await convertSongsBatch(raw, DEFAULT_CONVERT_ORDER, 5, 25)
      return { kind, source: src, id, list }
    }
    const list = await cachedProvider(`explore:wy_artist_songs:${id}`, () => fetchWyArtistTopSongs(id))
    return { kind, source: 'wy', id, list }
  }
  if (kind === 'wy_artists') {
    const type = Number(params.type ?? -1)
    const area = Number(params.area ?? 7)
    const initial = Number(params.initial ?? -1)
    const page = Math.max(Number(params.page) || 1, 1)
    const list = await cachedProvider(`explore:wy_artists:${type}:${area}:${initial}:${page}`, () => fetchWyArtists(type, area, (page - 1) * 18, initial))
    return { kind, type, area, initial, page, list }
  }
  if (kind === 'wy_artist_songs') {
    const id = params.id || ''
    if (!id) throw new Error('Missing artist id')
    const list = await cachedProvider(`explore:wy_artist_songs:${id}`, () => fetchWyArtistTopSongs(id))
    return { kind, id, list }
  }
  if (kind === 'kw_artist_songs') {
    const id = params.id || ''
    if (!id) throw new Error('Missing artist id')
    const list = await cachedProvider(`explore:kw_artist_songs:${id}`, () => fetchKwArtistSongs(id))
    return { kind, id, list }
  }
  if (kind === 'wy_mvs' || kind === 'mvs') {
    const page = Math.max(Number(params.page) || 1, 1)
    const area = params.area || ''
    const channel = params.type || 'first'
    const src = params.source || (kind === 'wy_mvs' ? 'wy' : 'all')
    const tasks: Promise<DiscoverMv[]>[] = []
    if (src === 'all' || src === 'wy') {
      tasks.push(cachedProvider(`explore:wy_mvs:${channel}:${area || 'all'}:${page}`, () => fetchWyMvs((page - 1) * 12, area, channel)).catch(() => []))
    }
    if (src === 'all' || src === 'tx') {
      tasks.push(cachedProvider(`explore:tx_mvs:${area || 'all'}:${page}`, () => fetchTxMvs((page - 1) * 12, area)).catch(() => []))
    }
    if (src === 'all' || src === 'kw') {
      if (!area && channel === 'first') {
        tasks.push(cachedProvider(`explore:kw_mvs:${page}`, () => fetchKwMvs(page)).catch(() => []))
      }
    }
    const buckets = await Promise.all(tasks)
    return { kind, source: src, area, type: channel, page, list: interleaveArrays(buckets) }
  }
  if (kind === 'tx_mv_detail') {
    const id = params.id || ''
    if (!id) throw new Error('Missing mv id')
    const detail = await cachedProvider(`explore:tx_mv_detail:${id}`, () => fetchTxMvDetail(id))
    return { kind, id, detail }
  }
  if (kind === 'wy_mv_detail') {
    const id = params.id || ''
    if (!id) throw new Error('Missing mv id')
    const detail = await cachedProvider(`explore:wy_mv_detail:${id}`, () => fetchWyMvDetail(id))
    return { kind, id, detail }
  }
  if (kind === 'kw_mv_detail') {
    const id = params.id || ''
    if (!id) throw new Error('Missing mv id')
    const detail = await cachedProvider(`explore:kw_mv_detail:${id}`, () => fetchKwMvDetail(id))
    return { kind, id, detail }
  }
  if (kind === 'bili_music') {
    const list = await cachedProvider('overview:bili:music', fetchBilibiliMusicRank)
    return { kind, list }
  }
  if (kind === 'albums') {
    const src = params.source || 'all'
    const area = params.area || 'ALL'
    const page = Math.max(Number(params.page) || 1, 1)
    const offset = (page - 1) * 12
    const appleCountry = params.appleCountry || (area !== 'ALL' ? area : 'cn')
    if (src === 'apple') {
      const list = await cachedProvider(`explore:albums:apple:${appleCountry}`, () => fetchAppleNewAlbums(appleCountry, 25))
      return { kind, source: 'apple', area: appleCountry, page, list }
    }
    if (src === 'deezer') {
      const list = await cachedProvider('explore:albums:deezer', () => fetchDeezerNewAlbums(24))
      return { kind, source: 'deezer', page, list }
    }
    if (src === 'ytm') {
      const list = await cachedProvider('explore:albums:ytm', () => fetchYtmExplore().then((r) => r.albums))
      return { kind, source: 'ytm', page, list }
    }
    const txAreaMap: Record<string, number> = { ALL: 1, ZH: 1, EA: 3, KR: 4, JP: 5 }
    if (src === 'wy') {
      const wy = await cachedProvider(`explore:albums:wy:${area}:${page}`, () => fetchWyNewAlbums(area, offset)).catch(() => [] as DiscoverAlbum[])
      return { kind, source: 'wy', area, page, list: wy }
    }
    if (src === 'tx') {
      const tx = await cachedProvider(`explore:albums:tx:${area}:${page}`, () => fetchTxNewAlbums(txAreaMap[area] || 1, offset)).catch(() => [] as DiscoverAlbum[])
      return { kind, source: 'tx', area, page, list: tx }
    }
    const [wy, tx] = await Promise.all([
      cachedProvider(`explore:albums:wy:${area}:${page}`, () => fetchWyNewAlbums(area, offset)).catch(() => [] as DiscoverAlbum[]),
      cachedProvider(`explore:albums:tx:${area}:${page}`, () => fetchTxNewAlbums(txAreaMap[area] || 1, offset)).catch(() => [] as DiscoverAlbum[]),
    ])
    return { kind, area, page, list: interleaveArrays([wy, tx]) }
  }
  if (kind === 'apple_songs') {
    const country = params.appleCountry || params.area || 'cn'
    const raw = await cachedProvider(`explore:apple_songs:${country}`, () => fetchAppleNewSongs(country, 30))
    const list = await convertSongsBatch(raw, DEFAULT_CONVERT_ORDER, 5, 25)
    return { kind, appleCountry: country, list }
  }
  if (kind === 'apple_toplist_songs') {
    const idMatch = /^apple_([a-z]{2})_songs$/i.exec(params.id || '')
    const country = idMatch?.[1]?.toLowerCase() || params.appleCountry || params.area || 'cn'
    const raw = await cachedProvider(`explore:apple_toplist:${country}`, () => fetchAppleNewSongs(country, 50))
    const list = await convertSongsBatch(raw, DEFAULT_CONVERT_ORDER, 5, 30)
    return { kind, id: params.id || `apple_${country}_songs`, appleCountry: country, list }
  }
  if (kind === 'deezer_songs') {
    const raw = await cachedProvider('explore:deezer_songs', () => fetchDeezerNewSongs(30))
    const list = await convertSongsBatch(raw, DEFAULT_CONVERT_ORDER, 5, 25)
    return { kind, list }
  }
  if (kind === 'deezer_toplist_songs') {
    const id = params.id || ''
    if (!id) throw new Error('Missing deezer toplist id')
    const detail = await cachedProvider(`explore:deezer_toplist:${id}`, () => fetchDeezerPlaylistDetail(id))
    const list = await convertSongsBatch(detail.list, DEFAULT_CONVERT_ORDER, 5, 30)
    return { kind, id, info: detail.info, list }
  }
  if (kind === 'kg_home_rec') {
    const list = await fetchKgHomeDiscover()
    return { kind, list }
  }
  if (kind === 'wy_dj') {
    const page = Math.max(Number(params.page) || 1, 1)
    const limit = Math.min(Math.max(Number(params.limit) || 12, 1), 50)
    const offset = params.offset !== undefined ? Math.max(Number(params.offset) || 0, 0) : (page - 1) * limit
    if (params.cateId) {
      const cateId = String(params.cateId).trim()
      const list = await cachedProvider(`explore:wy_dj:cat:${cateId}:${limit}:${offset}`, () => fetchWyDjByCategory(cateId, limit, offset))
      return { kind, cateId, page, limit, offset, list }
    }
    if (params.type === 'hot' || params.type === 'new' || page > 1 || params.offset !== undefined) {
      const djType = params.type === 'new' ? 'new' : 'hot'
      const list = await cachedProvider(`explore:wy_dj:${djType}:${limit}:${offset}`, () => fetchWyDjToplist(djType, limit, offset))
      return { kind, type: djType, page, limit, offset, list }
    }
    const list = await cachedProvider('overview:podcasts:wy', fetchWyDjPrograms)
    return { kind, type: 'program', page: 1, limit: 12, list }
  }
  if (kind === 'wy_dj_catelist') {
    const list = await cachedProvider('explore:wy_dj_catelist', fetchWyDjCatelist, 6 * 60 * 60 * 1000)
    return { kind, list }
  }
  if (kind === 'album_detail') {
    const source = params.source || 'wy'
    const id = params.id || ''
    if (!id) throw new Error('Missing album id')
    const appleCountry = params.appleCountry || params.area || 'cn'
    const list = await cachedProvider(`explore:album_detail:${source}:${id}:${source === 'apple' ? appleCountry : ''}`, () =>
      fetchDiscoverAlbumSongs(source, id, appleCountry)
    )
    if (source === 'apple' || source === 'deezer' || source === 'ytm') {
      const converted = await convertSongsBatch(list, DEFAULT_CONVERT_ORDER, 5, 30)
      return { kind, source, id, list: converted }
    }
    return { kind, source, id, list }
  }
  throw new Error(`Unsupported explore kind: ${kind}`)
}

export async function getSceneTracks(options: {
  sceneId?: string
  preference?: 'familiar' | 'fresh'
  count?: number
  playedIds?: string[]
  page?: number
  convertOrder?: PlayableSourceId[]
  autoConvert?: boolean
  username?: string
}) {
  const count = Math.min(Math.max(Number(options.count) || 20, 1), 30)
  const convertOrder = normalizeConvertOrder(options.convertOrder)
  const actualSceneId = options.sceneId === '__qishui_personal__' ? undefined : options.sceneId
  const raw = actualSceneId?.startsWith('ytm_mood:')
    ? await fetchYtmSceneTracks(actualSceneId, count)
    : await fetchQishuiFeed({
        scene: actualSceneId,
        preference: actualSceneId ? undefined : options.preference,
        count,
        playedIds: options.playedIds,
        requestCount: options.page || 1,
        username: options.username,
      })
  let list = raw
  let convertedCount = 0
  if (options.autoConvert !== false && raw.length) {
    const converted = await convertSongsBatch(raw, convertOrder, 5, raw.length)
    convertedCount = converted.length
    const matchedQishuiIds = new Set(
      converted.map((s) => String(s.meta?.qishuiTrackId || '')).filter(Boolean)
    )
    const unmatched = raw.filter((s) => {
      const qid = String(s.meta?.qishuiTrackId || s.songId || s.id || '').replace(/^qishui_/, '')
      return qid && !matchedQishuiIds.has(qid)
    })
    list = [...converted, ...unmatched]
  }
  return {
    list: dedupeSongs(list),
    rawCount: raw.length,
    convertedCount,
  }
}

export async function getDiscoverPlaylistDetail(
  source: string,
  id: string,
  options: { page?: number; convertOrder?: PlayableSourceId[]; autoConvert?: boolean } = {}
) {
  const page = Math.max(Number(options.page) || 1, 1)
  const convertOrder = normalizeConvertOrder(options.convertOrder)
  if (source === 'qishui') {
    const detail = await fetchQishuiPlaylistDetail(id, 30)
    let list = detail.list
    if (options.autoConvert !== false && detail.list.length) {
      const headLimit = Math.min(10, detail.list.length)
      const headConverted = await convertSongsBatch(detail.list.slice(0, headLimit), convertOrder, 5, headLimit)
      list = [...headConverted, ...detail.list.slice(headLimit)]
    }
    return {
      ...detail.info,
      list,
      total: detail.list.length,
      page: 1,
      limit: 30,
      source: 'qishui',
    }
  }
  if (source === 'ytm') {
    const detail = await fetchYtmPlaylistDetail(id, 30)
    let list = detail.list
    if (options.autoConvert !== false && detail.list.length) {
      const headLimit = Math.min(10, detail.list.length)
      const headConverted = await convertSongsBatch(detail.list.slice(0, headLimit), convertOrder, 5, headLimit)
      list = [...headConverted, ...detail.list.slice(headLimit)]
    }
    return {
      ...detail.info,
      list,
      total: detail.list.length,
      page: 1,
      limit: 30,
      source: 'ytm',
    }
  }
  if (source === 'deezer') {
    const detail = await fetchDeezerPlaylistDetail(id)
    let list = detail.list
    if (options.autoConvert !== false && detail.list.length) {
      const headLimit = Math.min(10, detail.list.length)
      const headConverted = await convertSongsBatch(detail.list.slice(0, headLimit), convertOrder, 5, headLimit)
      list = [...headConverted, ...detail.list.slice(headLimit)]
    }
    return {
      ...detail.info,
      list,
      total: detail.list.length,
      page: 1,
      limit: 30,
      source: 'deezer',
    }
  }
  const api = musicSdk?.[source]?.songList
  if (!api?.getListDetail) throw new Error(`Unsupported playlist source: ${source}`)
  const data = await api.getListDetail(id, page)
  const list = (data?.list || [])
    .map((item: any) => normalizePlayableSong(item, source as PlayableSourceId))
    .filter((s: DiscoverSong | null): s is DiscoverSong => s !== null)
  return {
    ...data,
    list,
    source,
  }
}

async function resolveTxNumericId(seed: DiscoverSeedInput): Promise<string | null> {
  const candidateId = seed.songId
  if (seed.source === 'tx' && /^\d+$/.test(String(candidateId || '')) && Number(candidateId) > 0) {
    return String(candidateId)
  }
  if (!seed.name) return null
  const lead = String(seed.singer || '').split(/[、,，/&]/)[0]?.trim() || ''
  const keyword = [seed.name, lead].filter(Boolean).join(' ')
  try {
    const res = await musicSdk.tx?.musicSearch?.search(keyword, 1, 8)
    const list: any[] = res?.list || []
    if (seed.source === 'tx' && seed.songmid) {
      const exact = list.find((item) => String(item.songmid) === String(seed.songmid) && /^\d+$/.test(String(item.songId || item.id || '')))
      if (exact) return String(exact.songId || exact.id)
    }
    const targetName = normalizeSongName(seed.name)
    const match = list.find((item) =>
      normalizeSongName(item.name) === targetName &&
      /^\d+$/.test(String(item.songId || item.id || ''))
    )
    return match ? String(match.songId || match.id) : null
  } catch {
    return null
  }
}

function withReason(songs: DiscoverSong[], reason: string): DiscoverSong[] {
  return songs.map((s) => (s.reason ? s : { ...s, reason }))
}

export async function recommendFromSeeds(
  seeds: DiscoverSeedInput[],
  options: { sources?: DiscoverSourceId[]; convertOrder?: PlayableSourceId[]; limit?: number; excludeIds?: string[]; username?: string } = {}
) {
  const validSeeds = (Array.isArray(seeds) ? seeds : []).filter((s) => s?.name?.trim()).slice(0, 5)
  if (!validSeeds.length) return { list: [], strategy: 'none', seedCount: 0 }

  const sources = normalizeSourceList(options.sources, ['tx', 'wy', 'kg'])
  const convertOrder = normalizeConvertOrder(options.convertOrder)
  const limit = Math.min(Math.max(Number(options.limit) || 24, 1), 100)

  const excludeKeys = new Set<string>(Array.isArray(options.excludeIds) ? options.excludeIds.map(String) : [])
  for (const s of validSeeds) {
    if (s.id) excludeKeys.add(String(s.id))
    const lead = String(s.singer || '').split(/[、,，/&]/)[0]?.trim().toLowerCase()
    excludeKeys.add(`${normalizeSongName(s.name)}::${lead}`)
  }

  // L1 强相似层：真正针对种子歌曲做相似关联推荐（QQ 相似歌曲 + YTM 单曲电台 + Deezer 检索衍生）
  const l1Tasks: Promise<DiscoverSong[]>[] = []
  if (sources.includes('tx')) {
    const txSeeds = validSeeds.slice(0, 3)
    for (const seed of txSeeds) {
      l1Tasks.push((async () => {
        const txId = await resolveTxNumericId(seed)
        if (!txId) return [] as DiscoverSong[]
        const res = await fetchTxSimilarBySongId(txId).catch(() => [])
        return withReason(res, `因《${seed.name}》相似推荐`)
      })())
    }
  }
  if (sources.includes('ytm')) {
    l1Tasks.push((async () => {
      if (!(await isYtmAvailable())) return [] as DiscoverSong[]
      const seed = validSeeds[0]
      const lead = String(seed.singer || '').split(/[、,，/&]/)[0]?.trim() || ''
      const videoId = (seed.source === 'ytm' && seed.songId)
        ? String(seed.songId)
        : await searchYtmVideoId(seed.name, lead).catch(() => null)
      if (!videoId) return [] as DiscoverSong[]
      const ytmRaw = await fetchYtmRadioByVideoId(videoId, 18).catch(() => [])
      const converted = ytmRaw.length ? await convertSongsBatch(ytmRaw, convertOrder, 5, 14) : []
      return withReason(converted, `因《${seed.name}》电台推荐`)
    })())
  }
  if (sources.includes('deezer')) {
    l1Tasks.push((async () => {
      const seed = validSeeds[0]
      const lead = String(seed.singer || '').split(/[、,，/&]/)[0]?.trim() || ''
      const dzRaw = await searchDeezerTracks(`${seed.name} ${lead}`.trim(), 10).catch(() => [])
      const converted = dzRaw.length ? await convertSongsBatch(dzRaw, convertOrder, 5, 10) : []
      return withReason(converted, `来自「${seed.name}」衍生推荐`)
    })())
  }

  const l1Buckets = await Promise.all(l1Tasks)
  let merged = dedupeSongs(interleaveArrays(l1Buckets), excludeKeys)

  // L1 二跳扩展：若结果不足且启用了 QQ，取前 2 首 QQ 结果继续找相似
  if (merged.length > 0 && merged.length < limit && sources.includes('tx')) {
    const hopSeeds = merged.filter((s) => s.source === 'tx' && s.songId).slice(0, 2)
    if (hopSeeds.length) {
      const hopResults = await Promise.all(
        hopSeeds.map(async (s) => {
          const res = await fetchTxSimilarBySongId(s.songId!).catch(() => [])
          return withReason(res, `来自「${s.name}」衍生推荐`)
        })
      )
      merged = dedupeSongs([...merged, ...interleaveArrays(hopResults)], excludeKeys)
    }
  }

  // L2 多歌手关联扩展层：当强相似层不足时，取多个种子的主唱到用户启用的平台拉取同歌手热门歌曲
  if (merged.length < limit) {
    const artists = Array.from(
      new Set(
        validSeeds
          .map((s) => String(s.singer || '').split(/[、,，/&]/)[0]?.trim())
          .filter(Boolean)
      )
    ).slice(0, 3)
    const playableConfigured = sources.filter((s): s is PlayableSourceId => ['wy', 'tx', 'kg', 'kw'].includes(s))
    const searchPlatforms = playableConfigured.length ? playableConfigured.slice(0, 3) : [convertOrder[0] || 'tx']
    if (artists.length) {
      const l2Buckets = await Promise.all(
        artists.flatMap((artist) =>
          searchPlatforms.map(async (plat) => {
            try {
              const res = await musicSdk?.[plat]?.musicSearch?.search(artist, 1, 8)
              const rawList: any[] = Array.isArray(res?.list) ? res.list : []
              const songs = rawList
                .map((item: any) => normalizePlayableSong(item, plat))
                .filter((s: DiscoverSong | null): s is DiscoverSong => s !== null)
              return withReason(songs, `来自「${artist}」热门曲目`)
            } catch {
              return [] as DiscoverSong[]
            }
          })
        )
      )
      merged = dedupeSongs([...merged, ...interleaveArrays(l2Buckets)], excludeKeys)
    }
  }

  // L3 通用发现流兜底层：仅在 L1 + L2 仍不足且勾选了酷狗/汽水时补足末尾
  if (merged.length < limit) {
    const l3Tasks: Promise<DiscoverSong[]>[] = []
    if (sources.includes('kg')) {
      l3Tasks.push(
        fetchKgHomeDiscover()
          .then((res) => withReason(res, '雷达为你精选'))
          .catch(() => [])
      )
    }
    if (sources.includes('qishui')) {
      l3Tasks.push(
        fetchQishuiFeed({ preference: 'fresh', count: 10, username: options.username })
          .then((qRaw) => (qRaw.length ? convertSongsBatch(qRaw, convertOrder, 5, 10) : []))
          .then((res) => withReason(res, '雷达为你精选'))
          .catch(() => [])
      )
    }
    if (l3Tasks.length) {
      const l3Buckets = await Promise.all(l3Tasks)
      merged = dedupeSongs([...merged, ...interleaveArrays(l3Buckets)], excludeKeys)
    }
  }

  return {
    list: merged.slice(0, limit),
    strategy: merged.length ? 'multi-seed' : 'none',
    seedCount: validSeeds.length,
  }
}

export async function convertSingleSong(song: DiscoverSong, convertOrder?: PlayableSourceId[]) {
  return convertSongToPlayable(song, normalizeConvertOrder(convertOrder), true)
}

/**
 * 批量按需获取单个榜单的前 3 首预览歌曲（用于前端动态展开“更多榜单”时补全）
 */
export async function getToplistPreviews(
  items: Array<{ source: string; id: string }>
): Promise<Record<string, Array<{ name: string; singer: string }>>> {
  const normalized: Array<{ source: string; id: string; key: string }> = []
  const seen = new Set<string>()
  for (const raw of Array.isArray(items) ? items : []) {
    const source = String(raw?.source || '').trim().toLowerCase()
    const id = String(raw?.id || '').trim()
    if (!source || !id) continue
    const key = `${source}:${id}`
    if (seen.has(key)) continue
    seen.add(key)
    normalized.push({ source, id, key })
    if (normalized.length >= 30) break
  }

  const previews: Record<string, Array<{ name: string; singer: string }>> = {}
  if (!normalized.length) return previews

  const fetchOne = async (source: string, id: string): Promise<Array<{ name: string; singer: string }>> => {
    if (source === 'kw') return fetchKwToplistPreviewById(id)
    if (source === 'mg') return fetchMgToplistPreviewById(id)
    if (source === 'wy' || source === 'tx' || source === 'kg') {
      const api = musicSdk?.[source]?.leaderboard
      if (!api || typeof api.getList !== 'function') return []
      const res = await api.getList(id, 1)
      const list = Array.isArray(res?.list) ? res.list : []
      return list
        .slice(0, 3)
        .map((tr: any) => ({
          name: String(tr?.name || '').trim(),
          singer: String(tr?.singer || '').trim(),
        }))
        .filter((tr: { name: string; singer: string }) => tr.name)
    }
    return []
  }

  let cursor = 0
  const concurrency = Math.min(6, normalized.length)
  const workers = Array.from({ length: concurrency }, async () => {
    while (cursor < normalized.length) {
      const item = normalized[cursor++]
      if (!item) continue
      try {
        const tracks = await cachedProvider(
          `toplist_preview:${item.key}`,
          () => fetchOne(item.source, item.id),
          30 * 60 * 1000
        )
        if (Array.isArray(tracks) && tracks.length) {
          previews[item.key] = tracks.slice(0, 3)
        }
      } catch {
        // 单个榜单预览获取失败不影响其他榜单
      }
    }
  })
  await Promise.all(workers)
  return previews
}
