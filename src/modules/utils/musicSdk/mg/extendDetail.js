import { httpFetch } from '../../request'
import { filterMusicInfoList } from './musicInfo'
import musicSearch from './musicSearch'
import extendSearch from './extendSearch'

const MG_HEADERS = {
  Referer: 'https://music.migu.cn/',
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
}

const fetchMg = (url) =>
  httpFetch(url, { headers: MG_HEADERS }).promise.then(({ body }) => {
    if (!body) throw new Error('MG detail empty response')
    return body
  })

const unwrapData = (body) => (body && body.data && typeof body.data === 'object' ? body.data : body)

export default {
  getArtistDetail(id) {
    return fetchMg(`https://c.musicapp.migu.cn/MIGUM2.0/v1.0/content/resourceinfo.do?resourceType=2002&resourceId=${encodeURIComponent(id)}`).then((body) => {
      const r = (body.resource && body.resource[0]) || {}
      return {
        source: 'mg',
        id: String(r.singerId || id),
        name: r.singer || '未知歌手',
        desc: r.summary || '',
        avatar: r.imgs?.[0]?.img || '',
        musicSize: Number(r.songCount || 0) || 0,
        albumSize: Number(r.albumCount || 0) || 0,
      }
    })
  },

  async getArtistAlbums(id, page = 1, limit = 50) {
    const detail = await this.getArtistDetail(id).catch(() => ({ name: '' }))
    if (!detail.name || detail.name === '未知歌手') return { source: 'mg', list: [], total: 0 }
    const res = await extendSearch.searchAlbum(detail.name, page, limit)
    const list = (res.list || []).map((item) => ({
      id: item.id,
      name: item.name,
      img: item.picUrl,
      singer: item.artistName,
      publishTime: item.publishTime || undefined,
      total: item.size || 0,
      source: 'mg',
    }))
    return {
      source: 'mg',
      list,
      total: res.total || list.length,
    }
  },

  async getArtistSongs(id, page = 1, limit = 100) {
    const detail = await this.getArtistDetail(id).catch(() => ({ name: '' }))
    if (!detail.name || detail.name === '未知歌手') return { source: 'mg', list: [], total: 0 }
    const res = await musicSearch.search(detail.name, page, Math.min(limit, 30))
    return {
      list: res.list || [],
      total: res.total || 0,
      source: 'mg',
    }
  },

  async getAlbumSongs(id) {
    const [songsBody, infoBody, resInfoBody] = await Promise.all([
      fetchMg(`https://app.c.nf.migu.cn/MIGUM2.0/v1.0/content/queryAlbumSong?albumId=${encodeURIComponent(id)}&pageNo=1`).catch(() => ({})),
      fetchMg(`https://app.c.nf.migu.cn/MIGUM3.0/resource/album/v2.0?albumId=${encodeURIComponent(id)}`).catch(() => ({})),
      fetchMg(`https://c.musicapp.migu.cn/MIGUM2.0/v1.0/content/resourceinfo.do?resourceType=2003&resourceId=${encodeURIComponent(id)}`).catch(() => ({})),
    ])
    const songsData = unwrapData(songsBody)
    const infoData = unwrapData(infoBody)
    const resAlbum = (resInfoBody?.resource && resInfoBody.resource[0]) || {}
    const rawList = songsData?.songList || songsBody?.songList || resAlbum?.songItems || []
    const list = filterMusicInfoList(rawList)
    const pic = infoData?.imgItems?.[0]?.img || infoData?.img || resAlbum?.imgs?.[0]?.img || undefined

    return {
      list,
      total: list.length,
      name: infoData?.title || infoData?.albumName || resAlbum?.title || undefined,
      artistName: infoData?.singer || resAlbum?.singer || (list[0] && list[0].singer) || undefined,
      artistId: infoData?.singerId ? String(infoData.singerId) : undefined,
      desc: infoData?.summary || resAlbum?.summary || '',
      img: pic,
      picUrl: pic,
      publishTime: infoData?.publishTime || infoData?.publishDate || resAlbum?.publishTime || undefined,
      source: 'mg',
    }
  },
}
