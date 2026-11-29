import { filterMusicInfoList as filterMgMusicInfoList } from '@/modules/utils/musicSdk/mg/musicInfo.js'
import type { DiscoverPlaylist, DiscoverSong, DiscoverTag, DiscoverToplist } from '../types'
import { normalizePlayableSong } from '../songConverter'
import { fillToplistPreviewTracks, httpFetchAny, MG_HEADERS, safeCoverUrl } from './shared'

export async function fetchMgNewSongs(page = 1, bangId = '27553319'): Promise<DiscoverSong[]> {
  const pn = Math.max(Number(page) || 1, 1)
  const { statusCode, body } = await httpFetchAny(
    `https://app.c.nf.migu.cn/MIGUM2.0/v1.0/content/querycontentbyId.do?columnId=${encodeURIComponent(bangId)}&needAll=0`,
    { method: 'GET', timeout: 6000, headers: MG_HEADERS }
  ).promise
  if (statusCode !== 200 || body?.code !== '000000') return []
  const rawContents: any[] = (body?.columnInfo?.contents || []).map((m: any) => m?.objectInfo).filter(Boolean)
  const pageSize = 20
  const slice = rawContents.slice((pn - 1) * pageSize, pn * pageSize)
  const parsedList: any[] = (filterMgMusicInfoList as any)(slice) || []
  return parsedList
    .map((item) => normalizePlayableSong({ ...item, img: safeCoverUrl(item.img), source: 'mg' }, 'mg'))
    .filter((s: DiscoverSong | null): s is DiscoverSong => s !== null)
}

function collectMgPlaylists(listData: any[], out: DiscoverPlaylist[], seen: Set<string>): void {
  for (const item of listData) {
    if (Array.isArray(item?.contents)) {
      collectMgPlaylists(item.contents, out, seen)
    } else if (item?.resType == '2021' && item?.resId && !seen.has(String(item.resId))) {
      const id = String(item.resId)
      seen.add(id)
      out.push({
        id,
        name: String(item.txt || ''),
        author: '咪咕音乐',
        img: safeCoverUrl(item.img),
        desc: String(item.txt2 || ''),
        source: 'mg',
      })
    }
  }
}

export async function fetchMgRecommendPlaylists(page = 1, tagId = ''): Promise<DiscoverPlaylist[]> {
  const pn = Math.max(Number(page) || 1, 1)
  const url = tagId
    ? `https://app.c.nf.migu.cn/pc/v1.0/template/musiclistplaza-listbytag/release?pageNumber=${pn}&templateVersion=2&tagId=${encodeURIComponent(tagId)}`
    : `https://app.c.nf.migu.cn/pc/bmw/page-data/playlist-square-recommend/v1.0?templateVersion=2&pageNo=${pn}`
  const { statusCode, body } = await httpFetchAny(url, {
    method: 'GET',
    timeout: 6000,
    headers: MG_HEADERS,
  }).promise
  if (statusCode !== 200 || body?.code !== '000000') return []
  if (Array.isArray(body?.data?.contents)) {
    const out: DiscoverPlaylist[] = []
    collectMgPlaylists(body.data.contents, out, new Set<string>())
    return out.filter((p) => p.id && p.name)
  }
  const itemList: any[] = body?.data?.contentItemList?.[1]?.itemList || []
  return itemList.map((item: any) => ({
    id: String(item?.logEvent?.contentId || ''),
    name: String(item?.title || ''),
    author: '咪咕音乐',
    img: safeCoverUrl(item?.imageUrl),
    playCount: item?.barList?.[0]?.title,
    source: 'mg' as const,
  })).filter((p: DiscoverPlaylist) => p.id && p.name)
}

export async function fetchMgPlaylistTags(): Promise<DiscoverTag[]> {
  const { statusCode, body } = await httpFetchAny(
    'https://app.c.nf.migu.cn/pc/v1.0/template/musiclistplaza-taglist/release',
    { method: 'GET', timeout: 6000, headers: MG_HEADERS }
  ).promise
  if (statusCode !== 200 || body?.code !== '000000' || !Array.isArray(body?.data)) return []
  const out: DiscoverTag[] = []
  const seen = new Set<string>()
  const pushItem = (entry: any, category?: number) => {
    const texts = entry?.texts
    if (!Array.isArray(texts) || texts.length < 2) return
    const name = String(texts[0] || '').trim()
    const id = String(texts[1] || '').trim()
    if (!id || !name || seen.has(id)) return
    seen.add(id)
    out.push({ id, name, ...(category !== undefined ? { category } : {}) })
  }
  const rawList: any[] = body.data
  for (const item of rawList[0]?.content || []) pushItem(item, 0)
  rawList.slice(1).forEach((group, idx) => {
    for (const item of group?.content || []) pushItem(item, idx + 1)
  })
  return out.slice(0, 24)
}

function extractMgTrackPreview(s: any): { name: string; singer: string } | null {
  const info = s?.objectInfo || s
  const songName = String(info?.songName || info?.name || '').trim()
  if (!songName) return null
  const singer = Array.isArray(info?.singerList)
    ? info.singerList.map((sg: any) => sg?.name).filter(Boolean).join('、')
    : String(info?.singer || info?.singerName || '').trim()
  return { name: songName, singer }
}

function collectMgToplists(node: any, out: DiscoverToplist[], seen: Set<string>): void {
  if (!node) return
  if (Array.isArray(node)) {
    for (const item of node) collectMgToplists(item, out, seen)
    return
  }
  if (typeof node !== 'object') return
  const id = String(node.rankId || '')
  const name = String(node.rankName || '')
  if (id && name && !seen.has(id)) {
    seen.add(id)
    const rawTracks = Array.isArray(node.songList) ? node.songList : (Array.isArray(node.contents) ? node.contents : [])
    const tracks = rawTracks
      .slice(0, 3)
      .map(extractMgTrackPreview)
      .filter((tr: { name: string; singer: string } | null): tr is { name: string; singer: string } => tr !== null)
    out.push({
      id,
      name,
      img: safeCoverUrl(node.imageUrl || node.picUrl || node.cover),
      updateFrequency: String(node.updateFrequency || node.updateTime || ''),
      tracks,
      source: 'mg',
    })
  }
  if (Array.isArray(node.contents)) {
    for (const child of node.contents) collectMgToplists(child, out, seen)
  }
  if (Array.isArray(node.itemList)) {
    for (const child of node.itemList) collectMgToplists(child, out, seen)
  }
}

export async function fetchMgToplistPreviewById(id: string): Promise<Array<{ name: string; singer: string }>> {
  const cleanId = String(id || '').trim()
  if (!cleanId) return []
  const { statusCode, body } = await httpFetchAny(
    `https://app.c.nf.migu.cn/MIGUM2.0/v1.0/content/querycontentbyId.do?columnId=${encodeURIComponent(cleanId)}&needAll=0`,
    { method: 'GET', timeout: 3500, read_timeout: 3500, headers: MG_HEADERS }
  ).promise
  if (statusCode !== 200 || body?.code !== '000000') return []
  return (body?.columnInfo?.contents || [])
    .slice(0, 3)
    .map(extractMgTrackPreview)
    .filter((tr: { name: string; singer: string } | null): tr is { name: string; singer: string } => tr !== null)
}

export async function fetchMgToplists(): Promise<DiscoverToplist[]> {
  const { statusCode, body } = await httpFetchAny(
    'https://app.c.nf.migu.cn/pc/bmw/rank/rank-index/v1.0',
    {
      method: 'GET',
      timeout: 6000,
      headers: {
        Referer: 'https://app.c.nf.migu.cn/',
        'User-Agent':
          'Mozilla/5.0 (Linux; Android 5.1.1; Nexus 6 Build/LYZ28E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/59.0.3071.115 Mobile Safari/537.36',
        channel: '0146921',
      },
    }
  ).promise
  if (statusCode !== 200 || body?.code !== '000000') return []
  const out: DiscoverToplist[] = []
  collectMgToplists(body?.data?.contents || [], out, new Set<string>())
  return fillToplistPreviewTracks(out, (b) => fetchMgToplistPreviewById(b.id), { concurrency: 6, maxCount: 12 })
}
