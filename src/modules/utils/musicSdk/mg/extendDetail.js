import { httpFetch } from '../../request'
import { filterMusicInfoList, filterMusicInfoListV5 } from './musicInfo'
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
  async getArtistDetail(id) {
    const [resBody, infoBody] = await Promise.all([
      fetchMg(`https://c.musicapp.migu.cn/MIGUM2.0/v1.0/content/resourceinfo.do?resourceType=2002&resourceId=${encodeURIComponent(id)}`).catch(() => ({})),
      fetchMg(`https://app.c.nf.migu.cn/pc/bmw/singer/info/v1.0?singerId=${encodeURIComponent(id)}`).catch(() => ({})),
    ])
    const r = (resBody.resource && resBody.resource[0]) || {}
    const infoContents = infoBody?.data?.contents || []
    const detailSection = infoContents.find((c) => c?.view === 'ZJ-SingerDetail-Scroll') || infoContents[0]
    const detailItem = detailSection?.contents?.[0] || {}
    const tabSection = infoContents.find((c) => c?.view === 'ZJ-Tab-Scroll')
    const tabs = Array.isArray(tabSection?.contents) ? tabSection.contents : []
    const songTab = tabs.find((t) => t?.action === 'song')
    const albumTab = tabs.find((t) => t?.action === 'album')

    return {
      source: 'mg',
      id: String(r.singerId || id),
      name: r.singer || detailItem.txt || '未知歌手',
      desc: r.summary || '',
      avatar: r.imgs?.[0]?.img || detailItem.img || detailItem.img2 || detailItem.img3 || '',
      musicSize: Number(songTab?.txt2 || r.songCount || 0) || 0,
      albumSize: Number(albumTab?.txt2 || r.albumCount || 0) || 0,
    }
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

  async getArtistSongs(id, page = 1, limit = 100, order = 'hot') {
    const mgType = order === 'time' ? 2 : 1
    const pagesPerCall = Math.max(1, Math.ceil(limit / 50))
    const startMgPage = (page - 1) * pagesPerCall + 1
    const rawItems = []
    for (let i = 0; i < pagesPerCall; i++) {
      const mgPage = startMgPage + i
      const body = await fetchMg(
        `https://app.c.nf.migu.cn/pc/bmw/singer/song/v1.0?singerId=${encodeURIComponent(id)}&pageNo=${mgPage}&type=${mgType}`
      ).catch(() => null)
      const contents = body?.data?.contents || []
      const songSection =
        contents.find((c) => c?.view === 'ZJ-Singer-Song-Scroll') ||
        contents.find((c) => Array.isArray(c?.contents) && c.contents.some((item) => item?.songItem?.songId)) ||
        contents.find((c) => Array.isArray(c?.contents)) ||
        contents[0]
      const items = Array.isArray(songSection?.contents) ? songSection.contents : []
      if (!items.length) break
      rawItems.push(...items)
      if (!body?.data?.header?.nextPageUrl || items.length < 50) break
    }
    const songItems = rawItems
      .map((item) => item?.songItem)
      .filter((s) => s && s.songId)
      .map((s) => ({
        ...s,
        audioFormats: Array.isArray(s.audioFormats)
          ? s.audioFormats.map((af) => ({
              ...af,
              formatType: af.formatType === 'ZQ24' ? 'ZQ' : af.formatType,
              size: af.size ?? af.androidSize ?? (af.isize != null ? Number(af.isize) : null) ?? (af.asize != null ? Number(af.asize) : null),
            }))
          : [],
      }))
    const list = filterMusicInfoListV5(songItems)
    return {
      list,
      total: 0,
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
