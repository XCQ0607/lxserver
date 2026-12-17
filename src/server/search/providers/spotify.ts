import crypto from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import path from 'node:path'
import { formatPlayTime } from '@/modules/utils/index.js'
import {
  getProxyAgent,
  isNetworkFailureError,
  markHostProxyResult,
  resolveSmartProxyAgent,
} from '@/modules/utils/proxy.js'
import type { DiscoverSong } from '@/server/discover/types'
import type {
  ExtendedAlbumItem,
  ExtendedAlbumSongsResult,
  ExtendedArtistAlbumItem,
  ExtendedArtistDetail,
  ExtendedSearchListResult,
  ExtendedSearchProvider,
  ExtendedSingerItem,
} from '../types'

const SPOTIFY_OPEN_URL = 'https://open.spotify.com/'
const SPOTIFY_WEB_TOKEN_URL = 'https://open.spotify.com/api/token'
const SPOTIFY_CLIENT_TOKEN_URL = 'https://clienttoken.spotify.com/v1/clienttoken'
const SPOTIFY_PATHFINDER_URL = 'https://api-partner.spotify.com/pathfinder/v2/query'
const SPOTIFY_CDN_PREFIX = 'https://open.spotifycdn.com/cdn/build/web-player/'
const SPOTIFY_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

interface PathfinderBundleState {
  clientVersion: string
  buildVersion: string
  totpSecret: string
  totpVersion: number
  hashes: Record<string, string>
  loadedAt: number
}

interface PathfinderAuthState {
  clientId: string
  accessToken: string
  clientToken: string
  expiresAtMs: number
  deviceId: string
}

let bundleState: PathfinderBundleState | null = null
let bundleInitPromise: Promise<PathfinderBundleState> | null = null
let authState: PathfinderAuthState | null = null
let authInitPromise: Promise<PathfinderAuthState> | null = null

const BUNDLE_TTL_MS = 12 * 60 * 60 * 1000
const WANTED_CHUNKS = new Set(['xpui-routes-search', 'xpui-routes-artist', 'xpui-routes-album'])

function getCacheFilePath(): string | null {
  const dataPath = (global as any).lx?.dataPath
  if (!dataPath || typeof dataPath !== 'string') return null
  return path.join(dataPath, 'spotify_pathfinder_cache.json')
}

function loadDiskBundleCache(): PathfinderBundleState | null {
  try {
    const file = getCacheFilePath()
    if (!file || !fs.existsSync(file)) return null
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (
      parsed &&
      typeof parsed.clientVersion === 'string' &&
      typeof parsed.totpSecret === 'string' &&
      typeof parsed.totpVersion === 'number' &&
      parsed.hashes &&
      typeof parsed.hashes === 'object' &&
      parsed.hashes.searchTracks
    ) {
      return parsed as PathfinderBundleState
    }
  } catch {
    // ignore corrupt disk cache
  }
  return null
}

function saveDiskBundleCache(state: PathfinderBundleState): void {
  try {
    const file = getCacheFilePath()
    if (!file) return
    fs.writeFileSync(file, JSON.stringify(state), 'utf8')
  } catch {
    // ignore disk cache write failure
  }
}

function doHttpsRequest(
  url: string,
  options: {
    method: 'GET' | 'POST'
    headers: Record<string, string>
    body?: string
    agent?: any
    timeoutMs?: number
    rawText?: boolean
  }
): Promise<{ statusCode: number; body: any }> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      url,
      {
        method: options.method,
        agent: options.agent,
        timeout: options.timeoutMs || 15000,
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          if (options.rawText) {
            return resolve({ statusCode: res.statusCode || 0, body: text })
          }
          let body: any = null
          try {
            body = JSON.parse(text)
          } catch {
            body = text
          }
          resolve({ statusCode: res.statusCode || 0, body })
        })
      }
    )
    req.on('timeout', () => req.destroy(new Error('Spotify request timeout')))
    req.on('error', reject)
    if (options.body) req.write(options.body)
    req.end()
  })
}

async function requestWithAppProxy(
  url: string,
  options: {
    method: 'GET' | 'POST'
    headers: Record<string, string>
    body?: string
    timeoutMs?: number
    rawText?: boolean
  }
): Promise<{ statusCode: number; body: any }> {
  const { agent, mode } = await resolveSmartProxyAgent(url, 'app')
  if (mode !== 'auto-direct') {
    return doHttpsRequest(url, { ...options, agent })
  }
  try {
    const res = await doHttpsRequest(url, { ...options, timeoutMs: Math.min(options.timeoutMs || 15000, 3500) })
    markHostProxyResult(url, 'app', 'direct')
    return res
  } catch (err) {
    if (!isNetworkFailureError(err)) throw err
    markHostProxyResult(url, 'app', 'proxy')
    const proxyAgent = await getProxyAgent(url, 'app')
    return doHttpsRequest(url, { ...options, agent: proxyAgent })
  }
}

// ==================== Anonymous Web-Player TOTP + Pathfinder v2 (SpotAPI protocol) ====================

function decodeTotpSecret(secret: string): Buffer {
  let digits = ''
  for (let i = 0; i < secret.length; i++) {
    digits += String(secret.charCodeAt(i) ^ ((i % 33) + 9))
  }
  return Buffer.from(digits, 'ascii')
}

function generateTotp(secretBytes: Buffer, timestampSec = Date.now() / 1000): string {
  const counter = BigInt(Math.floor(timestampSec / 30))
  const buf = Buffer.alloc(8)
  buf.writeBigUInt64BE(counter)
  const digest = crypto.createHmac('sha1', secretBytes).update(buf).digest()
  const offset = digest[digest.length - 1] & 0x0f
  const code = (digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000
  return String(code).padStart(6, '0')
}

function extractQueryHashes(jsCode: string, target: Record<string, string>): void {
  const re = /"([^"]+)",\s*"(?:query|mutation)",\s*"([0-9a-f]{64})"/g
  let m: RegExpExecArray | null
  while ((m = re.exec(jsCode)) !== null) {
    target[m[1]] = m[2]
  }
}

function extractChunkUrls(webPlayerJs: string): string[] {
  const loaderIdx = webPlayerJs.search(/\.u\s*=\s*(?:[\w$]+\s*=>|function\s*\()/)
  const slice = loaderIdx >= 0 ? webPlayerJs.slice(loaderIdx) : webPlayerJs
  const mapRe = /\{\d+:"[^"]+"(?:,\d+:"[^"]+")*\}/g
  const rawMaps: Array<Record<string, string>> = []
  let m: RegExpExecArray | null
  while ((m = mapRe.exec(slice)) !== null && rawMaps.length < 2) {
    const obj: Record<string, string> = {}
    const pairRe = /(\d+):"([^"]+)"/g
    let pm: RegExpExecArray | null
    while ((pm = pairRe.exec(m[0])) !== null) {
      obj[pm[1]] = pm[2]
    }
    rawMaps.push(obj)
  }
  if (rawMaps.length < 2) return []
  const scoreHex = (o: Record<string, string>) => Object.values(o).filter((v) => /^[0-9a-f]{8,}$/.test(v)).length
  const [hashMap, nameMap] = scoreHex(rawMaps[0]) >= scoreHex(rawMaps[1])
    ? [rawMaps[0], rawMaps[1]]
    : [rawMaps[1], rawMaps[0]]
  const urls: string[] = []
  for (const [k, name] of Object.entries(nameMap)) {
    if (WANTED_CHUNKS.has(name) && hashMap[k]) {
      urls.push(`${SPOTIFY_CDN_PREFIX}${name}.${hashMap[k]}.js`)
    }
  }
  return urls
}

async function loadPathfinderBundles(forceRefresh = false): Promise<PathfinderBundleState> {
  if (!forceRefresh) {
    if (bundleState && Date.now() - bundleState.loadedAt < BUNDLE_TTL_MS) {
      return bundleState
    }
    if (!bundleState) {
      const disk = loadDiskBundleCache()
      if (disk && Date.now() - disk.loadedAt < BUNDLE_TTL_MS) {
        bundleState = disk
        return disk
      }
    }
  }
  if (bundleInitPromise) return bundleInitPromise

  bundleInitPromise = (async () => {
    const homeRes = await requestWithAppProxy(SPOTIFY_OPEN_URL, {
      method: 'GET',
      headers: { 'User-Agent': SPOTIFY_UA, Accept: 'text/html' },
      rawText: true,
      timeoutMs: 15000,
    })
    if (homeRes.statusCode !== 200 || typeof homeRes.body !== 'string') {
      throw new Error(`Spotify web player HTML HTTP ${homeRes.statusCode}`)
    }
    const html = homeRes.body
    const cfgMatch = html.match(/<script\s+id=["']appServerConfig["'][^>]*>([^<]+)<\/script>/)
    if (!cfgMatch?.[1]) {
      throw new Error('Spotify appServerConfig not found')
    }
    const serverCfg = JSON.parse(Buffer.from(cfgMatch[1].trim(), 'base64').toString('utf8'))
    const clientVersion = String(serverCfg?.clientVersion || '')
    const buildVersion = String(serverCfg?.buildVersion || '')

    if (!forceRefresh) {
      const disk = loadDiskBundleCache()
      if (disk && disk.buildVersion === buildVersion && disk.hashes.searchTracks) {
        disk.loadedAt = Date.now()
        bundleState = disk
        saveDiskBundleCache(disk)
        return disk
      }
    }

    const jsUrls = [...new Set(
      [...html.matchAll(/["'](https?:\/\/[^"']+\.js(?:\?[^"']*)?)["']/gi)]
        .map((m) => m[1])
        .filter((u) => u.includes('spotify'))
    )]
    const wpUrl = jsUrls.find((u) => u.includes('/web-player.'))
    if (!wpUrl) throw new Error('Spotify web-player bundle URL not found')

    const wpRes = await requestWithAppProxy(wpUrl, {
      method: 'GET',
      headers: { 'User-Agent': SPOTIFY_UA },
      rawText: true,
      timeoutMs: 20000,
    })
    if (wpRes.statusCode !== 200 || typeof wpRes.body !== 'string') {
      throw new Error(`Spotify web-player bundle HTTP ${wpRes.statusCode}`)
    }
    const wpJs = wpRes.body

    const secretMatches = [...wpJs.matchAll(/secret\s*:\s*(["'])(.*?)\1\s*,?\s*version\s*:\s*(\d+)/gs)]
      .map((m) => ({ secret: m[2], version: Number(m[3]) }))
      .filter((s) => s.secret && Number.isFinite(s.version))
      .sort((a, b) => b.version - a.version)
    if (!secretMatches.length) {
      throw new Error('Spotify TOTP secret not found in web-player bundle')
    }

    const hashes: Record<string, string> = {}
    extractQueryHashes(wpJs, hashes)

    const chunkUrls = extractChunkUrls(wpJs)
    await Promise.all(
      chunkUrls.map(async (chunkUrl) => {
        try {
          const cr = await requestWithAppProxy(chunkUrl, {
            method: 'GET',
            headers: { 'User-Agent': SPOTIFY_UA },
            rawText: true,
            timeoutMs: 15000,
          })
          if (cr.statusCode === 200 && typeof cr.body === 'string') {
            extractQueryHashes(cr.body, hashes)
          }
        } catch {
          // non-fatal chunk failure
        }
      })
    )

    const nextState: PathfinderBundleState = {
      clientVersion,
      buildVersion,
      totpSecret: secretMatches[0].secret,
      totpVersion: secretMatches[0].version,
      hashes,
      loadedAt: Date.now(),
    }
    bundleState = nextState
    saveDiskBundleCache(nextState)
    return nextState
  })()

  try {
    return await bundleInitPromise
  } finally {
    bundleInitPromise = null
  }
}

async function ensurePathfinderAuth(forceRefresh = false): Promise<{ auth: PathfinderAuthState; bundle: PathfinderBundleState }> {
  const bundle = await loadPathfinderBundles(false)
  if (!forceRefresh && authState && authState.expiresAtMs > Date.now() + 60_000) {
    return { auth: authState, bundle }
  }
  if (authInitPromise) {
    const auth = await authInitPromise
    return { auth, bundle }
  }

  authInitPromise = (async () => {
    const activeBundle = forceRefresh ? await loadPathfinderBundles(false) : bundle
    const totp = generateTotp(decodeTotpSecret(activeBundle.totpSecret))
    const tokenUrl = `${SPOTIFY_WEB_TOKEN_URL}?reason=init&productType=web-player&totp=${totp}&totpServer=${totp}&totpVer=${activeBundle.totpVersion}`
    const tokRes = await requestWithAppProxy(tokenUrl, {
      method: 'GET',
      headers: {
        'User-Agent': SPOTIFY_UA,
        Accept: 'application/json',
        Origin: 'https://open.spotify.com',
        Referer: 'https://open.spotify.com/',
      },
      timeoutMs: 12000,
    })
    if (tokRes.statusCode !== 200 || !tokRes.body?.accessToken || !tokRes.body?.clientId) {
      if (!forceRefresh) {
        const freshBundle = await loadPathfinderBundles(true)
        const freshTotp = generateTotp(decodeTotpSecret(freshBundle.totpSecret))
        const retryRes = await requestWithAppProxy(
          `${SPOTIFY_WEB_TOKEN_URL}?reason=init&productType=web-player&totp=${freshTotp}&totpServer=${freshTotp}&totpVer=${freshBundle.totpVersion}`,
          {
            method: 'GET',
            headers: {
              'User-Agent': SPOTIFY_UA,
              Accept: 'application/json',
              Origin: 'https://open.spotify.com',
              Referer: 'https://open.spotify.com/',
            },
            timeoutMs: 12000,
          }
        )
        if (retryRes.statusCode !== 200 || !retryRes.body?.accessToken || !retryRes.body?.clientId) {
          throw new Error(`Spotify anonymous token HTTP ${retryRes.statusCode}`)
        }
        tokRes.body = retryRes.body
      } else {
        throw new Error(`Spotify anonymous token HTTP ${tokRes.statusCode}`)
      }
    }

    const clientId = String(tokRes.body.clientId)
    const accessToken = String(tokRes.body.accessToken)
    const expiresAtMs = Number(tokRes.body.accessTokenExpirationTimestampMs) || (Date.now() + 30 * 60 * 1000)
    const deviceId = authState?.deviceId || crypto.randomUUID()

    const ctPayload = JSON.stringify({
      client_data: {
        client_version: (bundleState || activeBundle).clientVersion,
        client_id: clientId,
        js_sdk_data: {
          device_brand: 'unknown',
          device_model: 'unknown',
          os: 'windows',
          os_version: 'NT 10.0',
          device_id: deviceId,
          device_type: 'computer',
        },
      },
    })
    const ctRes = await requestWithAppProxy(SPOTIFY_CLIENT_TOKEN_URL, {
      method: 'POST',
      headers: {
        'User-Agent': SPOTIFY_UA,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'Content-Length': String(Buffer.byteLength(ctPayload)),
      },
      body: ctPayload,
      timeoutMs: 12000,
    })
    const clientToken = String(ctRes.body?.granted_token?.token || '')
    if (ctRes.statusCode !== 200 || !clientToken) {
      throw new Error(`Spotify client-token HTTP ${ctRes.statusCode}`)
    }

    const nextAuth: PathfinderAuthState = {
      clientId,
      accessToken,
      clientToken,
      expiresAtMs,
      deviceId,
    }
    authState = nextAuth
    return nextAuth
  })()

  try {
    const auth = await authInitPromise
    return { auth, bundle: bundleState || bundle }
  } finally {
    authInitPromise = null
  }
}

export async function pathfinderQuery(operationName: string, variables: Record<string, unknown>, retried = false): Promise<any> {
  const { auth, bundle } = await ensurePathfinderAuth(false)
  let sha256Hash = bundle.hashes[operationName]
  if (!sha256Hash) {
    const refreshed = await loadPathfinderBundles(true)
    sha256Hash = refreshed.hashes[operationName]
  }
  if (!sha256Hash) {
    throw new Error(`Spotify Pathfinder operation hash missing: ${operationName}`)
  }

  const payload = JSON.stringify({
    variables,
    operationName,
    extensions: {
      persistedQuery: {
        version: 1,
        sha256Hash,
      },
    },
  })
  const res = await requestWithAppProxy(SPOTIFY_PATHFINDER_URL, {
    method: 'POST',
    headers: {
      'User-Agent': SPOTIFY_UA,
      Authorization: `Bearer ${auth.accessToken}`,
      'client-token': auth.clientToken,
      'spotify-app-version': bundle.clientVersion,
      'app-platform': 'WebPlayer',
      Accept: 'application/json',
      'Content-Type': 'application/json;charset=UTF-8',
      'Content-Length': String(Buffer.byteLength(payload)),
      Origin: 'https://open.spotify.com',
      Referer: 'https://open.spotify.com/',
    },
    body: payload,
    timeoutMs: 12000,
  })

  if (res.statusCode === 401 && !retried) {
    authState = null
    await ensurePathfinderAuth(true)
    return pathfinderQuery(operationName, variables, true)
  }
  if (res.statusCode !== 200 || !res.body?.data) {
    const errMsg = res.body?.errors?.[0]?.message || `HTTP ${res.statusCode}`
    if (!retried && /PersistedQueryNotFound/i.test(String(errMsg))) {
      await loadPathfinderBundles(true)
      return pathfinderQuery(operationName, variables, true)
    }
    throw new Error(`Spotify Pathfinder ${operationName} failed: ${errMsg}`)
  }
  return res.body.data
}

// ==================== Normalizers ====================

function extractUriId(uri?: string): string {
  const s = String(uri || '').trim()
  if (!s) return ''
  const parts = s.split(':')
  return parts[parts.length - 1] || s
}

function pickImageSource(sources: any): string {
  if (!Array.isArray(sources) || !sources.length) return ''
  const medium = sources.find((img: any) => Number(img?.width) >= 300 && Number(img?.width) <= 640)
  return String((medium || sources[0])?.url || '')
}

function formatReleaseDate(dateObj: any): string | undefined {
  if (!dateObj) return undefined
  if (typeof dateObj === 'string') return dateObj.slice(0, 10)
  if (typeof dateObj.isoString === 'string') return dateObj.isoString.slice(0, 10)
  if (dateObj.year) {
    const y = String(dateObj.year)
    const m = dateObj.month ? String(dateObj.month).padStart(2, '0') : ''
    const d = dateObj.day ? String(dateObj.day).padStart(2, '0') : ''
    return [y, m, d].filter(Boolean).join('-')
  }
  return undefined
}

function normalizePathfinderTrack(
  raw: any,
  albumFallback?: { id?: string; name?: string; img?: string }
): DiscoverSong | null {
  const t = raw?.item?.data || raw?.track || raw?.data || raw
  if (!t || !t.name) return null
  const id = String(t.id || extractUriId(t.uri)).trim()
  if (!id) return null
  const artistItems: any[] = Array.isArray(t.artists?.items) ? t.artists.items : []
  const singer = artistItems
    .map((a) => String(a?.profile?.name || a?.name || '').trim())
    .filter(Boolean)
    .join('、') || '未知歌手'
  const albumObj = t.albumOfTrack || t.album || {}
  const albumName = String(albumObj?.name || albumFallback?.name || '')
  const albumId = extractUriId(albumObj?.uri) || (albumObj?.id ? String(albumObj.id) : albumFallback?.id)
  const img = pickImageSource(albumObj?.coverArt?.sources) || albumFallback?.img || ''
  const durationMs = Number(t.duration?.totalMilliseconds || t.duration_ms || 0)
  return {
    id: `spotify_${id}`,
    songId: id,
    name: String(t.name),
    singer,
    albumName,
    ...(albumId ? { albumId } : {}),
    interval: durationMs > 0 ? formatPlayTime(Math.floor(durationMs / 1000)) : '',
    img,
    source: 'spotify',
    needsConvert: true,
    _discoverSource: 'spotify',
    url: `https://open.spotify.com/track/${id}`,
    meta: {
      songId: id,
      albumName,
      picUrl: img,
      ...(albumId ? { albumId } : {}),
    },
  }
}

// ==================== Provider ====================

export const spotifySearchProvider: ExtendedSearchProvider = {
  id: 'spotify',
  name: 'Spotify',
  shortName: 'Spotify',
  playable: false,
  requiresProxy: true,
  requiresCredentials: false,
  capabilities: { song: true, singer: true, album: true },
  missingFieldsNote: '支持搜索歌曲、歌手与专辑',

  async checkAvailability() {
    return { available: true }
  },

  async searchSongs(keyword, page, limit): Promise<ExtendedSearchListResult<DiscoverSong>> {
    const safeLimit = Math.min(Math.max(Number(limit) || 30, 1), 50)
    const safePage = Math.max(1, Number(page) || 1)
    const offset = (safePage - 1) * safeLimit

    const data = await pathfinderQuery('searchTracks', {
      searchTerm: keyword,
      offset,
      limit: safeLimit,
      numberOfTopResults: Math.min(safeLimit, 10),
      includeAudiobooks: false,
      includeArtistHasConcertsField: false,
      includePreReleases: false,
      includeAuthors: false,
    })
    const container = data?.searchV2?.tracksV2 || {}
    const items: any[] = Array.isArray(container.items) ? container.items : []
    const list = items
      .map((item) => normalizePathfinderTrack(item))
      .filter((s: DiscoverSong | null): s is DiscoverSong => s !== null)
    const total = Number(container.totalCount || list.length)
    const allPage = Math.max(1, Math.ceil(total / safeLimit))
    return {
      list,
      total,
      allPage,
      pageSize: safeLimit,
      fetchedPages: safePage,
      hasMore: offset + list.length < total && list.length > 0,
      source: 'spotify',
    }
  },

  async searchSingers(keyword, page, limit): Promise<ExtendedSearchListResult<ExtendedSingerItem>> {
    const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 50)
    const safePage = Math.max(1, Number(page) || 1)
    const offset = (safePage - 1) * safeLimit

    const data = await pathfinderQuery('searchArtists', {
      searchTerm: keyword,
      offset,
      limit: safeLimit,
      numberOfTopResults: Math.min(safeLimit, 10),
      includeAudiobooks: false,
      includeArtistHasConcertsField: false,
      includePreReleases: false,
      includeAuthors: false,
    })
    const container = data?.searchV2?.artists || {}
    const items: any[] = Array.isArray(container.items) ? container.items : []
    const list: ExtendedSingerItem[] = items
      .map((entry: any) => entry?.data)
      .filter((a: any) => a?.uri && a?.profile?.name)
      .map((a: any): ExtendedSingerItem => ({
        id: extractUriId(a.uri),
        name: String(a.profile.name),
        picUrl: pickImageSource(a.visuals?.avatarImage?.sources),
        source: 'spotify',
      }))
    const total = Number(container.totalCount || list.length)
    const allPage = Math.max(1, Math.ceil(total / safeLimit))
    return {
      list,
      total,
      allPage,
      pageSize: safeLimit,
      fetchedPages: safePage,
      hasMore: offset + list.length < total && list.length > 0,
      source: 'spotify',
    }
  },

  async searchAlbums(keyword, page, limit): Promise<ExtendedSearchListResult<ExtendedAlbumItem>> {
    const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 50)
    const safePage = Math.max(1, Number(page) || 1)
    const offset = (safePage - 1) * safeLimit

    const data = await pathfinderQuery('searchAlbums', {
      searchTerm: keyword,
      offset,
      limit: safeLimit,
      numberOfTopResults: Math.min(safeLimit, 10),
      includeAudiobooks: false,
      includeArtistHasConcertsField: false,
      includePreReleases: false,
      includeAuthors: false,
    })
    const container = data?.searchV2?.albumsV2 || {}
    const items: any[] = Array.isArray(container.items) ? container.items : []
    const list: ExtendedAlbumItem[] = items
      .map((entry: any) => entry?.data)
      .filter((a: any) => a?.uri && a?.name)
      .map((a: any): ExtendedAlbumItem => {
        const artists: any[] = Array.isArray(a.artists?.items) ? a.artists.items : []
        return {
          id: extractUriId(a.uri),
          name: String(a.name),
          picUrl: pickImageSource(a.coverArt?.sources),
          artistName: artists.map((x) => x?.profile?.name || x?.name).filter(Boolean).join('、'),
          artistId: artists[0]?.uri ? extractUriId(artists[0].uri) : undefined,
          publishTime: formatReleaseDate(a.date),
          source: 'spotify',
        }
      })
    const total = Number(container.totalCount || list.length)
    const allPage = Math.max(1, Math.ceil(total / safeLimit))
    return {
      list,
      total,
      allPage,
      pageSize: safeLimit,
      fetchedPages: safePage,
      hasMore: offset + list.length < total && list.length > 0,
      source: 'spotify',
    }
  },

  async getArtistDetail(id): Promise<ExtendedArtistDetail> {
    const data = await pathfinderQuery('queryArtistOverview', {
      uri: `spotify:artist:${id}`,
      locale: '',
      preReleaseV2: false,
      includeMusicVideoPreviews: false,
    })
    const artist = data?.artistUnion || {}
    const followers = Number(artist.stats?.followers || 0)
    const monthly = Number(artist.stats?.monthlyListeners || 0)
    const bio = String(artist.profile?.biography?.text || '').replace(/<[^>]+>/g, '').trim()
    const statsText = [
      monthly > 0 ? `月听众 ${monthly.toLocaleString()}` : '',
      followers > 0 ? `关注 ${followers.toLocaleString()}` : '',
    ].filter(Boolean).join(' · ')
    const albumCount =
      Number(artist.discography?.albums?.totalCount || 0) +
      Number(artist.discography?.singles?.totalCount || 0)
    const releaseGroups = [
      ...(artist.discography?.albums?.items || []),
      ...(artist.discography?.singles?.items || []),
      ...(artist.discography?.popularReleasesAlbums?.items || []),
    ]
    const uniqueReleaseIds = new Set<string>()
    let estimatedTrackCount = 0
    for (const g of releaseGroups) {
      const releases: any[] = Array.isArray(g?.releases?.items) ? g.releases.items : [g]
      for (const r of releases) {
        const rid = String(r?.id || extractUriId(r?.uri)).trim()
        if (!rid || uniqueReleaseIds.has(rid)) continue
        uniqueReleaseIds.add(rid)
        estimatedTrackCount += Number(r?.tracks?.totalCount || 0) || 0
      }
    }
    const topTracksCount = Array.isArray(artist.discography?.topTracks?.items)
      ? artist.discography.topTracks.items.length
      : 0
    return {
      source: 'spotify',
      id: String(artist.id || id),
      name: String(artist.profile?.name || '未知歌手'),
      desc: bio ? (statsText ? `${statsText}\n${bio}` : bio) : (statsText || 'Spotify 歌手资料'),
      avatar: pickImageSource(artist.visuals?.avatarImage?.sources),
      musicSize: topTracksCount || estimatedTrackCount,
      albumSize: Math.max(albumCount, uniqueReleaseIds.size),
    }
  },

  async getArtistAlbums(id, page) {
    if (page > 1) return { source: 'spotify', list: [], total: 0 }
    const data = await pathfinderQuery('queryArtistOverview', {
      uri: `spotify:artist:${id}`,
      locale: '',
      preReleaseV2: false,
      includeMusicVideoPreviews: false,
    })
    const artist = data?.artistUnion || {}
    const artistName = String(artist.profile?.name || '')
    const groups = [
      ...(artist.discography?.albums?.items || []),
      ...(artist.discography?.singles?.items || []),
      ...(artist.discography?.popularReleasesAlbums?.items || []),
    ]
    const seen = new Set<string>()
    const list: ExtendedArtistAlbumItem[] = []
    for (const g of groups) {
      const releases: any[] = Array.isArray(g?.releases?.items) ? g.releases.items : [g]
      for (const r of releases) {
        const rid = String(r?.id || extractUriId(r?.uri)).trim()
        if (!rid || !r?.name || seen.has(rid)) continue
        seen.add(rid)
        list.push({
          id: rid,
          name: String(r.name),
          img: pickImageSource(r.coverArt?.sources),
          singer: artistName,
          publishTime: formatReleaseDate(r.date),
          total: Number(r.tracks?.totalCount || 0) || undefined,
          source: 'spotify',
        })
      }
    }
    return { source: 'spotify', list, total: list.length }
  },

  async getArtistSongs(id, page) {
    if (page > 1) return { source: 'spotify', list: [], total: 0 }
    const data = await pathfinderQuery('queryArtistOverview', {
      uri: `spotify:artist:${id}`,
      locale: '',
      preReleaseV2: false,
      includeMusicVideoPreviews: false,
    })
    const artist = data?.artistUnion || {}
    const topItems: any[] = Array.isArray(artist.discography?.topTracks?.items)
      ? artist.discography.topTracks.items
      : []
    let list = topItems
      .map((entry) => normalizePathfinderTrack(entry))
      .filter((s: DiscoverSong | null): s is DiscoverSong => s !== null)

    // Anonymous web tokens may receive empty topTracks in queryArtistOverview; fallback to top albums/releases
    if (!list.length) {
      const groups = [
        ...(artist.discography?.popularReleasesAlbums?.items || []),
        ...(artist.discography?.albums?.items || []),
        ...(artist.discography?.singles?.items || []),
      ]
      const albumIds: string[] = []
      const seenAlb = new Set<string>()
      for (const g of groups) {
        const releases: any[] = Array.isArray(g?.releases?.items) ? g.releases.items : [g]
        for (const r of releases) {
          const rid = String(r?.id || extractUriId(r?.uri)).trim()
          if (!rid || seenAlb.has(rid)) continue
          seenAlb.add(rid)
          albumIds.push(rid)
          if (albumIds.length >= 6) break
        }
        if (albumIds.length >= 6) break
      }
      if (albumIds.length) {
        const albumResults = await Promise.all(
          albumIds.map((albId) => this.getAlbumSongs!(albId, {}).catch(() => null))
        )
        const seenTrack = new Set<string>()
        const collected: DiscoverSong[] = []
        for (const res of albumResults) {
          for (const song of res?.list || []) {
            if (!song?.id || seenTrack.has(song.id)) continue
            seenTrack.add(song.id)
            collected.push(song)
            if (collected.length >= 50) break
          }
          if (collected.length >= 50) break
        }
        list = collected
      }
    }

    if (!list.length && artist.profile?.name) {
      const searched = await this.searchSongs!(String(artist.profile.name), 1, 30, {}).catch(() => null)
      if (searched?.list?.length) list = searched.list
    }

    return { source: 'spotify', list, total: list.length }
  },

  async getAlbumSongs(id): Promise<ExtendedAlbumSongsResult> {
    const data = await pathfinderQuery('getAlbum', {
      uri: `spotify:album:${id}`,
      locale: '',
      offset: 0,
      limit: 100,
      enableWatchFeedEntrypoint: false,
      includeEpisodeContentRatingsV2: true,
    })
    const album = data?.albumUnion || {}
    const img = pickImageSource(album.coverArt?.sources)
    const artists: any[] = Array.isArray(album.artists?.items) ? album.artists.items : []
    const trackItems: any[] = Array.isArray(album.tracksV2?.items || album.tracks?.items)
      ? (album.tracksV2?.items || album.tracks?.items)
      : []
    const list = trackItems
      .map((entry) => normalizePathfinderTrack(entry, { id: String(album.id || id), name: String(album.name || ''), img }))
      .filter((s: DiscoverSong | null): s is DiscoverSong => s !== null)
    return {
      source: 'spotify',
      list,
      total: list.length,
      name: album.name ? String(album.name) : undefined,
      artistName: artists.map((a) => a?.profile?.name || a?.name).filter(Boolean).join('、') || undefined,
      artistId: artists[0]?.uri ? extractUriId(artists[0].uri) : undefined,
      desc: album.label ? `厂牌：${album.label}` : '',
      img: img || undefined,
      picUrl: img || undefined,
      publishTime: formatReleaseDate(album.date),
    }
  },
}
