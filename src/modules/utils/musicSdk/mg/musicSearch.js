import { httpFetch } from '../../request'
import { sizeFormate, formatPlayTime } from '../../index'
import { toMD5, formatSingerName } from '../utils'

export const createSignature = (time, str) => {
  const deviceId = '963B7AA0D21511ED807EE5846EC87D20'
  const signatureMd5 = '6cdc72a439cef99a3418d2a78aa28c73'
  const sign = toMD5(`${str}${signatureMd5}yyapp2d16148780a1dcc7408e06336b98cfd50${deviceId}${time}`)
  return { sign, deviceId }
}

const normalizeMiguV1Item = item => {
  const imgs = Array.isArray(item.imgItems) ? item.imgItems : []
  const audioFormats = Array.isArray(item.newRateFormats)
    ? item.newRateFormats.map(f => ({
        formatType: f.formatType === 'ZQ' ? 'ZQ24' : f.formatType,
        asize: f.size ?? f.androidSize,
        isize: f.androidSize ?? f.size,
      }))
    : []
  const albumInfo = Array.isArray(item.albums) && item.albums.length ? item.albums[0] : {}
  return {
    songId: item.songId || item.id,
    copyrightId: item.copyrightId,
    name: item.name,
    singerList: item.singers,
    album: albumInfo.name || '',
    albumId: albumInfo.id || '',
    duration: Number(item.duration || 0),
    img3: imgs[0]?.img || null,
    img2: imgs[1]?.img || null,
    img1: imgs[2]?.img || null,
    lrcUrl: item.lyricUrl || null,
    mrcurl: item.mrcurl || null,
    trcUrl: item.trcUrl || null,
    mvList: item.mvList,
    audioFormats,
  }
}

export default {
  // 每页条数：2026-10-09 实测（关键词「周杰伦」）。咪咕不按请求给数：请求 20 返回 37 条，
  // 请求 50/100/200/300 都返回 174 条左右，所以这里保持 20 只是请求占位，
  // 判断是否到底不能用「返回数 < 请求数」，只能按 allPage 翻页再按 id 去重。
  limit: 20,
  total: 0,
  page: 0,
  allPage: 1,

  // 旧版API
  // musicSearch(str, page, limit) {
  //   const searchRequest = httpFetch(`http://pd.musicapp.migu.cn/MIGUM2.0/v1.0/content/search_all.do?ua=Android_migu&version=5.0.1&text=${encodeURIComponent(str)}&pageNo=${page}&pageSize=${limit}&searchSwitch=%7B%22song%22%3A1%2C%22album%22%3A0%2C%22singer%22%3A0%2C%22tagSong%22%3A0%2C%22mvSong%22%3A0%2C%22songlist%22%3A0%2C%22bestShow%22%3A1%7D`, {
  // searchRequest = httpFetch(`http://pd.musicapp.migu.cn/MIGUM2.0/v1.0/content/search_all.do?ua=Android_migu&version=5.0.1&text=${encodeURIComponent(str)}&pageNo=${page}&pageSize=${limit}&searchSwitch=%7B%22song%22%3A1%2C%22album%22%3A0%2C%22singer%22%3A0%2C%22tagSong%22%3A0%2C%22mvSong%22%3A0%2C%22songlist%22%3A0%2C%22bestShow%22%3A1%7D`, {
  // searchRequest = httpFetch(`http://jadeite.migu.cn:7090/music_search/v2/search/searchAll?sid=4f87090d01c84984a11976b828e2b02c18946be88a6b4c47bcdc92fbd40762db&isCorrect=1&isCopyright=1&searchSwitch=%7B%22song%22%3A1%2C%22album%22%3A0%2C%22singer%22%3A0%2C%22tagSong%22%3A1%2C%22mvSong%22%3A0%2C%22bestShow%22%3A1%2C%22songlist%22%3A0%2C%22lyricSong%22%3A0%7D&pageSize=${limit}&text=${encodeURIComponent(str)}&pageNo=${page}&sort=0`, {
  // searchRequest = httpFetch(`https://app.c.nf.migu.cn/MIGUM2.0/v1.0/content/search_all.do?isCopyright=1&isCorrect=1&pageNo=${page}&pageSize=${limit}&searchSwitch={%22song%22:1,%22album%22:0,%22singer%22:0,%22tagSong%22:0,%22mvSong%22:0,%22songlist%22:0,%22bestShow%22:0}&sort=0&text=${encodeURIComponent(str)}`)
  //   // searchRequest = httpFetch(`http://jadeite.migu.cn:7090/music_search/v2/search/searchAll?sid=4f87090d01c84984a11976b828e2b02c18946be88a6b4c47bcdc92fbd40762db&isCorrect=1&isCopyright=1&searchSwitch=%7B%22song%22%3A1%2C%22album%22%3A0%2C%22singer%22%3A0%2C%22tagSong%22%3A1%2C%22mvSong%22%3A0%2C%22bestShow%22%3A1%2C%22songlist%22%3A0%2C%22lyricSong%22%3A0%7D&pageSize=${limit}&text=${encodeURIComponent(str)}&pageNo=${page}&sort=0`, {
  //     headers: {
  //       // sign: 'c3b7ae985e2206e97f1b2de8f88691e2',
  //       // timestamp: 1578225871982,
  //       // appId: 'yyapp2',
  //       // mode: 'android',
  //       // ua: 'Android_migu',
  //       // version: '6.9.4',
  //       osVersion: 'android 7.0',
  //       'User-Agent': 'okhttp/3.9.1',
  //     },
  //   })
  //   // searchRequest = httpFetch(`https://app.c.nf.migu.cn/MIGUM2.0/v1.0/content/search_all.do?isCopyright=1&isCorrect=1&pageNo=${page}&pageSize=${limit}&searchSwitch={%22song%22:1,%22album%22:0,%22singer%22:0,%22tagSong%22:0,%22mvSong%22:0,%22songlist%22:0,%22bestShow%22:0}&sort=0&text=${encodeURIComponent(str)}`)
  //   return searchRequest.promise.then(({ body }) => body)
  // },
  // handleResult(rawData) {
  //   // console.log(rawData)
  //   let ids = new Set()
  //   const list = []
  //   rawData.forEach(item => {
  //     if (ids.has(item.id)) return
  //     ids.add(item.id)
  //     const types = []
  //     const _types = {}
  //     item.newRateFormats && item.newRateFormats.forEach(type => {
  //       let size
  //       switch (type.formatType) {
  //         case 'PQ':
  //           size = sizeFormate(type.size ?? type.androidSize)
  //           types.push({ type: '128k', size })
  //           _types['128k'] = {
  //             size,
  //           }
  //           break
  //         case 'HQ':
  //           size = sizeFormate(type.size ?? type.androidSize)
  //           types.push({ type: '320k', size })
  //           _types['320k'] = {
  //             size,
  //           }
  //           break
  //         case 'SQ':
  //           size = sizeFormate(type.size ?? type.androidSize)
  //           types.push({ type: 'flac', size })
  //           _types.flac = {
  //             size,
  //           }
  //           break
  //         case 'ZQ':
  //           size = sizeFormate(type.size ?? type.androidSize)
  //           types.push({ type: 'flac24bit', size })
  //           _types.flac24bit = {
  //             size,
  //           }
  //           break
  //       }
  //     })

  //     const albumNInfo = item.albums && item.albums.length
  //       ? {
  //           id: item.albums[0].id,
  //           name: item.albums[0].name,
  //         }
  //       : {}

  //     list.push({
  //       singer: this.getSinger(item.singers),
  //       name: item.name,
  //       albumName: albumNInfo.name,
  //       albumId: albumNInfo.id,
  //       songmid: item.songId,
  //       copyrightId: item.copyrightId,
  //       source: 'mg',
  //       interval: null,
  //       img: item.imgItems && item.imgItems.length ? item.imgItems[0].img : null,
  //       lrc: null,
  //       lrcUrl: item.lyricUrl,
  //       mrcUrl: item.mrcurl,
  //       trcUrl: item.trcUrl,
  //       otherSource: null,
  //       types,
  //       _types,
  //       typeUrl: {},
  //     })
  //   })
  //   return list
  // },

  async requestSearchV3(str, page, limit) {
    const time = Date.now().toString()
    const signData = createSignature(time, str)
    const searchRequest = httpFetch(`https://jadeite.migu.cn/music_search/v3/search/searchAll?isCorrect=0&isCopyright=1&searchSwitch=%7B%22song%22%3A1%2C%22album%22%3A0%2C%22singer%22%3A0%2C%22tagSong%22%3A1%2C%22mvSong%22%3A1%2C%22bestShow%22%3A1%2C%22songlist%22%3A0%2C%22lyricSong%22%3A0%7D&pageSize=${limit}&text=${encodeURIComponent(str)}&pageNo=${page}&sort=0&sid=USS`, {
      headers: {
        uiVersion: 'A_music_3.6.1',
        deviceId: signData.deviceId,
        timestamp: time,
        sign: signData.sign,
        channel: '0146921',
        'User-Agent': 'Mozilla/5.0 (Linux; U; Android 11.0.0; zh-cn; MI 11 Build/OPR1.170623.032) AppleWebKit/534.30 (KHTML, like Gecko) Version/4.0 Mobile Safari/534.30',
      },
    })
    const { body } = await searchRequest.promise
    return typeof body === 'string' ? JSON.parse(body) : body
  },
  async requestSearchV1(baseUrl, str, page, limit, headers = {}) {
    const searchSwitch = encodeURIComponent(JSON.stringify({ song: 1, album: 0, singer: 0, tagSong: 1, mvSong: 0, bestShow: 1 }))
    const searchRequest = httpFetch(`${baseUrl}?text=${encodeURIComponent(str)}&pageNo=${page}&pageSize=${limit}&isCopyright=1&isCorrect=1&sort=1&searchSwitch=${searchSwitch}`, {
      headers,
    })
    const { body } = await searchRequest.promise
    const parsed = typeof body === 'string' ? JSON.parse(body) : body
    if (!parsed || parsed.code !== '000000' || !parsed.songResultData) return parsed
    const rawItems = Array.isArray(parsed.songResultData.result) ? parsed.songResultData.result : []
    return {
      ...parsed,
      songResultData: {
        ...parsed.songResultData,
        resultList: rawItems.length ? [rawItems.map(normalizeMiguV1Item)] : [],
      },
    }
  },
  async musicSearch(str, page, limit) {
    const strategies = [
      () => this.requestSearchV3(str, page, limit),
      () => this.requestSearchV1('https://c.musicapp.migu.cn/v1.0/content/search_all.do', str, page, limit, {
        Origin: 'https://h5.nf.migu.cn',
        Referer: 'https://h5.nf.migu.cn/',
        ua: 'Android_migu',
        version: '6.8.8',
        channel: '014021I',
      }),
      () => this.requestSearchV1('https://app.c.nf.migu.cn/MIGUM2.0/v1.0/content/search_all.do', str, page, limit),
    ]
    let lastBody = null
    let lastErr = null
    for (const run of strategies) {
      try {
        const body = await run()
        if (body && body.code === '000000' && Array.isArray(body.songResultData?.resultList) && body.songResultData.resultList.length > 0) {
          return body
        }
        lastBody = body
      } catch (err) {
        lastErr = err
      }
    }
    if (lastBody) return lastBody
    throw lastErr || new Error('mg musicSearch failed')
  },
  filterData(rawData) {
    // console.log(rawData)
    const list = []
    const ids = new Set()

    rawData.forEach(item => {
      item.forEach(data => {
        if (!data.songId || !data.copyrightId || ids.has(data.copyrightId)) return
        ids.add(data.copyrightId)

        const types = []
        const _types = {}
        data.audioFormats && data.audioFormats.forEach(type => {
          let size
          switch (type.formatType) {
            case 'PQ':
              size = sizeFormate(type.asize ?? type.isize)
              types.push({ type: '128k', size })
              _types['128k'] = {
                size,
              }
              break
            case 'HQ':
              size = sizeFormate(type.asize ?? type.isize)
              types.push({ type: '320k', size })
              _types['320k'] = {
                size,
              }
              break
            case 'SQ':
              size = sizeFormate(type.asize ?? type.isize)
              types.push({ type: 'flac', size })
              _types.flac = {
                size,
              }
              break
            case 'ZQ24':
              size = sizeFormate(type.asize ?? type.isize)
              types.push({ type: 'flac24bit', size })
              _types.flac24bit = {
                size,
              }
              break
          }
        })

        let img = data.img3 || data.img2 || data.img1 || null
        if (img && !/https?:/.test(data.img3)) img = 'http://d.musicapp.migu.cn' + img

        const mvList = Array.isArray(data.mvList)
          ? data.mvList.map(m => ({
              id: String(m.id || ''),
              copyrightId: String(m.copyrightId || ''),
              name: String(m.mvName || m.name || ''),
            })).filter(m => m.id)
          : []

        list.push({
          singer: formatSingerName(data.singerList),
          name: data.name,
          albumName: data.album,
          albumId: data.albumId,
          songmid: data.songId,
          copyrightId: data.copyrightId,
          mvId: mvList[0]?.id || undefined,
          hasMv: mvList.length > 0,
          mvList: mvList.length ? mvList : undefined,
          source: 'mg',
          interval: formatPlayTime(data.duration),
          img,
          lrc: null,
          lrcUrl: data.lrcUrl,
          mrcUrl: data.mrcurl,
          trcUrl: data.trcUrl,
          types,
          _types,
          typeUrl: {},
        })
      })
    })
    return list
  },
  search(str, page = 1, limit, retryNum = 0) {
    if (++retryNum > 3) return Promise.reject(new Error('try max num'))
    if (limit == null) limit = this.limit
    // http://newlyric.kuwo.cn/newlyric.lrc?62355680
    return this.musicSearch(str, page, limit).then(result => {
      // console.log(result)
      if (!result || result.code !== '000000') return Promise.reject(new Error(result ? result.info : '搜索失败'))
      const songResultData = result.songResultData || { resultList: [], totalCount: 0 }

      let list = this.filterData(songResultData.resultList)
      if (list == null) return this.search(str, page, limit, retryNum)

      const mvSongs = Array.isArray(result.mvSongResultData?.result) ? result.mvSongResultData.result : []
      if (mvSongs.length && list.length) {
        const norm = s => String(s || '').toLowerCase().replace(/[（(\[【].*?[）)\]】]/g, '').replace(/[\s·・,，.。!！?？:：;；'"‘’“”《》<>\-_/\\]/g, '').trim()
        for (const song of list) {
          if (song.hasMv) continue
          const sName = norm(song.name)
          const sSinger = norm(song.singer)
          if (!sName) continue
          const matchedMvs = []
          for (const mv of mvSongs) {
            const mName = norm(mv?.name)
            const mSinger = norm(Array.isArray(mv?.singers) ? mv.singers.map(x => x.name).join('、') : '')
            if (!mName || !(mName === sName || mName.includes(sName) || sName.includes(mName))) continue
            if (sSinger && mSinger && !(mSinger.includes(sSinger) || sSinger.includes(mSinger))) continue
            for (const m of (mv.mvList || [])) {
              if (m?.id) matchedMvs.push({ id: String(m.id), copyrightId: String(m.copyrightId || ''), name: String(m.mvName || mv.name || '') })
            }
          }
          if (matchedMvs.length) {
            song.mvList = matchedMvs
            song.mvId = matchedMvs[0].id
            song.hasMv = true
          }
        }
      }

      this.total = parseInt(songResultData.totalCount)
      this.page = page
      this.allPage = Math.ceil(this.total / limit)

      return {
        list,
        allPage: this.allPage,
        limit,
        total: this.total,
        source: 'mg',
      }
    })
  },
}
