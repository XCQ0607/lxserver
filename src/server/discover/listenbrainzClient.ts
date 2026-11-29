import { formatPlayTime } from '@/modules/utils/index.js'
import { getProxyAgent, isNetworkFailureError, markHostProxyResult, resolveProxyAddress, resolveSmartProxyAgent } from '@/modules/utils/proxy.js'
import https from 'node:https'
import type { DiscoverAlbum, DiscoverScene, DiscoverSong } from './types'

const LB_API = 'https://api.listenbrainz.org'
const LB_UA = 'lxserver-discover/1.0 (https://github.com/lxserver)'

const LB_SCENE_TAGS = [
  { tag: 'pop', name: '流行 Pop', group: 'ListenBrainz 流派' },
  { tag: 'rock', name: '摇滚 Rock', group: 'ListenBrainz 流派' },
  { tag: 'electronic', name: '电子 Electronic', group: 'ListenBrainz 流派' },
  { tag: 'indie', name: '独立 Indie', group: 'ListenBrainz 流派' },
  { tag: 'jazz', name: '爵士 Jazz', group: 'ListenBrainz 流派' },
  { tag: 'hip hop', name: '嘻哈 Hip Hop', group: 'ListenBrainz 流派' },
  { tag: 'classical', name: '古典 Classical', group: 'ListenBrainz 流派' },
  { tag: 'lo-fi', name: 'Lo-Fi 轻音', group: 'ListenBrainz 流派' },
  { tag: 'anime', name: '动漫 Anime', group: 'ListenBrainz 流派' },
  { tag: 'chill', name: '舒缓 Chill', group: 'ListenBrainz 流派' },
]

export async function isListenBrainzAvailable(): Promise<boolean> {
  try {
    if (resolveProxyAddress('app')) return true
    if (process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy) {
      return true
    }
    const smart = await resolveSmartProxyAgent(LB_API, 'app')
    return Boolean(smart?.agent)
  } catch {
    return false
  }
}

function doLbHttpsGet(url: string, agent: any, timeoutMs: number): Promise<any> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      url,
      {
        method: 'GET',
        agent,
        timeout: timeoutMs,
        headers: {
          'User-Agent': LB_UA,
          Accept: 'application/json',
        },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          if ((res.statusCode || 0) < 200 || (res.statusCode || 0) >= 300) {
            return reject(new Error(`ListenBrainz HTTP ${res.statusCode}`))
          }
          try {
            resolve(JSON.parse(text))
          } catch (err) {
            reject(err)
          }
        })
      }
    )
    req.on('timeout', () => req.destroy(new Error('ListenBrainz timeout')))
    req.on('error', reject)
    req.end()
  })
}

async function fetchLbJson(pathAndQuery: string, timeoutMs = 12000): Promise<any> {
  const url = `${LB_API}${pathAndQuery}`
  const { agent, mode } = await resolveSmartProxyAgent(url, 'app')
  if (mode !== 'auto-direct') {
    return doLbHttpsGet(url, agent, timeoutMs)
  }
  try {
    const data = await doLbHttpsGet(url, undefined, Math.min(timeoutMs, 3500))
    markHostProxyResult(url, 'app', 'direct')
    return data
  } catch (err) {
    if (!isNetworkFailureError(err)) throw err
    markHostProxyResult(url, 'app', 'proxy')
    const proxyAgent = await getProxyAgent(url, 'app')
    return doLbHttpsGet(url, proxyAgent, timeoutMs)
  }
}

export async function fetchListenBrainzNewAlbums(limit = 18): Promise<DiscoverAlbum[]> {
  if (!(await isListenBrainzAvailable())) return []
  const data = await fetchLbJson('/1/explore/fresh-releases/?days=7&sort=release_date', 12000)
  const releases: any[] = Array.isArray(data?.payload?.releases) ? data.payload.releases : []
  const out: DiscoverAlbum[] = []
  const seen = new Set<string>()
  for (const r of releases) {
    const id = String(r?.release_mbid || '').trim()
    const name = String(r?.release_name || '').trim()
    if (!id || !name || seen.has(id)) continue
    seen.add(id)
    const caaMbid = String(r?.caa_release_mbid || id).trim()
    const img = r?.caa_id ? `https://coverartarchive.org/release/${caaMbid}/front-250` : ''
    out.push({
      id,
      name,
      singer: String(r?.artist_credit_name || '').trim(),
      img,
      releaseTime: r?.release_date ? String(r.release_date) : undefined,
      source: 'listenbrainz',
    })
    if (out.length >= limit) break
  }
  return out
}

export function fetchListenBrainzScenes(): DiscoverScene[] {
  return LB_SCENE_TAGS.map((item) => ({
    id: `lb_tag:${item.tag}`,
    name: item.name,
    group: item.group,
    img: '',
    source: 'listenbrainz',
  }))
}

export async function fetchListenBrainzSceneTracks(sceneId: string, count = 20): Promise<DiscoverSong[]> {
  if (!(await isListenBrainzAvailable())) return []
  const tag = String(sceneId || '').replace(/^lb_tag:/, '').trim() || 'pop'
  const safeCount = Math.min(Math.max(Number(count) || 20, 1), 25)
  const data = await fetchLbJson(
    `/1/lb-radio/tags?tag=${encodeURIComponent(tag)}&pop_begin=0&pop_end=100&count=${safeCount}`,
    12000
  )
  const list: any[] = Array.isArray(data) ? data : []
  const mbids = list
    .map((item: any) => String(item?.recording_mbid || '').trim())
    .filter(Boolean)
  if (!mbids.length) return []

  const metaMap = await fetchLbJson(
    `/1/metadata/recording/?recording_mbids=${encodeURIComponent(mbids.join(','))}&inc=${encodeURIComponent('artist release')}`,
    12000
  )
  if (!metaMap || typeof metaMap !== 'object') return []

  const out: DiscoverSong[] = []
  for (const mbid of mbids) {
    const entry = metaMap[mbid]
    const name = String(entry?.recording?.name || '').trim()
    if (!name) continue
    const singer = String(entry?.artist?.name || '').trim()
    const albumName = String(entry?.release?.name || '').trim()
    const lengthMs = Number(entry?.recording?.length || 0)
    const caaMbid = String(entry?.release?.caa_release_mbid || entry?.release?.mbid || '').trim()
    const img = entry?.release?.caa_id && caaMbid ? `https://coverartarchive.org/release/${caaMbid}/front-250` : ''
    out.push({
      id: `lb_${mbid}`,
      songId: mbid,
      name,
      singer,
      albumName,
      interval: lengthMs > 0 ? formatPlayTime(Math.floor(lengthMs / 1000)) : '',
      img,
      source: 'listenbrainz',
      needsConvert: true,
      _discoverSource: 'listenbrainz',
    })
  }
  return out
}
