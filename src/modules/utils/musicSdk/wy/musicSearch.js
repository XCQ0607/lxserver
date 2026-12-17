import { httpFetch } from '../../request'
// import { weapi } from './utils/crypto'
import { formatPlayTime } from '../../index'
// import musicDetailApi from './musicDetail'
import { eapiRequest } from './utils/index'
import { buildQualitys } from './quality'

const CLOUDSEARCH_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  Referer: 'https://music.163.com/',
  Origin: 'https://music.163.com',
}

export default {
  limit: 30,
  total: 0,
  page: 0,
  allPage: 1,
  async requestCloudSearchApi(str, page, limit) {
    const req = httpFetch('https://music.163.com/api/cloudsearch/pc', {
      method: 'post',
      headers: CLOUDSEARCH_HEADERS,
      form: {
        s: str,
        type: 1, // 1: 单曲, 10: 专辑, 100: 歌手, 1000: 歌单, 1002: 用户, 1004: MV, 1006: 歌词, 1009: 电台, 1014: 视频
        limit,
        total: page == 1,
        offset: limit * (page - 1),
      },
    })
    const { body } = await req.promise
    return typeof body === 'string' ? JSON.parse(body) : body
  },
  async requestCloudSearchEapi(str, page, limit) {
    const req = eapiRequest('/api/cloudsearch/pc', {
      s: str,
      type: 1,
      limit,
      total: page == 1,
      offset: limit * (page - 1),
    })
    const { body } = await req.promise
    return typeof body === 'string' ? JSON.parse(body) : body
  },
  async requestSongListPageEapi(str, page, limit) {
    const req = eapiRequest('/api/search/song/list/page', {
      keyword: str,
      needCorrect: '1',
      channel: 'typing',
      offset: limit * (page - 1),
      scene: 'normal',
      total: page == 1,
      limit,
    })
    const { body } = await req.promise
    return typeof body === 'string' ? JSON.parse(body) : body
  },
  async musicSearch(str, page, limit) {
    const strategies = [
      () => this.requestCloudSearchApi(str, page, limit),
      () => this.requestCloudSearchEapi(str, page, limit),
      () => this.requestSongListPageEapi(str, page, limit),
    ]
    let lastError = null
    let lastBody = null
    for (const run of strategies) {
      try {
        const body = await run()
        if (body && body.code === 200 && (body.result?.songs || body.data?.resources)) {
          return body
        }
        lastBody = body
      } catch (err) {
        lastError = err
      }
    }
    if (lastBody) return lastBody
    throw lastError || new Error('wy musicSearch failed')
  },
  getSinger(singers = []) {
    const arr = []
    singers.forEach(singer => {
      if (singer?.name) arr.push(singer.name)
    })
    return arr.join('、')
  },
  handleResult(rawList) {
    // console.log(rawList)
    if (!rawList) return []
    return rawList.map(rawItem => {
      const item = rawItem?.baseInfo?.simpleSongData || rawItem
      const { types, _types } = buildQualitys(item, item.privilege)

      const pubTs = Number(item.publishTime || item.al?.publishTime || 0)
      const pubYear = pubTs > 0 ? String(new Date(pubTs).getUTCFullYear()) : undefined
      return {
        singer: this.getSinger(item.ar),
        name: item.name,
        albumName: item.al?.name || '',
        albumId: item.al?.id,
        year: pubYear,
        track: Number(item.no) > 0 ? Number(item.no) : undefined,
        disc: item.cd ? String(item.cd).trim() : undefined,
        source: 'wy',
        interval: formatPlayTime(item.dt / 1000),
        songmid: item.id,
        mvId: item.mv ? String(item.mv) : undefined,
        hasMv: Boolean(item.mv),
        img: item.al?.picUrl || '',
        lrc: null,
        types,
        _types,
        typeUrl: {},
      }
    })
  },
  search(str, page = 1, limit, retryNum = 0) {
    if (++retryNum > 3) return Promise.reject(new Error('try max num'))
    if (limit == null) limit = this.limit
    return this.musicSearch(str, page, limit).then(result => {
      // console.log(result)
      if (!result || result.code !== 200) return this.search(str, page, limit, retryNum)
      const rawList = result.result?.songs || result.data?.resources || []
      const list = this.handleResult(rawList)
      // console.log(list)

      if (list == null) return this.search(str, page, limit, retryNum)

      this.total = result.result?.songCount ?? result.data?.totalCount ?? 0
      this.page = page
      // allPage/limit 按本次请求真正用的每页条数算
      this.allPage = Math.ceil(this.total / limit)

      return {
        list,
        allPage: this.allPage,
        limit,
        total: this.total,
        source: 'wy',
      }
      // return result.data
    }).catch(() => this.search(str, page, limit, retryNum))
  },
}
