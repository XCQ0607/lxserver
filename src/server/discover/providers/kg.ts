import { formatPlayTime } from '@/modules/utils/index.js'
import type { DiscoverAlbum, DiscoverArtist, DiscoverPlaylist, DiscoverPodcast, DiscoverScene, DiscoverSong, DiscoverToplist } from '../types'
import { normalizePlayableSong } from '../songConverter'
import { httpFetchAny, md5, safeCoverUrl } from './shared'

export async function fetchKgRecommendPlaylists(page = 1): Promise<DiscoverPlaylist[]> {
  const safePage = Math.max(Number(page) || 1, 1)
  const { statusCode, body } = await httpFetchAny(
    `http://www2.kugou.kugou.com/yueku/v9/special/getSpecial?is_ajax=1&cdn=cdn&t=5&c=&p=${safePage}`,
    { method: 'GET', timeout: 6000 }
  ).promise
  if (statusCode !== 200 || !Array.isArray(body?.special_db)) return []
  return body.special_db
    .map((p: any): DiscoverPlaylist => ({
      id: String(p.specialid || ''),
      name: String(p.specialname || ''),
      author: String(p.nickname || '酷狗音乐'),
      img: safeCoverUrl(String(p.imgurl || p.img || '').replace('{size}', '400')),
      playCount: Number(p.playcount || 0) || undefined,
      total: Number(p.songcount || 0) || undefined,
      desc: String(p.intro || ''),
      source: 'kg',
    }))
    .filter((p: DiscoverPlaylist) => p.id && p.name)
}

export function kgSignAndroid(params: Record<string, unknown>, bodyStr = ''): string {
  const salt = 'OIlwieks28dk2k092lksi2UIkp'
  const sorted = Object.keys(params)
    .sort()
    .map((k) => `${k}=${typeof params[k] === 'object' ? JSON.stringify(params[k]) : params[k]}`)
    .join('')
  return md5(`${salt}${sorted}${bodyStr}${salt}`)
}

export async function kgPost(path: string, body: Record<string, unknown>, query: Record<string, unknown> = {}, xRouter = ''): Promise<any> {
  const clienttime = Math.floor(Date.now() / 1000)
  const mid = md5('lxserver-discover-client')
  const allParams: Record<string, unknown> = {
    dfid: '-',
    mid,
    uuid: '-',
    appid: 1005,
    clientver: 20489,
    clienttime,
    ...query,
  }
  const bodyStr = JSON.stringify(body)
  allParams.signature = kgSignAndroid(allParams, bodyStr)
  const qs = new URLSearchParams(
    Object.fromEntries(Object.entries(allParams).map(([k, v]) => [k, String(v)]))
  ).toString()

  const { statusCode, body: respBody } = await httpFetchAny(`https://gateway.kugou.com${path}?${qs}`, {
    method: 'POST',
    timeout: 6000,
    read_timeout: 6000,
    body,
    headers: {
      'User-Agent': 'Android15-1070-11083-46-0-Discovery-wifi',
      dfid: '-',
      mid,
      clienttime: String(clienttime),
      'kg-rc': '1',
      'kg-thash': '5d816a0',
      'kg-rec': '1',
      'kg-rf': 'B9EDA08A64250DEFFBCADDEE00F8F25F',
      ...(xRouter ? { 'x-router': xRouter } : {}),
    },
  }).promise

  if (statusCode !== 200 || !respBody) throw new Error(`Kugou ${path} HTTP ${statusCode}`)
  return respBody
}

export function normalizeKgTrack(raw: any): DiscoverSong | null {
  const audio = raw?.audio_info || raw
  const hash = audio?.hash || raw?.hash || raw?.FileHash || ''
  const nameRaw = String(raw?.songname || raw?.audio_name || raw?.filename || raw?.OriSongName || raw?.name || '').trim()
  if (!hash || !nameRaw) return null
  let name = nameRaw
  let singer = Array.isArray(raw?.authors)
    ? raw.authors.map((a: any) => a?.author_name || a?.name).filter(Boolean).join('、')
    : String(raw?.singername || raw?.author_name || '').trim()
  if (!singer && nameRaw.includes(' - ')) {
    const idx = nameRaw.indexOf(' - ')
    singer = nameRaw.slice(0, idx).trim()
    name = nameRaw.slice(idx + 3).trim()
  }
  const rawTimeMs = Number(audio?.timelength || raw?.time || raw?.['320time'] || 0)
  const durationSec = rawTimeMs > 0 ? Math.floor(rawTimeMs / 1000) : Math.floor(Number(raw?.duration || 0))
  const img = safeCoverUrl(
    String(raw?.album_sizable_cover || raw?.trans_param?.union_cover || raw?.authors?.[0]?.sizable_avatar || '').replace('{size}', '400')
  )
  return normalizePlayableSong({
    id: String(raw?.audio_id || raw?.sid || hash),
    songId: String(raw?.audio_id || raw?.sid || hash),
    hash,
    name,
    singer,
    albumName: String(raw?.album_name || ''),
    interval: durationSec > 0 ? formatPlayTime(durationSec) : '',
    img,
    source: 'kg',
  }, 'kg')
}

export async function fetchKgNewSongs(page = 1): Promise<DiscoverSong[]> {
  const body = await kgPost('/musicadservice/container/v1/newsong_publish', {
    rank_id: 21608,
    userid: 0,
    page: Math.max(Number(page) || 1, 1),
    pagesize: 20,
    tags: [],
  })
  const list: any[] = Array.isArray(body?.data) ? body.data : []
  return list.map(normalizeKgTrack).filter((s: DiscoverSong | null): s is DiscoverSong => s !== null)
}

export async function fetchKgHomeDiscover(): Promise<DiscoverSong[]> {
  const body = await kgPost(
    '/homediscoverrec/v1/client/home_discover_rec',
    {
      support: 'only_song',
      userid: 0,
      recall_type: 'song',
      today_play_num: 0,
      pagesize: 10,
      go_ky_extra: [
        { key: 'network', val: '2' },
        { key: 'play_mode', val: '2' },
        { key: 'no_mv_ret', val: '1' },
      ],
    },
    { module_key: 'home_discover_rec', module_id: 1, area_code: 1, platform: 'android', userid: 0, clientver: 20809 }
  )
  const items: any[] = body?.data?.items || []
  const songs: DiscoverSong[] = []
  for (const item of items) {
    const info = item?.song_info || item?.item_info || item
    const norm = normalizeKgTrack(info)
    if (norm) songs.push(norm)
  }
  return songs
}

export async function fetchKgThemePlaylists(): Promise<DiscoverPlaylist[]> {
  const body = await kgPost('/v2/getthemelist', {
    platform: 'android',
    clientver: 20489,
    clienttime: Date.now(),
    area_code: 1,
    module_id: 1,
    userid: 0,
  }, {}, 'everydayrec.service.kugou.com')
  const list: any[] = body?.data?.theme_list || body?.data?.list || []
  return list.slice(0, 16).map((p: any) => ({
    id: String(p.specialid || p.global_collection_id || p.id || ''),
    name: String(p.title || p.name || ''),
    author: String(p.nickname || '酷狗主题'),
    img: safeCoverUrl(String(p.imgurl || p.pic || '').replace('{size}', '400')),
    desc: String(p.intro || ''),
    source: 'kg' as const,
  })).filter((p: DiscoverPlaylist) => p.id && p.name)
}

export async function fetchKgToplists(): Promise<DiscoverToplist[]> {
  const { statusCode, body } = await httpFetchAny(
    'http://mobilecdnbj.kugou.com/api/v5/rank/list?version=9108&plat=0&showtype=2&parentid=0&apiver=6&area_code=1&withsong=1',
    { method: 'GET', timeout: 6000 }
  ).promise
  if (statusCode !== 200 || body?.errcode !== 0) return []
  const list: any[] = body?.data?.info || []
  const out: DiscoverToplist[] = []
  for (const board of list) {
    if (board?.isvol != 1 || !board?.rankid || !board?.rankname) continue
    const imgRaw = safeCoverUrl(String(board.imgurl || board.banner7 || board.album_img_9 || '').replace('{size}', '400'))
    const tracks = Array.isArray(board.songinfo)
      ? board.songinfo.slice(0, 3).map((s: any) => {
        const rawName = String(s?.songname || '').trim()
        const sepIdx = rawName.indexOf(' - ')
        if (sepIdx > 0) {
          return { singer: rawName.slice(0, sepIdx).trim(), name: rawName.slice(sepIdx + 3).trim() }
        }
        return { name: rawName, singer: '' }
      }).filter((tr: any) => tr.name)
      : []
    out.push({
      id: String(board.rankid),
      name: String(board.rankname),
      img: imgRaw,
      updateFrequency: String(board.update_frequency || ''),
      tracks,
      source: 'kg',
    })
  }
  return out
}

export async function fetchKgArtists(type = 0, sextype = 0, page = 1): Promise<DiscoverArtist[]> {
  const pn = Math.max(Number(page) || 1, 1)
  const safeType = Number.isFinite(Number(type)) ? Number(type) : 0
  const safeSex = Number.isFinite(Number(sextype)) ? Number(sextype) : 0
  const { statusCode, body } = await httpFetchAny(
    `http://mobilecdnbj.kugou.com/api/v5/singer/list?version=9108&showtype=1&plat=0&sextype=${safeSex}&sort=1&pagesize=24&type=${safeType}&page=${pn}&musician=0`,
    { method: 'GET', timeout: 6000 }
  ).promise
  if (statusCode !== 200 || body?.errcode !== 0) return []
  const list: any[] = body?.data?.info || []
  return list
    .map((a: any): DiscoverArtist => ({
      id: String(a?.singerid || ''),
      name: String(a?.singername || ''),
      img: safeCoverUrl(String(a?.imgurl || '').replace('{size}', '400')),
      albumSize: Number(a?.albumcount || 0) || undefined,
      musicSize: Number(a?.songcount || 0) || undefined,
      source: 'kg',
    }))
    .filter((a: DiscoverArtist) => a.id && a.name)
}

export async function fetchKgArtistSongs(artistId: string, page = 1, limit = 30): Promise<DiscoverSong[]> {
  const id = String(artistId || '').trim()
  if (!id || id === '0') return []
  const pn = Math.max(Number(page) || 1, 1)
  const pageSize = Math.min(Math.max(Number(limit) || 30, 1), 60)
  const { statusCode, body } = await httpFetchAny(
    `http://mobiles.kugou.com/api/v5/singer/song?singerid=${encodeURIComponent(id)}&page=${pn}&pagesize=${pageSize}`,
    { method: 'GET', timeout: 6000 }
  ).promise
  if (statusCode !== 200 || !Array.isArray(body?.data?.info || body?.info)) return []
  const list: any[] = body?.data?.info || body?.info || []
  return list.map(normalizeKgTrack).filter((s: DiscoverSong | null): s is DiscoverSong => s !== null)
}

function kgSignParamsKey(timeMs: number): string {
  return md5(`1005OIlwieks28dk2k092lksi2UIkp20489${timeMs}`)
}

export async function fetchKgFmScenes(): Promise<DiscoverScene[]> {
  const now = Date.now()
  const body = await kgPost(
    '/v1/class_fm_song',
    {
      kguid: 0,
      clienttime: now,
      mid: md5('lxserver-discover-client'),
      platform: 'android',
      clientver: 20489,
      uid: 0,
      get_tracker: 1,
      key: kgSignParamsKey(now),
      appid: 1005,
    },
    {},
    'fm.service.kugou.com'
  )
  const classList: any[] = Array.isArray(body?.data?.class_list) ? body.data.class_list : []
  const out: DiscoverScene[] = []
  const seen = new Set<string>()
  for (const cls of classList) {
    const groupName = String(cls?.classname || cls?.name || '酷狗电台').trim()
    const fmList: any[] = Array.isArray(cls?.fmlist)
      ? cls.fmlist
      : (Array.isArray(cls?.fm_list) ? cls.fm_list : (Array.isArray(cls?.list) ? cls.list : []))
    for (const fm of fmList) {
      const fmid = String(fm?.fmid || fm?.fm_id || fm?.id || '').trim()
      const name = String(fm?.fmname || fm?.name || '').trim()
      if (!fmid || !name || seen.has(fmid)) continue
      seen.add(fmid)
      out.push({
        id: `kg_fm:${fmid}`,
        name,
        group: groupName,
        img: safeCoverUrl(String(fm?.imgurl || fm?.pic || '').replace('{size}', '400')),
        source: 'kg',
      })
      if (out.length >= 24) return out
    }
  }
  return out
}

export async function fetchKgFmSongs(fmId: string, size = 20): Promise<DiscoverSong[]> {
  const cleanId = String(fmId || '').replace(/^kg_fm:/, '').trim()
  if (!cleanId) return []
  const now = Date.now()
  const body = await kgPost(
    '/v1/app_song_list_offset',
    {
      appid: 1005,
      area_code: 1,
      clienttime: now,
      clientver: 20489,
      data: [{ fmid: cleanId, fmtype: 2, offset: -1, size: Math.min(Math.max(Number(size) || 20, 1), 30), singername: '' }],
      get_tracker: 1,
      key: kgSignParamsKey(now),
      mid: md5('lxserver-discover-client'),
      uid: 0,
    },
    {},
    'fm.service.kugou.com'
  )
  const songs: any[] = Array.isArray(body?.data?.[0]?.songs)
    ? body.data[0].songs
    : (Array.isArray(body?.data?.songs) ? body.data.songs : [])
  return songs.map(normalizeKgTrack).filter((s: DiscoverSong | null): s is DiscoverSong => s !== null)
}

export async function fetchKgNewAlbums(area = 'ALL', page = 1): Promise<DiscoverAlbum[]> {
  const pn = Math.max(Number(page) || 1, 1)
  const body = await kgPost('/musicadservice/v1/mobile_newalbum_sp', {
    apiver: 20,
    token: '',
    page: pn,
    pagesize: 20,
    withpriv: 1,
  })
  const data = body?.data || {}
  const areaKeyMap: Record<string, string[]> = {
    ALL: ['chn', 'eur', 'kor', 'jpn'],
    ZH: ['chn'],
    EA: ['eur'],
    KR: ['kor'],
    JP: ['jpn'],
  }
  const keys = areaKeyMap[String(area || 'ALL').toUpperCase()] || ['chn', 'eur', 'kor', 'jpn']
  const rawList: any[] = []
  for (const k of keys) {
    if (Array.isArray(data[k])) rawList.push(...data[k])
  }
  if (!rawList.length && Array.isArray(data.list)) rawList.push(...data.list)
  const seen = new Set<string>()
  const out: DiscoverAlbum[] = []
  for (const a of rawList) {
    const id = String(a?.albumid || a?.album_id || '').trim()
    const name = String(a?.albumname || a?.album_name || '').trim()
    if (!id || !name || seen.has(id)) continue
    seen.add(id)
    out.push({
      id,
      name,
      singer: String(a?.singername || a?.author_name || '').trim(),
      img: safeCoverUrl(String(a?.imgurl || a?.sizable_cover || '').replace('{size}', '400')),
      releaseTime: a?.publish_time ? String(a.publish_time) : undefined,
      source: 'kg',
    })
  }
  return out
}

export async function fetchKgAlbumSongs(albumId: string): Promise<DiscoverSong[]> {
  const id = String(albumId || '').trim()
  if (!id) return []
  const { statusCode, body } = await httpFetchAny(
    `http://mobilecdnbj.kugou.com/api/v3/album/song?version=9108&albumid=${encodeURIComponent(id)}&plat=0&pagesize=50&area_code=1`,
    { method: 'GET', timeout: 6000 }
  ).promise
  if (statusCode !== 200 || body?.errcode !== 0) return []
  const list: any[] = Array.isArray(body?.data?.info) ? body.data.info : []
  return list.map(normalizeKgTrack).filter((s: DiscoverSong | null): s is DiscoverSong => s !== null)
}

export async function fetchKgLongAudioPodcasts(
  mode: 'hot' | 'new' = 'hot',
  page = 1,
  limit = 12
): Promise<DiscoverPodcast[]> {
  const pn = Math.max(Number(page) || 1, 1)
  const size = Math.min(Math.max(Number(limit) || 12, 1), 30)
  if (mode === 'new' || pn > 1) {
    const body = await kgPost('/longaudio/v1/album/list', {}, {
      api_ver: 2,
      gender: 0,
      sort: mode === 'new' ? 2 : 1,
      tag_id: 906,
      free: 1,
      status: 0,
      page: pn,
      page_size: size,
      clientver: 20789,
    })
    const list: any[] = Array.isArray(body?.data?.data_list) ? body.data.data_list : []
    return list.map((a: any): DiscoverPodcast => ({
      id: String(a?.album_id || ''),
      name: String(a?.album_name || '').trim(),
      author: String(a?.author_name || a?.anchor_name || '酷狗长音频').trim(),
      desc: String(a?.intro || a?.recommend_reason || '').trim(),
      img: safeCoverUrl(String(a?.sizable_cover || a?.cover || '').replace('{size}', '400')),
      playCount: Number(a?.play_count || 0) || undefined,
      source: 'kg',
    })).filter((p) => p.id && p.name)
  }

  const body = await kgPost('/longaudio/v1/home_new/daily_recommend', {}, {
    module_id: 1,
    size,
    page: 1,
  })
  const albums: any[] = Array.isArray(body?.data?.albums) ? body.data.albums : []
  return albums.map((a: any): DiscoverPodcast => ({
    id: String(a?.album_id || ''),
    name: String(a?.album_name || '').trim(),
    author: String(a?.author_name || a?.anchor_name || '酷狗长音频').trim(),
    desc: String(a?.rank_tag_desc || a?.intro || '').trim(),
    img: safeCoverUrl(String(a?.sizable_cover || a?.cover || '').replace('{size}', '400')),
    playCount: Number(a?.play_count || 0) || undefined,
    source: 'kg',
  })).filter((p) => p.id && p.name)
}
