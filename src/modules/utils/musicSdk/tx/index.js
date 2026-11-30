import leaderboard from './leaderboard'
import lyric from './lyric'
import songList from './songList'
import musicSearch from './musicSearch'
import { apis } from '../api-source'
import hotSearch from './hotSearch'
import comment from './comment'
import tipSearch from './tipSearch'
import extendDetail from './extendDetail'
import extendSearch from './extendSearch'

import userPlaylist from './userPlaylist'

const tx = {
  tipSearch,
  leaderboard,
  songList,
  userPlaylist,
  musicSearch,
  extendSearch,
  extendDetail,
  hotSearch,
  comment,

  getMusicUrl(songInfo, type) {
    return apis('tx').getMusicUrl(songInfo, type)
  },
  getLyric(songInfo) {
    // let singer = songInfo.singer.indexOf('、') > -1 ? songInfo.singer.split('、')[0] : songInfo.singer
    return lyric.getLyric(songInfo)
  },
  async getPic(songInfo) {
    const albumMid = songInfo.albumId || songInfo.albumMid
    if (!albumMid) return ''
    return `https://y.gtimg.cn/music/photo_new/T002R800x800M000${albumMid}.jpg`
  },
  getMusicDetailPageUrl(songInfo) {
    return `https://y.qq.com/n/yqq/song/${songInfo.songmid}.html`
  },
}

export default tx
