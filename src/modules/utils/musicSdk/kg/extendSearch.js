import { httpFetch } from '../../request'
import { toMD5, formatSingerName } from '../utils'
import { decodeName } from '../../index'

const GATEWAY_URL = 'https://gateway.kugou.com'
const APP_KEY = 'OIlwieks28dk2k092lksi2UIkp'

const signAndroid = (paramsObj, body = '') => {
  const sorted = Object.keys(paramsObj)
    .sort()
    .map((k) => `${k}=${paramsObj[k]}`)
    .join('')
  return toMD5(`${APP_KEY}${sorted}${body}${APP_KEY}`)
}

const buildBaseParams = (extra = {}) => {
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
    ...extra,
  }
}

const fetchKgSearch = (path, params) => {
  const signedParams = { ...params }
  signedParams.signature = signAndroid(signedParams)
  const qs = new URLSearchParams(signedParams).toString()
  return httpFetch(`${GATEWAY_URL}${path}?${qs}`, {
    headers: {
      'x-router': 'complexsearch.kugou.com',
      'User-Agent': 'Android10-AndroidPhone-12029-18-0-NetMusic-wifi',
    },
  }).promise.then(({ body }) => {
    if (!body || (body.error_code ?? body.errcode ?? 0) !== 0) {
      throw new Error(`KG search failed: ${body?.error_code ?? body?.errcode ?? 'empty'}`)
    }
    return body.data || {}
  })
}

export default {
  /**
   * 搜索歌手
   * @param {string} str 搜索关键词
   * @param {number} page 页码
   * @param {number} limit 每页数量
   */
  searchSinger(str, page = 1, limit = 20) {
    const params = buildBaseParams({
      platform: 'AndroidFilter',
      iscorrection: 1,
      albumhide: 0,
      nocollect: 0,
      keyword: str,
      page,
      pagesize: limit,
    })
    return fetchKgSearch('/v1/search/author', params).then((data) => {
      const list = this.handleSingerResult(data.lists || [])
      const total = Number(data.total || list.length) || 0
      return {
        list,
        total,
        allPage: Math.ceil(total / limit) || 1,
        limit,
        source: 'kg',
      }
    })
  },

  /**
   * 搜索专辑
   * @param {string} str 搜索关键词
   * @param {number} page 页码
   * @param {number} limit 每页数量
   */
  searchAlbum(str, page = 1, limit = 20) {
    const params = buildBaseParams({
      platform: 'AndroidFilter',
      iscorrection: 1,
      category: 1,
      sorttype: 0,
      searchsong: 0,
      keyword: str,
      page,
      pagesize: limit,
    })
    return fetchKgSearch('/v1/search/album', params).then((data) => {
      const list = this.handleAlbumResult(data.lists || [])
      const total = Number(data.total || list.length) || 0
      return {
        list,
        total,
        allPage: Math.ceil(total / limit) || 1,
        limit,
        source: 'kg',
      }
    })
  },

  handleSingerResult(rawList) {
    if (!Array.isArray(rawList)) return []
    return rawList.map((item) => ({
      id: String(item.AuthorId || item.author_id || ''),
      name: decodeName(item.AuthorName || item.author_name || ''),
      picUrl: String(item.Avatar || item.avatar || '').replace('{size}', '400'),
      albumSize: Number(item.AlbumCount || item.album_count || 0) || 0,
      musicSize: Number(item.AudioCount || item.audio_count || 0) || 0,
      source: 'kg',
    }))
  },

  handleAlbumResult(rawList) {
    if (!Array.isArray(rawList)) return []
    return rawList.map((item) => {
      const singerName = item.singer ||
        (Array.isArray(item.singers) ? formatSingerName(item.singers, 'name') : '')
      const singerId = (Array.isArray(item.singers) && item.singers[0]?.id)
        ? String(item.singers[0].id)
        : (item.singerid ? String(item.singerid) : '')
      return {
        id: String(item.albumid || item.album_id || ''),
        name: decodeName(item.albumname || item.album_name || ''),
        picUrl: String(item.img || item.sizable_cover || '').replace('{size}', '400'),
        artistName: decodeName(singerName),
        artistId: singerId,
        size: Number(item.songcount || item.song_count || 0) || 0,
        publishTime: item.publish_time || item.publish_date || '',
        source: 'kg',
      }
    })
  },
}
