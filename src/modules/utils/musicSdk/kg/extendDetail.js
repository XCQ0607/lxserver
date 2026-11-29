import { httpFetch } from '../../request'
import { toMD5 } from '../utils'
import { decodeName } from '../../index'
import { getMusicInfos } from './musicInfo'

const GATEWAY_URL = 'https://gateway.kugou.com'
const APP_KEY = 'OIlwieks28dk2k092lksi2UIkp'

const signAndroid = (paramsObj, body = '') => {
  const sorted = Object.keys(paramsObj)
    .sort()
    .map((k) => `${k}=${paramsObj[k]}`)
    .join('')
  return toMD5(`${APP_KEY}${sorted}${body}${APP_KEY}`)
}

const buildBaseParams = () => {
  const now = Math.floor(Date.now() / 1000)
  const mid = toMD5(String(now))
  return {
    userid: 0,
    appid: 1005,
    clientver: 12029,
    clienttime: now,
    mid,
    uuid: mid,
    dfid: '-',
  }
}

const postKmr = (path, payload, kgTid) => {
  const params = buildBaseParams()
  const bodyStr = JSON.stringify(payload)
  params.signature = signAndroid(params, bodyStr)
  const qs = new URLSearchParams(params).toString()
  return httpFetch(`${GATEWAY_URL}${path}?${qs}`, {
    method: 'POST',
    headers: {
      'x-router': 'openapi.kugou.com',
      'kg-tid': String(kgTid),
      'Content-Type': 'application/json',
      'User-Agent': 'Android10-AndroidPhone-12029-18-0-NetMusic-wifi',
    },
    body: bodyStr,
  }).promise.then(({ body }) => {
    if (!body || (body.error_code ?? body.errcode ?? 0) !== 0) {
      throw new Error(`KG kmr error (${path}): ${body?.error_code ?? body?.errcode ?? 'empty'}`)
    }
    return body.data
  })
}

export default {
  getArtistDetail(id) {
    return postKmr('/kmr/v3/author', { author_id: String(id) }, 36).then((data) => {
      const d = data || {}
      return {
        source: 'kg',
        id: String(d.author_id || id),
        name: decodeName(d.author_name || '未知歌手'),
        desc: decodeName(d.intro || ''),
        avatar: String(d.sizable_avatar || d.avatar || '').replace('{size}', '400'),
        musicSize: Number(d.song_count || d.audio_count || 0) || 0,
        albumSize: Number(d.album_count || 0) || 0,
      }
    })
  },

  getArtistAlbums(id, page = 1, limit = 50) {
    return postKmr('/kmr/v1/author/albums', { author_id: String(id), page, pagesize: limit, sort: 1 }, 36).then((data) => {
      const rawList = Array.isArray(data) ? data : (data?.albums || data?.list || [])
      const list = rawList.map((item) => ({
        id: String(item.album_id || ''),
        name: decodeName(item.album_name || ''),
        img: String(item.sizable_cover || item.cover || '').replace('{size}', '400'),
        singer: decodeName(item.author_name || ''),
        publishTime: item.publish_date || undefined,
        total: Number(item.song_count || 0) || 0,
        source: 'kg',
      }))
      return {
        source: 'kg',
        list,
        total: Number(data?.total || list.length) || 0,
      }
    })
  },

  async getArtistSongs(id, page = 1, limit = 100, order = 'hot') {
    const data = await postKmr(
      '/kmr/v1/audio_group/author',
      { author_id: String(id), page, pagesize: limit, sort: order === 'time' ? 2 : 1 },
      220
    )
    const rawList = Array.isArray(data) ? data : (data?.songs || data?.list || [])
    const hashs = rawList
      .map((item) => item?.hash || item?.audio_info?.hash || item?.trans_param?.ogg_128_hash)
      .filter(Boolean)
      .map((hash) => ({ hash }))
    const list = hashs.length ? await getMusicInfos(hashs) : []
    return {
      list,
      total: Number(data?.total || list.length) || 0,
      source: 'kg',
    }
  },

  async getAlbumSongs(id) {
    const [albumDetailRes, albumSongsRes] = await Promise.all([
      postKmr(
        '/kmr/v2/albums',
        {
          data: [{ album_id: String(id) }],
          fields: 'album_name,author_name,author_id,sizable_cover,cover,intro,publish_date',
        },
        255
      ).catch(() => []),
      postKmr('/v1/album_audio/lite', { album_id: String(id), page: 1, pagesize: 50 }, 255),
    ])

    const albumMeta = Array.isArray(albumDetailRes) ? (albumDetailRes[0] || {}) : (albumDetailRes || {})
    const rawSongs = albumSongsRes?.songs || []
    const hashs = rawSongs
      .map((s) => s?.audio_info?.hash || s?.hash)
      .filter(Boolean)
      .map((hash) => ({ hash }))
    const list = hashs.length ? await getMusicInfos(hashs) : []
    const pic = String(albumMeta.sizable_cover || albumMeta.cover || '').replace('{size}', '800') || undefined

    return {
      list,
      total: list.length,
      name: decodeName(albumMeta.album_name || '') || undefined,
      artistName: decodeName(albumMeta.author_name || '') || (list[0] && list[0].singer) || undefined,
      artistId: albumMeta.author_id ? String(albumMeta.author_id) : undefined,
      desc: decodeName(albumMeta.intro || ''),
      img: pic,
      picUrl: pic,
      publishTime: albumMeta.publish_date || undefined,
      source: 'kg',
    }
  },
}
