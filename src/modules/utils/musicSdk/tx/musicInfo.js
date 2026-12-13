import { httpFetch } from '../../request'
import { formatPlayTime } from '../../index'
import { buildQualitys } from './quality'

const getSinger = (singers) => {
  let arr = []
  singers.forEach(singer => {
    arr.push(singer.name)
  })
  return arr.join('、')
}

export default (songmid) => {
  // [修复] musicu.fcg 现只认 GET + data=URL 编码 JSON（POST 一律返回 {"code":500001}）
  const payload = {
    comm: {
      ct: '19',
      cv: '1859',
      uin: '0',
    },
    req: {
      module: 'music.pf_song_detail_svr',
      method: 'get_song_detail_yqq',
      param: {
        song_type: 0,
        song_mid: songmid,
      },
    },
  }
  // [备用/旧版请求方式 - POST 请求]
  // const requestObj = httpFetch('https://u.y.qq.com/cgi-bin/musicu.fcg', {
  //   method: 'post',
  //   headers: {
  //     'User-Agent': 'Mozilla/5.0 (compatible; MSIE 9.0; Windows NT 6.1; WOW64; Trident/5.0)',
  //   },
  //   body: payload,
  // })

  // [当前方式 - GET 请求]
  const requestObj = httpFetch(`https://u.y.qq.com/cgi-bin/musicu.fcg?format=json&data=${encodeURIComponent(JSON.stringify(payload))}`, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; MSIE 9.0; Windows NT 6.1; WOW64; Trident/5.0)',
    },
  })
  return requestObj.promise.then(({ body }) => {
    // console.log(body)
    if (body.code != 0 || body.req.code != 0) return Promise.reject(new Error('获取歌曲信息失败'))
    const item = body.req.data.track_info
    if (!item.file?.media_mid) return null

    const file = item.file
    const { types, _types } = buildQualitys(file)
    // types.reverse()
    let albumId = ''
    let albumName = ''
    if (item.album) {
      albumName = item.album.name
      albumId = item.album.mid
    }
    const detailInfo = body.req.data?.info || {}
    const pubRaw = item.time_public || item.album?.time_public || detailInfo.pub_time?.content?.[0]?.value || ''
    const yearMatch = String(pubRaw).match(/\b((?:19|20)\d{2})\b/)
    const genreVal = detailInfo.genre?.content?.[0]?.value || undefined
    const langVal = detailInfo.lan?.content?.[0]?.value || undefined
    const companyVal = detailInfo.company?.content?.[0]?.value || undefined
    return {
      singer: getSinger(item.singer),
      name: item.title,
      albumName,
      albumId,
      year: yearMatch ? yearMatch[1] : undefined,
      track: Number(item.index_album) > 0 ? Number(item.index_album) : undefined,
      disc: typeof item.index_cd === 'number' && item.index_cd >= 0 ? item.index_cd + 1 : undefined,
      genre: genreVal,
      language: langVal,
      company: companyVal,
      source: 'tx',
      interval: formatPlayTime(item.interval),
      songId: item.id,
      albumMid: item.album?.mid ?? '',
      strMediaMid: item.file.media_mid,
      songmid: item.mid,
      mvId: item.mv?.vid ? String(item.mv.vid) : undefined,
      hasMv: Boolean(item.mv?.vid),
      img: (albumId === '' || albumId === '空')
        ? item.singer?.length ? `https://y.gtimg.cn/music/photo_new/T001R800x800M000${item.singer[0].mid}.jpg` : ''
        : `https://y.gtimg.cn/music/photo_new/T002R800x800M000${albumId}.jpg`,
      types,
      _types,
      typeUrl: {},
    }
  })
}
