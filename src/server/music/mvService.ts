import { createHash } from 'node:crypto'
import { LRUCache } from 'lru-cache'
import { httpFetchAny, safeCoverUrl } from '@/server/discover/providers/shared'
import { fetchWyMvDetail } from '@/server/discover/providers/wy'
import { fetchTxMvDetail } from '@/server/discover/providers/tx'
import { fetchKwMvDetail } from '@/server/discover/providers/kw'
import { weapi } from '@/modules/utils/musicSdk/wy/utils/crypto.js'

export type MvSourceId = 'wy' | 'tx' | 'kg' | 'kw' | 'mg'

export interface SongMvItem {
  id: string
  name: string
  artist?: string
  cover?: string
  duration?: number
  source: MvSourceId
  copyrightId?: string
  isPrimary?: boolean
  tag?: string
}

export interface MvPlayDetail {
  id: string
  name: string
  artist?: string
  cover?: string
  url: string
  brs: Record<string, string>
  streamType: 'mp4' | 'hls'
  source: MvSourceId
}

export interface MvCheckInput {
  key: string
  source: string
  songmid: string
  name?: string
  singer?: string
  albumAudioId?: string
  mvId?: string
  hasMv?: boolean
}

export interface MvCheckResult {
  hasMv: boolean
  mvId?: string
  mvList?: Array<{ id: string; copyrightId?: string; name?: string }>
}

const MV_SOURCES = new Set<string>(['wy', 'tx', 'kg', 'kw', 'mg'])

const checkCache = new LRUCache<string, MvCheckResult>({
  max: 2000,
  ttl: 6 * 60 * 60 * 1000,
})

const mvListCache = new LRUCache<string, SongMvItem[]>({
  max: 500,
  ttl: 60 * 60 * 1000,
})

const mvDetailCache = new LRUCache<string, MvPlayDetail>({
  max: 500,
  ttl: 15 * 60 * 1000,
})

export function isMvSupportedSource(source: unknown): source is MvSourceId {
  return MV_SOURCES.has(String(source || '').toLowerCase())
}

function normalizeText(str: unknown): string {
  return String(str || '')
    .toLowerCase()
    .replace(/[（(\[【].*?[）)\]】]/g, '')
    .replace(/[\s·・,，.。!！?？:：;；'"‘’“”《》<>\-_/\\]/g, '')
    .trim()
}

function isSongNameRoughMatch(mvTitle: string, songName: string): boolean {
  const a = normalizeText(mvTitle)
  const b = normalizeText(songName)
  if (!a || !b) return false
  return a === b || a.includes(b) || b.includes(a)
}

function dedupeMvItems(items: SongMvItem[]): SongMvItem[] {
  const seen = new Set<string>()
  const out: SongMvItem[] = []
  for (const item of items) {
    const id = String(item?.id || '').trim()
    if (!id) continue
    const key = `${item.source}:${id.toLowerCase()}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ ...item, id })
  }
  return out
}

// ---------- 酷我 Secret 计算与会话缓存 ----------
let kwSessionCache: { cookie: string; name: string; value: string; expiresAt: number } | null = null

function computeKuwoSecret(t: string, e: string): string | null {
  if (!e || e.length <= 0) return null
  let n = ''
  for (let i = 0; i < e.length; i++) n += e.charCodeAt(i).toString()
  const o = Math.floor(n.length / 5)
  const r = parseInt(n.charAt(o) + n.charAt(2 * o) + n.charAt(3 * o) + n.charAt(4 * o) + n.charAt(5 * o), 10)
  const c = Math.ceil(e.length / 2)
  const l = Math.pow(2, 31) - 1
  if (!r || r < 2) return null
  let d: number | string = Math.round(1e9 * Math.random()) % 1e8
  for (n += d; n.length > 10;) {
    n = (parseInt(n.substring(0, 10), 10) + parseInt(n.substring(10), 10)).toString()
  }
  let state = (r * parseInt(n, 10) + c) % l
  let f = ''
  for (let i = 0; i < t.length; i++) {
    const h = t.charCodeAt(i) ^ Math.floor((state / l) * 255)
    f += (h < 16 ? '0' : '') + h.toString(16)
    state = (r * state + c) % l
  }
  let tail = d.toString(16)
  while (tail.length < 8) tail = '0' + tail
  return f + tail
}

async function getKuwoSession(): Promise<{ cookie: string; name: string; value: string } | null> {
  if (kwSessionCache && kwSessionCache.expiresAt > Date.now()) {
    return kwSessionCache
  }
  try {
    const res = await fetch('https://www.kuwo.cn/', {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      },
    })
    const setCookies: string[] = typeof (res.headers as any).getSetCookie === 'function'
      ? (res.headers as any).getSetCookie()
      : []
    const hm = setCookies.find((c) => c.startsWith('Hm_Iuvt_'))
    if (!hm) return null
    const kv = hm.split(';')[0]
    const eqIdx = kv.indexOf('=')
    if (eqIdx <= 0) return null
    const name = kv.slice(0, eqIdx)
    const value = kv.slice(eqIdx + 1)
    kwSessionCache = { cookie: kv, name, value, expiresAt: Date.now() + 20 * 60 * 1000 }
    return kwSessionCache
  } catch {
    return null
  }
}

// ---------- 1. 网易云 (wy) ----------
async function getWyPrimaryMvId(songmid: string): Promise<string> {
  if (!songmid) return ''
  try {
    const { statusCode, body } = await httpFetchAny('https://music.163.com/weapi/v3/song/detail', {
      method: 'POST',
      timeout: 5000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        Referer: `https://music.163.com/song?id=${songmid}`,
        origin: 'https://music.163.com',
      },
      form: weapi({
        c: `[{"id":${songmid}}]`,
        ids: `[${songmid}]`,
      }),
    }).promise
    if (statusCode === 200 && body?.code === 200 && Array.isArray(body?.songs) && body.songs[0]?.mv) {
      return String(body.songs[0].mv)
    }
  } catch { /* ignore */ }
  return ''
}

async function searchWyMvs(name: string, singer: string): Promise<SongMvItem[]> {
  if (!name) return []
  try {
    const keyword = `${name} ${singer}`.trim()
    const { statusCode, body } = await httpFetchAny('https://music.163.com/weapi/cloudsearch/get/web', {
      method: 'POST',
      timeout: 5000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        Referer: 'https://music.163.com/',
        origin: 'https://music.163.com',
      },
      form: weapi({ s: keyword, type: 1004, limit: 8, offset: 0 }),
    }).promise
    if (statusCode !== 200 || body?.code !== 200) return []
    const mvs: any[] = body?.result?.mvs || []
    return mvs
      .filter((m) => m?.id && isSongNameRoughMatch(m.name || '', name))
      .map((m) => ({
        id: String(m.id),
        name: String(m.name || name),
        artist: String(m.artistName || singer || ''),
        cover: safeCoverUrl(m.cover),
        duration: m.duration ? Math.round(Number(m.duration) / 1000) : undefined,
        source: 'wy' as const,
      }))
  } catch {
    return []
  }
}

async function getWyMvDetailFull(mvId: string): Promise<MvPlayDetail | null> {
  const detail = await fetchWyMvDetail(mvId)
  if (detail?.url) {
    return {
      id: detail.id,
      name: detail.name,
      artist: detail.artist,
      cover: detail.cover,
      url: detail.url,
      brs: detail.brs,
      streamType: 'mp4',
      source: 'wy',
    }
  }
  // 兜底用 /weapi/song/enhance/play/mv/url
  try {
    const { statusCode, body } = await httpFetchAny('https://music.163.com/weapi/song/enhance/play/mv/url', {
      method: 'POST',
      timeout: 6000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        Referer: 'https://music.163.com/',
        origin: 'https://music.163.com',
      },
      form: weapi({ id: mvId, r: 1080 }),
    }).promise
    if (statusCode === 200 && body?.code === 200 && body?.data?.url) {
      const url = safeCoverUrl(body.data.url)
      const r = String(body.data.r || '1080')
      return {
        id: String(mvId),
        name: '',
        url,
        brs: { [r]: url },
        streamType: 'mp4',
        source: 'wy',
      }
    }
  } catch { /* ignore */ }
  return null
}

// ---------- 2. QQ 音乐 (tx) ----------
async function getTxPrimaryMvId(songmid: string): Promise<string> {
  if (!songmid) return ''
  try {
    const payload = {
      comm: { ct: '19', cv: '1859', uin: '0' },
      req: {
        module: 'music.pf_song_detail_svr',
        method: 'get_song_detail_yqq',
        param: { song_type: 0, song_mid: songmid },
      },
    }
    const { statusCode, body } = await httpFetchAny(
      `https://u.y.qq.com/cgi-bin/musicu.fcg?format=json&data=${encodeURIComponent(JSON.stringify(payload))}`,
      {
        method: 'GET',
        timeout: 5000,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; MSIE 9.0; Windows NT 6.1; WOW64; Trident/5.0)',
        },
      }
    ).promise
    if (statusCode === 200 && body?.code === 0 && body?.req?.code === 0) {
      return String(body.req?.data?.track_info?.mv?.vid || '')
    }
  } catch { /* ignore */ }
  return ''
}

async function searchTxMvs(name: string, singer: string): Promise<SongMvItem[]> {
  if (!name) return []
  try {
    const keyword = `${name} ${singer}`.trim()
    const payload = {
      comm: { ct: '11', cv: '14090508', uin: '0' },
      req: {
        module: 'music.search.SearchCgiService',
        method: 'DoSearchForQQMusicMobile',
        param: {
          search_type: 4,
          query: keyword,
          page_num: 1,
          num_per_page: 8,
          grp: 1,
        },
      },
    }
    const { statusCode, body } = await httpFetchAny(
      `https://u.y.qq.com/cgi-bin/musicu.fcg?format=json&data=${encodeURIComponent(JSON.stringify(payload))}`,
      {
        method: 'GET',
        timeout: 5000,
        headers: {
          'User-Agent': 'QQMusic 14090508(android 12)',
        },
      }
    ).promise
    if (statusCode !== 200 || body?.code !== 0) return []
    const list: any[] = body?.req?.data?.body?.item_mv || body?.req?.data?.body?.mv?.list || []
    return list
      .filter((m) => (m?.vid || m?.v_id) && isSongNameRoughMatch(m.mv_name || m.mvName || m.title || '', name))
      .map((m) => ({
        id: String(m.vid || m.v_id),
        name: String(m.mv_name || m.mvName || m.title || name),
        artist: String(m.singer_name || m.singerName || (Array.isArray(m.singers) ? m.singers.map((s: any) => s.name).join('、') : singer) || ''),
        cover: safeCoverUrl(m.mv_pic_url || m.pic_url || ''),
        duration: Number(m.duration || 0) || undefined,
        source: 'tx' as const,
      }))
  } catch {
    return []
  }
}

async function getTxMvDetailFull(vid: string): Promise<MvPlayDetail | null> {
  const detail = await fetchTxMvDetail(vid)
  if (!detail?.url) return null
  let name = ''
  let artist = ''
  let cover = ''
  try {
    const infoPayload = {
      comm: { ct: 24, cv: 4747474, uin: 0 },
      mvinfo: {
        module: 'video.VideoDataServer',
        method: 'get_video_info_batch',
        param: { vidlist: [vid], required: ['vid', 'name', 'cover_pic', 'singers'] },
      },
    }
    const { statusCode, body } = await httpFetchAny(
      `https://u.y.qq.com/cgi-bin/musicu.fcg?format=json&data=${encodeURIComponent(JSON.stringify(infoPayload))}`,
      {
        method: 'GET',
        timeout: 4000,
        headers: { Referer: 'https://y.qq.com/', 'User-Agent': 'Mozilla/5.0' },
      }
    ).promise
    if (statusCode === 200) {
      const info = body?.mvinfo?.data?.[vid]
      if (info) {
        name = String(info.name || '')
        cover = safeCoverUrl(info.cover_pic || '')
        if (Array.isArray(info.singers)) {
          artist = info.singers.map((s: any) => s.name).filter(Boolean).join('、')
        }
      }
    }
  } catch { /* ignore */ }
  return {
    id: detail.id,
    name,
    artist,
    cover,
    url: detail.url,
    brs: detail.brs,
    streamType: 'mp4',
    source: 'tx',
  }
}

// ---------- 3. 酷狗音乐 (kg) ----------
async function searchKgMvs(name: string, singer: string): Promise<SongMvItem[]> {
  if (!name) return []
  try {
    const keyword = `${name} ${singer}`.trim()
    const { statusCode, body } = await httpFetchAny(
      `http://songsearch.kugou.com/song_search_v2?platform=AndroidFilter&iscorrection=1&keyword=${encodeURIComponent(keyword)}&hifiquality=0&pagesize=8&PrivilegeFilter=0&page=1`,
      { method: 'GET', timeout: 5000 }
    ).promise
    if (statusCode !== 200 || body?.status !== 1) return []
    const lists: any[] = body?.data?.lists || []
    return lists
      .filter((s) => s?.MvHash && isSongNameRoughMatch(s.OriSongName || s.SongName || '', name))
      .map((s) => ({
        id: String(s.MvHash),
        name: String(s.OriSongName ? `${s.OriSongName}${s.Suffix ? ` ${s.Suffix}` : ''}` : (s.SongName || name)),
        artist: String(s.SingerName || singer || ''),
        cover: s.Image ? safeCoverUrl(String(s.Image).replace('{size}', '640')) : '',
        duration: Number(s.Duration || 0) || undefined,
        source: 'kg' as const,
      }))
  } catch {
    return []
  }
}

async function getKgMvDetailFull(mvHash: string): Promise<MvPlayDetail | null> {
  if (!mvHash) return null
  try {
    const { statusCode, body } = await httpFetchAny(
      `http://m.kugou.com/app/i/mv.php?cmd=100&hash=${encodeURIComponent(mvHash)}&ismp3=1&ext=mp4`,
      {
        method: 'GET',
        timeout: 6000,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Linux; Android 11) AppleWebKit/537.36',
        },
      }
    ).promise
    if (statusCode !== 200 || !body?.mvdata) return null
    const mvdata = body.mvdata
    const qualityMap: Array<[string, string]> = [
      ['rq', '1080'],
      ['sq', '720'],
      ['hd', '480'],
      ['le', '240'],
    ]
    const brs: Record<string, string> = {}
    let bestUrl = ''
    for (const [k, label] of qualityMap) {
      const entry = mvdata[k]
      const rawUrl = entry?.downurl || (Array.isArray(entry?.backupdownurl) ? entry.backupdownurl[0] : '')
      if (rawUrl && typeof rawUrl === 'string') {
        const clean = rawUrl.trim()
        brs[label] = clean
        if (!bestUrl) bestUrl = clean
      }
    }
    if (!bestUrl) return null
    return {
      id: mvHash,
      name: String(body.songname || body.mvname || ''),
      artist: String(body.singer || ''),
      cover: safeCoverUrl(String(body.mvicon || '').replace('{size}', '640')),
      url: bestUrl,
      brs,
      streamType: 'mp4',
      source: 'kg',
    }
  } catch {
    return null
  }
}

// ---------- 4. 酷我音乐 (kw) ----------
async function searchKwMvs(name: string, singer: string): Promise<SongMvItem[]> {
  if (!name) return []
  try {
    const keyword = `${name} ${singer}`.trim()
    const { statusCode, body } = await httpFetchAny(
      `http://search.kuwo.cn/r.s?client=kt&all=${encodeURIComponent(keyword)}&pn=0&rn=10&uid=794762570&ver=kwplayer_ar_9.2.2.1&vipver=1&show_copyright_off=1&newver=1&ft=music&cluster=0&strategy=2012&encoding=utf8&rformat=json&vermerge=1&mobi=1&issubtitle=1`,
      { method: 'GET', timeout: 5000 }
    ).promise
    if (statusCode !== 200) return []
    let parsed: any = body
    if (typeof body === 'string') {
      parsed = JSON.parse(body.replace(/('(?=(,\s*')))|('(?=:))|((?<=([:,]\s*))')|((?<={)')|('(?=}))/g, '"'))
    }
    const list: any[] = parsed?.abslist || []
    return list
      .filter((item) => (item?.MVFLAG == '1' || item?.HASMV == '1') && item?.MUSICRID && isSongNameRoughMatch(item.SONGNAME || '', name))
      .map((item) => ({
        id: String(item.MUSICRID).replace('MUSIC_', ''),
        name: String(item.SONGNAME || name),
        artist: String(item.ARTIST || singer || '').replace(/&/g, '、'),
        duration: Number(item.DURATION || 0) || undefined,
        source: 'kw' as const,
      }))
  } catch {
    return []
  }
}

async function getKwMvDetailFull(rid: string): Promise<MvPlayDetail | null> {
  if (!rid) return null
  // 1. 优先用 www.kuwo.cn + Hm_Iuvt + Secret（实测最稳）
  try {
    const sess = await getKuwoSession()
    if (sess) {
      const secret = computeKuwoSecret(sess.value, sess.name)
      if (secret) {
        const res = await fetch(`https://www.kuwo.cn/api/v1/www/music/playUrl?mid=${encodeURIComponent(rid)}&type=mv&httpsStatus=1`, {
          headers: {
            Cookie: sess.cookie,
            Secret: secret,
            Referer: `https://www.kuwo.cn/mvplay/${rid}`,
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          },
        })
        const json: any = await res.json().catch(() => null)
        if (json?.code === 200 && json?.data?.url) {
          const url = String(json.data.url).trim()
          return {
            id: String(rid),
            name: '',
            url,
            brs: { '720': url },
            streamType: 'mp4',
            source: 'kw',
          }
        }
      }
    }
  } catch { /* fallback to wapi */ }

  // 2. 兜底使用已有 fetchKwMvDetail
  const fallback = await fetchKwMvDetail(rid).catch(() => null)
  if (fallback?.url) {
    return {
      id: String(rid),
      name: '',
      url: fallback.url,
      brs: { '720': fallback.url },
      streamType: 'mp4',
      source: 'kw',
    }
  }
  return null
}

// ---------- 5. 咪咕音乐 (mg) ----------
async function getMgMvsBySong(songmid: string, name: string, singer: string): Promise<SongMvItem[]> {
  const results: SongMvItem[] = []
  if (songmid) {
    try {
      const res = await fetch(`https://app.c.vip.migu.cn/MIGUM2.0/strategy/mv-player/video/v1.0?songId=${encodeURIComponent(songmid)}`, {
        headers: { channel: '0146921', 'User-Agent': 'Mozilla/5.0' },
      })
      const json: any = await res.json().catch(() => null)
      const list = Array.isArray(json?.data) ? json.data : (json?.data?.mvList || [])
      if (Array.isArray(list)) {
        for (const m of list) {
          if (m?.mvId || m?.id || m?.contentId) {
            results.push({
              id: String(m.mvId || m.id || m.contentId),
              copyrightId: String(m.copyrightId || ''),
              name: String(m.mvName || m.name || name || 'MV'),
              artist: String(m.singerName || singer || ''),
              source: 'mg',
              isPrimary: true,
            })
          }
        }
      }
    } catch { /* ignore */ }
  }

  if (name) {
    try {
      const time = Date.now().toString()
      const str = `${name} ${singer}`.trim()
      const deviceId = '963B7AA0D21511ED807EE5846EC87D20'
      const signatureMd5 = '6cdc72a439cef99a3418d2a78aa28c73'
      const sign = createHash('md5').update(`${str}${signatureMd5}yyapp2d16148780a1dcc7408e06336b98cfd50${deviceId}${time}`).digest('hex')
      const url = `https://jadeite.migu.cn/music_search/v3/search/searchAll?isCorrect=0&isCopyright=1&searchSwitch=%7B%22song%22%3A0%2C%22album%22%3A0%2C%22singer%22%3A0%2C%22tagSong%22%3A0%2C%22mvSong%22%3A1%2C%22bestShow%22%3A0%2C%22songlist%22%3A0%2C%22lyricSong%22%3A0%7D&pageSize=8&text=${encodeURIComponent(str)}&pageNo=1&sort=0&sid=USS`
      const { statusCode, body } = await httpFetchAny(url, {
        method: 'GET',
        timeout: 5000,
        headers: {
          uiVersion: 'A_music_3.6.1',
          deviceId,
          timestamp: time,
          sign,
          channel: '0146921',
          'User-Agent': 'Mozilla/5.0 (Linux; U; Android 11.0.0; zh-cn; MI 11 Build/OPR1.170623.032) AppleWebKit/534.30 (KHTML, like Gecko) Version/4.0 Mobile Safari/534.30',
        },
      }).promise
      if (statusCode === 200) {
        const mvSongs: any[] = body?.mvSongResultData?.result || []
        for (const item of mvSongs) {
          if (!isSongNameRoughMatch(item?.name || '', name)) continue
          const mvs: any[] = item?.mvList || []
          for (const m of mvs) {
            if (m?.id) {
              results.push({
                id: String(m.id),
                copyrightId: String(m.copyrightId || ''),
                name: String(m.mvName || item.name || name),
                artist: Array.isArray(item.singers) ? item.singers.map((s: any) => s.name).join('、') : (singer || ''),
                source: 'mg',
              })
            }
          }
        }
      }
    } catch { /* ignore */ }
  }
  return results
}

async function getMgMvDetailFull(mvId: string): Promise<MvPlayDetail | null> {
  if (!mvId) return null
  try {
    const infoRes = await fetch(`https://c.musicapp.migu.cn/MIGUM2.0/v1.0/content/resourceinfo.do?resourceId=${encodeURIComponent(mvId)}&resourceType=D&needSimple=01`, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
    })
    const infoJson: any = await infoRes.json().catch(() => null)
    const mvItem = infoJson?.resource?.[0]
    if (!mvItem) return null
    const fmts: any[] = mvItem.newRateFormats || mvItem.rateFormats || []
    // 咪咕 SQ(050015) 需要登录，HQ(050012)/PQ(050019) 免登录可播；按画质从高到低尝试
    const order = ['SQ', 'HQ', 'PQ']
    const sorted = [...fmts].sort((a, b) => {
      const ia = order.indexOf(String(a?.formatType || ''))
      const ib = order.indexOf(String(b?.formatType || ''))
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib)
    })
    const labelMap: Record<string, string> = { PQ: '480', HQ: '720', SQ: '1080' }
    const brs: Record<string, string> = {}
    let bestUrl = ''

    for (const fmt of sorted) {
      const rawPath = fmt?.url || fmt?.androidUrl
      if (!rawPath || !fmt?.format) continue
      const playRes = await fetch(
        `https://c.musicapp.migu.cn/MIGUM2.0/v1.0/content/mvplayinfo.do?format=${encodeURIComponent(fmt.format)}&mvContentId=${encodeURIComponent(mvItem.contentId || mvId)}&mvCopyrightId=${encodeURIComponent(mvItem.copyrightId || '')}&needHttps=true&size=${encodeURIComponent(fmt.size || fmt.fileSize || 0)}&url=${encodeURIComponent(rawPath)}`,
        {
          headers: { Channel: '014021I', 'User-Agent': 'Mozilla/5.0' },
        }
      )
      const playJson: any = await playRes.json().catch(() => null)
      const playUrl = playJson?.playUrl || playJson?.data?.mvPlayInfo?.playUrl || playJson?.data?.url
      if (playUrl && typeof playUrl === 'string') {
        const clean = playUrl.trim()
        const label = labelMap[String(fmt.formatType || '')] || '720'
        brs[label] = clean
        if (!bestUrl) bestUrl = clean
      }
    }
    if (!bestUrl) return null
    const imgs: any[] = mvItem.imgs || []
    const cover = imgs.length ? safeCoverUrl(imgs[imgs.length - 1]?.img || imgs[0]?.img) : ''
    return {
      id: String(mvItem.contentId || mvId),
      name: String(mvItem.songName || ''),
      artist: String(mvItem.singer || ''),
      cover,
      url: bestUrl,
      brs,
      streamType: bestUrl.includes('.m3u8') ? 'hls' : 'mp4',
      source: 'mg',
    }
  } catch {
    return null
  }
}

// ---------- 对外统一服务函数 ----------
export async function getSongMvs(params: {
  source: string
  songmid?: string
  name?: string
  singer?: string
  mvId?: string
  mvList?: Array<{ id: string; copyrightId?: string; name?: string }>
}): Promise<SongMvItem[]> {
  const source = String(params.source || '').toLowerCase()
  if (!isMvSupportedSource(source)) return []

  const songmid = String(params.songmid || '').trim()
  const name = String(params.name || '').trim()
  const singer = String(params.singer || '').trim()
  const mvId = String(params.mvId || '').trim()

  const cacheKey = `${source}:${songmid}:${mvId}:${name}:${singer}`
  const cached = mvListCache.get(cacheKey)
  if (cached) return cached

  const items: SongMvItem[] = []

  if (source === 'wy') {
    const primaryId = mvId || (await getWyPrimaryMvId(songmid))
    if (primaryId) {
      items.push({ id: primaryId, name: name || '官方 MV', artist: singer, source: 'wy', isPrimary: true, tag: '主MV' })
    }
    const extra = await searchWyMvs(name, singer)
    items.push(...extra)
  } else if (source === 'tx') {
    const primaryId = mvId || (await getTxPrimaryMvId(songmid))
    if (primaryId) {
      items.push({ id: primaryId, name: name || '官方 MV', artist: singer, source: 'tx', isPrimary: true, tag: '主MV' })
    }
    const extra = await searchTxMvs(name, singer)
    items.push(...extra)
  } else if (source === 'kg') {
    if (mvId) {
      items.push({ id: mvId, name: name || '官方 MV', artist: singer, source: 'kg', isPrimary: true, tag: '主MV' })
    }
    const extra = await searchKgMvs(name, singer)
    items.push(...extra)
  } else if (source === 'kw') {
    if (mvId) {
      items.push({ id: mvId, name: name || '官方 MV', artist: singer, source: 'kw', isPrimary: true, tag: '主MV' })
    } else if (songmid) {
      const testKw = await getKwMvDetailFull(songmid)
      if (testKw?.url) {
        items.push({ id: songmid, name: name || '官方 MV', artist: singer, source: 'kw', isPrimary: true, tag: '主MV' })
      }
    }
    const extra = await searchKwMvs(name, singer)
    items.push(...extra)
  } else if (source === 'mg') {
    if (Array.isArray(params.mvList) && params.mvList.length) {
      params.mvList.forEach((m, idx) => {
        if (m?.id) {
          items.push({
            id: String(m.id),
            copyrightId: m.copyrightId,
            name: m.name || name || `MV ${idx + 1}`,
            artist: singer,
            source: 'mg',
            isPrimary: idx === 0,
          })
        }
      })
    } else if (mvId) {
      items.push({ id: mvId, name: name || '官方 MV', artist: singer, source: 'mg', isPrimary: true })
    }
    const extra = await getMgMvsBySong(songmid, name, singer)
    items.push(...extra)
  }

  const deduped = dedupeMvItems(items)
  mvListCache.set(cacheKey, deduped)
  return deduped
}

export async function getMvPlayDetail(sourceRaw: string, id: string): Promise<MvPlayDetail | null> {
  const source = String(sourceRaw || '').toLowerCase()
  const cleanId = String(id || '').trim()
  if (!isMvSupportedSource(source) || !cleanId) return null

  const cacheKey = `${source}:${cleanId}`
  const cached = mvDetailCache.get(cacheKey)
  if (cached) return cached

  let detail: MvPlayDetail | null = null
  if (source === 'wy') detail = await getWyMvDetailFull(cleanId)
  else if (source === 'tx') detail = await getTxMvDetailFull(cleanId)
  else if (source === 'kg') detail = await getKgMvDetailFull(cleanId)
  else if (source === 'kw') detail = await getKwMvDetailFull(cleanId)
  else if (source === 'mg') detail = await getMgMvDetailFull(cleanId)

  if (detail?.url) {
    mvDetailCache.set(cacheKey, detail)
  }
  return detail
}

async function checkSingleSongMv(song: MvCheckInput): Promise<MvCheckResult> {
  const source = String(song.source || '').toLowerCase()
  if (!isMvSupportedSource(source) || !song.songmid) return { hasMv: false }
  if (song.mvId) return { hasMv: true, mvId: String(song.mvId) }
  if (song.hasMv === false) return { hasMv: false }

  const cacheKey = `${source}:${song.songmid}`
  const cached = checkCache.get(cacheKey)
  if (cached) return cached

  let result: MvCheckResult = { hasMv: false }
  try {
    if (source === 'wy') {
      const mvId = await getWyPrimaryMvId(song.songmid)
      result = mvId ? { hasMv: true, mvId } : { hasMv: false }
    } else if (source === 'tx') {
      const mvId = await getTxPrimaryMvId(song.songmid)
      result = mvId ? { hasMv: true, mvId } : { hasMv: false }
    } else if (source === 'kg') {
      const mvs = await searchKgMvs(song.name || '', song.singer || '')
      result = mvs.length ? { hasMv: true, mvId: mvs[0].id } : { hasMv: false }
    } else if (source === 'kw') {
      const mvs = await searchKwMvs(song.name || '', song.singer || '')
      const matched = mvs.find((m) => m.id === String(song.songmid)) || mvs[0]
      result = matched ? { hasMv: true, mvId: matched.id } : { hasMv: false }
    } else if (source === 'mg') {
      const mvs = await getMgMvsBySong(song.songmid, song.name || '', song.singer || '')
      result = mvs.length
        ? {
            hasMv: true,
            mvId: mvs[0].id,
            mvList: mvs.map((m) => ({ id: m.id, copyrightId: m.copyrightId, name: m.name })),
          }
        : { hasMv: false }
    }
  } catch {
    result = { hasMv: false }
  }

  checkCache.set(cacheKey, result)
  return result
}

export async function checkSongsMv(songs: MvCheckInput[]): Promise<Record<string, MvCheckResult>> {
  const out: Record<string, MvCheckResult> = {}
  const list = Array.isArray(songs) ? songs.slice(0, 60) : []
  const concurrency = 6
  let idx = 0

  async function worker() {
    while (idx < list.length) {
      const current = list[idx++]
      if (!current?.key) continue
      out[current.key] = await checkSingleSongMv(current)
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, list.length || 1) }, () => worker()))
  return out
}

const ALLOWED_PROXY_HOST_RE = /(?:^|\.)(migu\.cn|126\.net|163\.com|qq\.com|gtimg\.cn|kugou\.com|kuwo\.cn)$/i

export async function proxyMvMedia(
  targetUrl: string,
  rangeHeader: string | undefined
): Promise<{
  status: number
  headers: Record<string, string>
  body: Buffer | ReadableStream<Uint8Array> | null
}> {
  let parsed: URL
  try {
    parsed = new URL(targetUrl)
  } catch {
    return { status: 400, headers: { 'Content-Type': 'application/json' }, body: Buffer.from('{"error":"Invalid url"}') }
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || !ALLOWED_PROXY_HOST_RE.test(parsed.hostname)) {
    return { status: 403, headers: { 'Content-Type': 'application/json' }, body: Buffer.from('{"error":"Host not allowed"}') }
  }

  const reqHeaders: Record<string, string> = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  }
  if (rangeHeader) reqHeaders.Range = rangeHeader
  if (/migu\.cn$/i.test(parsed.hostname)) reqHeaders.Referer = 'https://music.migu.cn/'
  else if (/126\.net$|163\.com$/i.test(parsed.hostname)) reqHeaders.Referer = 'https://music.163.com/'
  else if (/qq\.com$/i.test(parsed.hostname)) reqHeaders.Referer = 'https://y.qq.com/'
  else if (/kuwo\.cn$/i.test(parsed.hostname)) reqHeaders.Referer = 'https://www.kuwo.cn/'

  const upstream = await fetch(parsed.toString(), { headers: reqHeaders })
  const contentType = upstream.headers.get('content-type') || ''
  const isM3u8 = parsed.pathname.toLowerCase().endsWith('.m3u8') || /mpegurl/i.test(contentType)

  if (isM3u8 && upstream.ok) {
    const rawText = await upstream.text()
    const rewritten = rawText
      .split(/\r?\n/)
      .map((line) => {
        const trimmed = line.trim()
        if (!trimmed) return line
        if (trimmed.startsWith('#')) {
          return line.replace(/URI="([^"]+)"/gi, (_m, uri) => {
            try {
              const abs = new URL(uri, parsed).toString()
              return `URI="/api/music/mv/proxy?url=${encodeURIComponent(abs)}"`
            } catch {
              return _m
            }
          })
        }
        try {
          const abs = new URL(trimmed, parsed).toString()
          return `/api/music/mv/proxy?url=${encodeURIComponent(abs)}`
        } catch {
          return line
        }
      })
      .join('\n')

    return {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-cache',
      },
      body: Buffer.from(rewritten, 'utf8'),
    }
  }

  const outHeaders: Record<string, string> = {
    'Access-Control-Allow-Origin': '*',
  }
  for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
    const v = upstream.headers.get(h)
    if (v) outHeaders[h] = v
  }
  return {
    status: upstream.status,
    headers: outHeaders,
    body: upstream.body,
  }
}
