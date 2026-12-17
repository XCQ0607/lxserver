import { httpFetch } from '../../request'
import { decodeName, formatPlayTime, sizeFormate } from '../../index'
import { formatSingerName } from '../utils'


const normalizeMobileItem = item => ({
  FileHash: item.hash || '',
  FileSize: Number(item.filesize || 0),
  HQFileHash: item['320hash'] || '',
  HQFileSize: Number(item['320filesize'] || 0),
  SQFileHash: item.sqhash || '',
  SQFileSize: Number(item.sqfilesize || 0),
  ResFileHash: item.res_hash || '',
  ResFileSize: Number(item.res_filesize || 0),
  PublishDate: item.publish_date || '',
  Singers: item.singername ? [{ name: item.singername }] : [],
  OriSongName: item.songname_original || item.songname || '',
  Suffix: '',
  SongName: item.songname || '',
  AlbumName: item.album_name || '',
  AlbumID: item.album_id || '',
  Audioid: item.audio_id,
  MixSongID: item.album_audio_id,
  MvHash: item.mvhash || '',
  Duration: Number(item.duration || 0),
  Image: item.trans_param?.union_cover || '',
  trans_param: item.trans_param,
  Grp: Array.isArray(item.group) ? item.group.map(normalizeMobileItem) : [],
})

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
  async requestSongSearchV2(str, page, limit) {
    const searchRequest = httpFetch(`http://songsearch.kugou.com/song_search_v2?platform=AndroidFilter&iscorrection=1&keyword=${encodeURIComponent(str)}&hifiquality=0&pagesize=${limit}&PrivilegeFilter=0&page=${page}`)
    const { body } = await searchRequest.promise
    return typeof body === 'string' ? JSON.parse(body) : body
  },
  async requestMobileSearchV3(str, page, limit) {
    const searchRequest = httpFetch(`http://mobilecdnbj.kugou.com/api/v3/search/song?format=json&keyword=${encodeURIComponent(str)}&page=${page}&pagesize=${limit}&showtype=1`)
    const { body } = await searchRequest.promise
    const parsed = typeof body === 'string' ? JSON.parse(body) : body
    if (!parsed || parsed.errcode !== 0 || !parsed.data) return parsed
    return {
      error_code: 0,
      data: {
        total: Number(parsed.data.total || 0),
        lists: Array.isArray(parsed.data.info) ? parsed.data.info.map(normalizeMobileItem) : [],
      },
    }
  },
  async musicSearch(str, page, limit) {
    let primaryResult = null
    let primaryError = null
    try {
      primaryResult = await this.requestSongSearchV2(str, page, limit)
      if (
        primaryResult &&
        primaryResult.error_code === 0 &&
        Array.isArray(primaryResult.data?.lists) &&
        (primaryResult.data.lists.length > 0 || Number(primaryResult.data.total || 0) > 0)
      ) {
        return primaryResult
      }
    } catch (err) {
      primaryError = err
    }

    try {
      const fallbackResult = await this.requestMobileSearchV3(str, page, limit)
      if (fallbackResult && fallbackResult.error_code === 0 && Array.isArray(fallbackResult.data?.lists)) {
        return fallbackResult
      }
      if (primaryResult) return primaryResult
      return fallbackResult
    } catch (fallbackErr) {
      if (primaryResult) return primaryResult
      throw primaryError || fallbackErr
    }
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
      for (const childItem of item.Grp || []) {
        const key = childItem.Audioid + childItem.FileHash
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
    }).catch(() => this.search(str, page, limit, retryNum))
  },
}
