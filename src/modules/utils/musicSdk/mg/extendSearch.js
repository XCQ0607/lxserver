import { httpFetch } from '../../request'
import { formatSingerName } from '../utils'
import { createSignature } from './musicSearch'

const searchAll = (str, page, limit, switchObj) => {
  const time = Date.now().toString()
  const signData = createSignature(time, str)
  const sw = encodeURIComponent(JSON.stringify(switchObj))
  return httpFetch(
    `https://jadeite.migu.cn/music_search/v3/search/searchAll?isCorrect=0&isCopyright=1&searchSwitch=${sw}&pageSize=${limit}&text=${encodeURIComponent(str)}&pageNo=${page}&sort=0&sid=USS`,
    {
      headers: {
        uiVersion: 'A_music_3.6.1',
        deviceId: signData.deviceId,
        timestamp: time,
        sign: signData.sign,
        channel: '0146921',
        'User-Agent': 'Mozilla/5.0 (Linux; U; Android 11.0.0; zh-cn; MI 11 Build/OPR1.170623.032) AppleWebKit/534.30 (KHTML, like Gecko) Version/4.0 Mobile Safari/534.30',
      },
    }
  ).promise.then(({ body }) => {
    if (!body || body.code !== '000000') {
      throw new Error(`MG search failed: ${body?.code || 'empty'}`)
    }
    return body
  })
}

const pickImg = (arr) => {
  if (!Array.isArray(arr) || !arr.length) return ''
  const large = arr.find((i) => i.imgSizeType === '03') || arr.find((i) => i.imgSizeType === '02') || arr[0]
  return large?.img || ''
}

export default {
  searchSinger(str, page = 1, limit = 20) {
    return searchAll(str, page, limit, {
      song: page === 1 ? 1 : 0,
      album: 0,
      singer: 1,
      tagSong: 0,
      mvSong: 0,
      bestShow: 0,
      songlist: 0,
      lyricSong: 0,
    }).then((body) => {
      const data = body.singerResultData || {}
      let list = this.handleSingerResult(data.result || [])
      let total = Number(data.totalCount || list.length) || 0

      // 咪咕 singerResultData 仅按歌手名严格匹配；若按歌名搜索为空，则从同次返回的歌曲结果提取相关歌手
      if (list.length === 0 && page === 1) {
        const songGroups = body.songResultData?.resultList || []
        const seen = new Set()
        const fallback = []
        for (const group of songGroups) {
          if (!Array.isArray(group)) continue
          for (const song of group) {
            for (const s of (song?.singerList || [])) {
              const sid = String(s?.id || '')
              const sname = String(s?.name || '').trim()
              if (!sid || !sname || seen.has(sid)) continue
              seen.add(sid)
              fallback.push({
                id: sid,
                name: sname,
                picUrl: s.img || '',
                albumSize: 0,
                musicSize: 0,
                source: 'mg',
              })
              if (fallback.length >= limit) break
            }
            if (fallback.length >= limit) break
          }
          if (fallback.length >= limit) break
        }
        list = fallback
        total = fallback.length
      }

      return {
        list,
        total,
        allPage: Math.ceil(total / limit) || 1,
        limit,
        source: 'mg',
      }
    })
  },

  searchAlbum(str, page = 1, limit = 20) {
    return searchAll(str, page, limit, {
      song: 0,
      album: 1,
      singer: 0,
      tagSong: 0,
      mvSong: 0,
      bestShow: 0,
      songlist: 0,
      lyricSong: 0,
    }).then((body) => {
      const data = body.albumResultData || {}
      const list = this.handleAlbumResult(data.result || [])
      const total = Number(data.totalCount || list.length) || 0
      return {
        list,
        total,
        allPage: Math.ceil(total / limit) || 1,
        limit,
        source: 'mg',
      }
    })
  },

  handleSingerResult(rawList) {
    if (!Array.isArray(rawList)) return []
    return rawList.map((item) => ({
      id: String(item.id || ''),
      name: item.name || '',
      picUrl: pickImg(item.singerPicUrl || item.imgs),
      albumSize: Number(item.albumCount || 0) || 0,
      musicSize: Number(item.songCount || 0) || 0,
      source: 'mg',
    }))
  },

  handleAlbumResult(rawList) {
    if (!Array.isArray(rawList)) return []
    return rawList.map((item) => ({
      id: String(item.id || ''),
      name: item.name || '',
      picUrl: pickImg(item.imgItems),
      artistName: item.singer || (Array.isArray(item.singers) ? formatSingerName(item.singers) : ''),
      artistId: item.singerId ? String(item.singerId) : (item.singers?.[0]?.id ? String(item.singers[0].id) : ''),
      size: Number(item.songCount || 0) || 0,
      publishTime: item.publishTime || item.publishDate || '',
      source: 'mg',
    }))
  },
}
