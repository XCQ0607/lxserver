import { httpFetch } from '../../request'
import { decodeName, formatPlayTime, sizeFormate } from '../../index'
import { formatSingerName } from '../utils'


export default {
  // 每页条数：2026-10-09 串行实测（关键词「周杰伦」，平台报 total=480）。kg 的墙是 page × pagesize ≤ 480，
  // 不是每页上限，所以每页越小、能拿回的总条数越多：
  //   200/页 → 2 页 400 条；100/页 → 4 页 400 条；50/页 → 9 页 450 条；30/页 → 16 页 480 条（取满）；
  //   20/页 → 22 页 440 条（第 22 页首条与上一页相同，已开始回绕，反而不如 30）。
  // 取 30：多花约 1.2 秒（2.9s → 4.1s）换 450 → 480 条。再撞 try max num 时由异常停止兜住。
  limit: 30,
  total: 0,
  page: 0,
  allPage: 1,
  // Legacy implementation retained for reference; inactive.
  // musicSearch(str, page, limit) {
  //     const searchRequest = httpFetch(`https://songsearch.kugou.com/song_search_v2?keyword=${encodeURIComponent(str)}&page=${page}&pagesize=${limit}&userid=0&clientver=&platform=WebFilter&filter=2&iscorrection=1&privilege_filter=0&area_code=1`)
  //     return searchRequest.promise.then(({ body }) => body)
  //   }
  musicSearch(str, page, limit) {
    const searchRequest = httpFetch(`http://songsearch.kugou.com/song_search_v2?platform=AndroidFilter&iscorrection=1&keyword=${encodeURIComponent(str)}&hifiquality=0&pagesize=${limit}&PrivilegeFilter=0&page=${page}`)
    return searchRequest.promise.then(({ body }) => body)
  },
  filterData(rawData) {
    const types = []
    const _types = {}
    if (rawData.FileSize !== 0) {
      let size = sizeFormate(rawData.FileSize)
      types.push({ type: '128k', size, hash: rawData.FileHash })
      _types['128k'] = {
        size,
        hash: rawData.FileHash,
      }
    }
    if (rawData.HQFileSize !== 0) {
      let size = sizeFormate(rawData.HQFileSize)
      types.push({ type: '320k', size, hash: rawData.HQFileHash })
      _types['320k'] = {
        size,
        hash: rawData.HQFileHash,
      }
    }
    if (rawData.SQFileSize !== 0) {
      let size = sizeFormate(rawData.SQFileSize)
      types.push({ type: 'flac', size, hash: rawData.SQFileHash })
      _types.flac = {
        size,
        hash: rawData.SQFileHash,
      }
    }
    if (rawData.ResFileSize !== 0) {
      let size = sizeFormate(rawData.ResFileSize)
      types.push({ type: 'flac24bit', size, hash: rawData.ResFileHash })
      _types.flac24bit = {
        size,
        hash: rawData.ResFileHash,
      }
    }
    const kgYearMatch = String(rawData.PublishDate || '').match(/\b((?:19|20)\d{2})\b/)
    return {
      singer: decodeName(formatSingerName(rawData.Singers, 'name')),
      name: decodeName(rawData.OriSongName ? `${rawData.OriSongName}${rawData.Suffix ? ` ${rawData.Suffix}` : ''}` : rawData.SongName),
      albumName: decodeName(rawData.AlbumName),
      albumId: rawData.AlbumID,
      year: kgYearMatch ? kgYearMatch[1] : undefined,
      songmid: rawData.Audioid,
      albumAudioId: rawData.MixSongID,
      mvId: rawData.MvHash ? String(rawData.MvHash) : undefined,
      hasMv: Boolean(rawData.MvHash),
      source: 'kg',
      interval: formatPlayTime(rawData.Duration),
      _interval: rawData.Duration,
      img: rawData.Image ? rawData.Image.replace('{size}', '1000') : (rawData.trans_param?.union_cover?.replace('{size}', '1000') || null),
      lrc: null,
      otherSource: null,
      hash: rawData.FileHash,
      types,
      _types,
      typeUrl: {},
    }
  },
  handleResult(rawData) {
    let ids = new Set()
    const list = []
    rawData.forEach(item => {
      const key = item.Audioid + item.FileHash
      if (ids.has(key)) return
      ids.add(key)
      list.push(this.filterData(item))
      for (const childItem of item.Grp) {
        const key = item.Audioid + item.FileHash
        if (ids.has(key)) continue
        ids.add(key)
        list.push(this.filterData(childItem))
      }
    })
    return list
  },
  search(str, page = 1, limit, retryNum = 0) {
    if (++retryNum > 3) return Promise.reject(new Error('try max num'))
    if (limit == null) limit = this.limit
    // http://newlyric.kuwo.cn/newlyric.lrc?62355680
    return this.musicSearch(str, page, limit).then(result => {
      if (!result || result.error_code !== 0) return this.search(str, page, limit, retryNum)
      let list = this.handleResult(result.data.lists)

      if (list == null) return this.search(str, page, limit, retryNum)

      this.total = result.data.total
      this.page = page
      this.allPage = Math.ceil(this.total / limit)

      return Promise.resolve({
        list,
        allPage: this.allPage,
        limit,
        total: this.total,
        source: 'kg',
      })
    })
  },
}
