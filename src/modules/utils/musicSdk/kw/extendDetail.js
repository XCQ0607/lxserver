import { httpFetch } from '../../request'
import { decodeName, formatPlayTime } from '../../index'
import { formatSinger, formatPic } from './util'

const WAPI_BASE = 'http://wapi.kuwo.cn/api/www'
const WAPI_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  Referer: 'http://www.kuwo.cn/',
}

const fetchWapi = (url) =>
  httpFetch(url, { headers: WAPI_HEADERS }).promise.then(({ body }) => {
    if (!body || body.code !== 200) {
      throw new Error(`KW wapi detail error: ${body?.code ?? 'empty'}`)
    }
    return body.data || {}
  })

const buildWapiSongTypes = (item) => {
  const types = []
  const _types = {}
  // wapi 列表默认提供 128k/320k，hasLossless 为 true 时支持 flac
  types.push({ type: '128k', size: null })
  _types['128k'] = { size: null }
  types.push({ type: '320k', size: null })
  _types['320k'] = { size: null }
  if (item.hasLossless) {
    types.push({ type: 'flac', size: null })
    _types.flac = { size: null }
  }
  return { types, _types }
}

const formatWapiSong = (item, fallbackAlbumName = '', fallbackAlbumId = '') => {
  const { types, _types } = buildWapiSongTypes(item)
  const duration = Number(item.duration || 0)
  return {
    singer: formatSinger(decodeName(item.artist || '')),
    name: decodeName(item.name || ''),
    albumName: decodeName(item.album || fallbackAlbumName || ''),
    albumId: String(item.albumid || fallbackAlbumId || ''),
    songmid: String(item.rid || ''),
    source: 'kw',
    interval: duration > 0 ? formatPlayTime(duration) : 0,
    img: formatPic(item.albumpic || item.pic120 || item.pic || ''),
    lrc: null,
    otherSource: null,
    types,
    _types,
    typeUrl: {},
  }
}

export default {
  getArtistDetail(id) {
    return fetchWapi(`${WAPI_BASE}/artist/artist?artistid=${encodeURIComponent(id)}`).then((data) => ({
      source: 'kw',
      id: String(data.id || id),
      name: decodeName(data.name || '未知歌手'),
      desc: decodeName(data.info || ''),
      avatar: formatPic(data.pic300 || data.pic || ''),
      musicSize: Number(data.musicNum || 0) || 0,
      albumSize: Number(data.albumNum || 0) || 0,
    }))
  },

  getArtistAlbums(id, page = 1, limit = 50) {
    return fetchWapi(`${WAPI_BASE}/artist/artistAlbum?artistid=${encodeURIComponent(id)}&pn=${page}&rn=${limit}`).then((data) => {
      const list = (data.albumList || []).map((item) => ({
        id: String(item.albumid || ''),
        name: decodeName(item.album || ''),
        img: formatPic(item.pic || ''),
        singer: formatSinger(decodeName(item.artist || '')),
        publishTime: item.releaseDate || undefined,
        total: Number(item.songNum || 0) || 0,
        source: 'kw',
      }))
      return {
        source: 'kw',
        list,
        total: Number(data.total || list.length) || 0,
      }
    })
  },

  getArtistSongs(id, page = 1, limit = 100) {
    return fetchWapi(`${WAPI_BASE}/artist/artistMusic?artistid=${encodeURIComponent(id)}&pn=${page}&rn=${limit}`).then((data) => {
      const list = (data.list || []).map((item) => formatWapiSong(item))
      return {
        list,
        total: Number(data.total || list.length) || 0,
        source: 'kw',
      }
    })
  },

  getAlbumSongs(id) {
    return fetchWapi(`${WAPI_BASE}/album/albumInfo?albumId=${encodeURIComponent(id)}&pn=1&rn=500`).then((data) => {
      const albumName = decodeName(data.album || '')
      const list = (data.musicList || []).map((item) => formatWapiSong(item, albumName, String(id)))
      const pic = formatPic(data.pic || '')
      return {
        list,
        total: list.length,
        name: albumName || undefined,
        artistName: formatSinger(decodeName(data.artist || '')) || (list[0] && list[0].singer) || undefined,
        artistId: data.artistid ? String(data.artistid) : undefined,
        desc: decodeName(data.albuminfo || ''),
        img: pic,
        picUrl: pic,
        publishTime: data.releaseDate || undefined,
        source: 'kw',
      }
    })
  },
}
